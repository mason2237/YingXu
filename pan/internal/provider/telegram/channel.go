package telegram

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gotd/td/telegram/thumbnail"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// 打开的频道多久没用就丢弃。
const sessionTTL = 30 * time.Minute

// 一次扫描最多读多少条（防止误点「全部扫描」读几十万条）。
const maxScanItems = 50000

// 每页条数（messages.search 一次最多 100 条）。
const scanPage = 100

// 查「我加入的频道」时最多读多少个对话。
const maxDialogs = 3000

// 频道类型
const (
	kindChannel = "channel" // 频道
	kindGroup   = "group"   // 超级群
	kindChat    = "chat"    // 普通群
)

// Events 由外壳实现（可选）：长时间扫描时报告进度。
type Events interface {
	ScanProgress(p ScanProgress)
}

// ScanProgress 是「扫描全部」时的进度。
type ScanProgress struct {
	SessionID string `json:"sessionId"`
	Kind      string `json:"kind"`
	Loaded    int    `json:"loaded"`
	Total     int    `json:"total"`
}

// SetEvents 设置事件接收者。
func (m *Manager) SetEvents(e Events) {
	m.sessMu.Lock()
	m.events = e
	m.sessMu.Unlock()
}

type chanSession struct {
	id       string
	peer     Peer
	title    string
	url      string
	lastUsed time.Time

	mu      sync.Mutex
	items   map[int]*Item       // 消息号 → 文件
	scans   map[string]*scanPos // 分类 → 扫到哪里了
	albums  map[string]string   // 相册 ID → 说明文字
	scanned int                 // 正在进行的扫描数（扫描中不回收）
}

type scanPos struct {
	offset int // 下一页从哪条消息往前读（0 = 从最新的开始）
	loaded int // 扫到的文件数
	msgs   int // 扫过的消息数（和 Telegram 给的总数比，判断扫完没有）
	total  int
	done   bool
}

func (s *chanSession) inputPeer() tg.InputPeerClass { return inputPeer(s.peer) }

func inputPeer(p Peer) tg.InputPeerClass {
	if p.Kind == kindChat {
		return &tg.InputPeerChat{ChatID: p.ID}
	}
	return &tg.InputPeerChannel{ChannelID: p.ID, AccessHash: p.Hash}
}

// OpenResult 是打开一个频道链接的结果。
type OpenResult struct {
	SessionID  string         `json:"sessionId"`
	URL        string         `json:"url"` // 频道链接（公开频道 t.me/用户名，私有的 t.me/c/ID）
	PeerID     int64          `json:"peerId"`
	Kind       string         `json:"kind"` // channel / group / chat
	Title      string         `json:"title"`
	Username   string         `json:"username,omitempty"`
	About      string         `json:"about,omitempty"`
	Members    int            `json:"members,omitempty"`
	Avatar     string         `json:"avatar,omitempty"` // 头像（JPEG data URI）
	Noforwards bool           `json:"noforwards,omitempty"`
	Counts     map[string]int `json:"counts"` // 分类 → 条数
	Post       int            `json:"post,omitempty"`
	PostItems  []*Item        `json:"postItems,omitempty"` // 链接指向的那条消息里的文件（相册是几个）
	PostError  string         `json:"postError,omitempty"`
}

// Open 打开一个频道链接：查出频道、各类文件的数量，链接指向某条消息时顺便读出这条消息里的文件。
func (m *Manager) Open(ctx context.Context, l Link) (*OpenResult, error) {
	var res *OpenResult
	err := m.call(ctx, func(api *tg.Client) error {
		p, chat, err := m.resolve(ctx, api, l)
		if err != nil {
			return err
		}
		res = &OpenResult{PeerID: p.ID, Kind: p.Kind, Title: p.Title, Username: p.Username, Counts: map[string]int{}, Post: l.Post}
		if p.Username != "" {
			res.URL = "https://t.me/" + p.Username
		} else {
			res.URL = "https://t.me/c/" + strconv.FormatInt(p.ID, 10)
		}
		var photo *tg.ChatPhoto
		switch c := chat.(type) {
		case *tg.Channel:
			res.Noforwards = c.Noforwards
			if v, ok := c.GetParticipantsCount(); ok {
				res.Members = v
			}
			photo, _ = c.Photo.(*tg.ChatPhoto)
		case *tg.Chat:
			res.Noforwards = c.Noforwards
			res.Members = c.ParticipantsCount
			photo, _ = c.Photo.(*tg.ChatPhoto)
		}
		m.fullInfo(ctx, api, p, res)
		if photo != nil {
			res.Avatar = m.avatar(ctx, p, photo)
		}
		if err := m.counts(ctx, api, p, res); err != nil {
			return err
		}
		sess := m.newSession(p, res.URL)
		res.SessionID = sess.id
		if l.Post > 0 {
			items, err := m.postItems(ctx, api, sess, l.Post)
			if err != nil {
				res.PostError = friendly(err).Error()
			}
			res.PostItems = items
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return res, nil
}

// resolve 找到链接对应的频道（ID 和 access_hash 会缓存起来）。
func (m *Manager) resolve(ctx context.Context, api *tg.Client, l Link) (Peer, tg.ChatClass, error) {
	switch {
	case l.Invite != "":
		return m.resolveInvite(ctx, api, l.Invite)
	case l.Username != "":
		return m.resolveUsername(ctx, api, l.Username)
	case l.Channel != 0:
		return m.resolveChannelID(ctx, api, l.Channel)
	}
	return Peer{}, nil, errors.New("链接里没有频道信息")
}

func (m *Manager) resolveUsername(ctx context.Context, api *tg.Client, name string) (Peer, tg.ChatClass, error) {
	if p, ok := m.store.peer(peerNameKey(name)); ok {
		// 缓存里有：再确认一下（顺便拿到最新的标题和头像），用 ID 查不受用户名查询的次数限制
		if chat, err := m.fetchChat(ctx, api, p); err == nil {
			if np, ok := peerFromChat(chat); ok {
				m.store.putPeers(np)
				return np, chat, nil
			}
		}
	}
	m.resolveMu.Lock()
	defer m.resolveMu.Unlock()
	r, err := api.ContactsResolveUsername(ctx, &tg.ContactsResolveUsernameRequest{Username: name})
	if err != nil {
		return Peer{}, nil, err
	}
	switch pp := r.Peer.(type) {
	case *tg.PeerChannel:
		for _, c := range r.Chats {
			if np, ok := peerFromChat(c); ok && np.ID == pp.ChannelID {
				m.store.putPeers(np)
				return np, c, nil
			}
		}
	case *tg.PeerUser:
		for _, u := range r.Users {
			if uu, ok := u.(*tg.User); ok && uu.ID == pp.UserID && uu.Bot {
				return Peer{}, nil, errors.New("这是 Telegram 机器人，不是频道")
			}
		}
		return Peer{}, nil, errors.New("这是 Telegram 用户，不是频道或群组")
	case *tg.PeerChat:
		for _, c := range r.Chats {
			if np, ok := peerFromChat(c); ok && np.ID == pp.ChatID {
				return np, c, nil
			}
		}
	}
	return Peer{}, nil, errors.New("没有找到这个频道")
}

func (m *Manager) resolveChannelID(ctx context.Context, api *tg.Client, id int64) (Peer, tg.ChatClass, error) {
	if p, ok := m.store.peer(peerIDKey(id)); ok {
		if chat, err := m.fetchChat(ctx, api, p); err == nil {
			if np, ok := peerFromChat(chat); ok {
				m.store.putPeers(np)
				return np, chat, nil
			}
		}
	}
	// 私有频道的链接里只有 ID，没有 access_hash：从「我加入的频道 / 群组」里找
	if _, err := m.dialogs(ctx, api); err != nil {
		return Peer{}, nil, err
	}
	if p, ok := m.store.peer(peerIDKey(id)); ok {
		chat, err := m.fetchChat(ctx, api, p)
		if err != nil {
			return Peer{}, nil, err
		}
		if np, ok := peerFromChat(chat); ok {
			return np, chat, nil
		}
	}
	return Peer{}, nil, errors.New("没有找到这个私有频道 / 群组：请确认这个 Telegram 账号已经加入了它")
}

func (m *Manager) resolveInvite(ctx context.Context, api *tg.Client, hash string) (Peer, tg.ChatClass, error) {
	inv, err := api.MessagesCheckChatInvite(ctx, hash)
	if err != nil {
		return Peer{}, nil, err
	}
	var chat tg.ChatClass
	switch v := inv.(type) {
	case *tg.ChatInviteAlready:
		chat = v.Chat
	case *tg.ChatInvitePeek:
		chat = v.Chat // 可以先预览（不用加入）
	case *tg.ChatInvite:
		what := "频道"
		if !v.Broadcast {
			what = "群组"
		}
		msg := fmt.Sprintf("你还没有加入这个%s「%s」", what, v.Title)
		if v.ParticipantsCount > 0 {
			msg += fmt.Sprintf("（%d 位成员）", v.ParticipantsCount)
		}
		if v.RequestNeeded {
			msg += "，加入要管理员批准"
		}
		return Peer{}, nil, &friendlyError{msg: msg + "。请先在 Telegram 里点邀请链接加入，再回来解析", err: errors.New("not joined")}
	default:
		return Peer{}, nil, errors.New("邀请链接无效")
	}
	p, ok := peerFromChat(chat)
	if !ok {
		return Peer{}, nil, errors.New(rpcMessages["CHANNEL_PRIVATE"])
	}
	m.store.putPeers(p)
	return p, chat, nil
}

// fetchChat 用缓存的 ID / access_hash 取频道的最新信息。
func (m *Manager) fetchChat(ctx context.Context, api *tg.Client, p Peer) (tg.ChatClass, error) {
	var chats tg.MessagesChatsClass
	var err error
	if p.Kind == kindChat {
		chats, err = api.MessagesGetChats(ctx, []int64{p.ID})
	} else {
		chats, err = api.ChannelsGetChannels(ctx, []tg.InputChannelClass{&tg.InputChannel{ChannelID: p.ID, AccessHash: p.Hash}})
	}
	if err != nil {
		return nil, err
	}
	for _, c := range chats.GetChats() {
		if np, ok := peerFromChat(c); ok && np.ID == p.ID {
			return c, nil
		}
		switch c.(type) {
		case *tg.ChannelForbidden, *tg.ChatForbidden:
			return nil, errors.New(rpcMessages["CHANNEL_PRIVATE"])
		}
	}
	return nil, errors.New("没有找到这个频道")
}

func peerFromChat(c tg.ChatClass) (Peer, bool) {
	switch v := c.(type) {
	case *tg.Channel:
		if v.Min || v.AccessHash == 0 {
			return Peer{}, false
		}
		k := kindChannel
		if !v.Broadcast {
			k = kindGroup
		}
		return Peer{Kind: k, ID: v.ID, Hash: v.AccessHash, Username: channelUsername(v), Title: v.Title}, true
	case *tg.Chat:
		if v.Deactivated {
			return Peer{}, false
		}
		return Peer{Kind: kindChat, ID: v.ID, Title: v.Title}, true
	}
	return Peer{}, false
}

func channelUsername(c *tg.Channel) string {
	if c.Username != "" {
		return c.Username
	}
	for _, u := range c.Usernames {
		if u.Active {
			return u.Username
		}
	}
	return ""
}

// fullInfo 读频道简介和成员数（读不到不影响使用）。
func (m *Manager) fullInfo(ctx context.Context, api *tg.Client, p Peer, res *OpenResult) {
	fctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var full *tg.MessagesChatFull
	var err error
	if p.Kind == kindChat {
		full, err = api.MessagesGetFullChat(fctx, p.ID)
	} else {
		full, err = api.ChannelsGetFullChannel(fctx, &tg.InputChannel{ChannelID: p.ID, AccessHash: p.Hash})
	}
	if err != nil {
		log.Printf("读取频道信息失败：%v", err)
		return
	}
	switch f := full.FullChat.(type) {
	case *tg.ChannelFull:
		res.About = limitRunes(strings.TrimSpace(f.About), 300)
		if v, ok := f.GetParticipantsCount(); ok && v > 0 {
			res.Members = v
		}
	case *tg.ChatFull:
		res.About = limitRunes(strings.TrimSpace(f.About), 300)
	}
}

// avatar 下载频道头像的小图（160×160），下载不了就用模糊的缩略图。
func (m *Manager) avatar(ctx context.Context, p Peer, photo *tg.ChatPhoto) string {
	actx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	c, err := m.client(actx)
	if err == nil {
		inv, ierr := c.FileDC(actx, photo.DCID)
		if ierr == nil {
			r, gerr := tg.NewClient(inv).UploadGetFile(actx, &tg.UploadGetFileRequest{
				Location: &tg.InputPeerPhotoFileLocation{Peer: inputPeer(p), PhotoID: photo.PhotoID},
				Limit:    512 * 1024,
			})
			if f, ok := r.(*tg.UploadFile); gerr == nil && ok && len(f.Bytes) > 0 {
				return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(f.Bytes)
			}
		}
	}
	if b, ok := photo.GetStrippedThumb(); ok {
		if jpg, err := thumbnail.Expand(b); err == nil {
			return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(jpg)
		}
	}
	return ""
}

// counts 查各类文件的数量（一个请求就能查完）。
func (m *Manager) counts(ctx context.Context, api *tg.Client, p Peer, res *OpenResult) error {
	filters := make([]tg.MessagesFilterClass, 0, len(Kinds))
	for _, k := range Kinds {
		filters = append(filters, kindFilters[k])
	}
	cs, err := api.MessagesGetSearchCounters(ctx, &tg.MessagesGetSearchCountersRequest{Peer: inputPeer(p), Filters: filters})
	if err != nil {
		return err
	}
	for _, c := range cs {
		for k, f := range kindFilters {
			if c.Filter.TypeID() == f.TypeID() {
				res.Counts[k] = c.Count
			}
		}
	}
	return nil
}

// postItems 读链接指向的那条消息；它是相册的一部分时，把同一相册的文件都读出来。
func (m *Manager) postItems(ctx context.Context, api *tg.Client, sess *chanSession, post int) ([]*Item, error) {
	ids := make([]int, 0, 19)
	for id := post - 9; id <= post+9; id++ {
		if id > 0 {
			ids = append(ids, id)
		}
	}
	msgs, err := m.getMessages(ctx, api, sess.peer, ids)
	if err != nil {
		return nil, err
	}
	var target tg.MessageClass
	for _, mc := range msgs {
		if mc.GetID() == post {
			target = mc
		}
	}
	tm, ok := target.(*tg.Message)
	if !ok {
		return nil, errors.New("这条消息不存在（可能已被删除）")
	}
	group, grouped := tm.GetGroupedID()
	var out []*Item
	for _, mc := range msgs {
		msg, ok := mc.(*tg.Message)
		if !ok {
			continue
		}
		if msg.ID != post {
			if g, ok := msg.GetGroupedID(); !grouped || !ok || g != group {
				continue
			}
		}
		if it := itemFromMessage(msg); it != nil {
			out = append(out, it)
		}
	}
	if len(out) == 0 {
		return nil, errors.New("这条消息里没有视频、音频或文件")
	}
	sort.Slice(out, func(i, j int) bool { return out[i].MsgID < out[j].MsgID })
	sess.add(out)
	return out, nil
}

func (m *Manager) getMessages(ctx context.Context, api *tg.Client, p Peer, ids []int) ([]tg.MessageClass, error) {
	in := make([]tg.InputMessageClass, len(ids))
	for i, id := range ids {
		in[i] = &tg.InputMessageID{ID: id}
	}
	var r tg.MessagesMessagesClass
	var err error
	if p.Kind == kindChat {
		r, err = api.MessagesGetMessages(ctx, in)
	} else {
		r, err = api.ChannelsGetMessages(ctx, &tg.ChannelsGetMessagesRequest{
			Channel: &tg.InputChannel{ChannelID: p.ID, AccessHash: p.Hash}, ID: in})
	}
	if err != nil {
		return nil, err
	}
	if mm, ok := r.AsModified(); ok {
		return mm.GetMessages(), nil
	}
	return nil, nil
}

// ---------------------------------------------------------------- 打开的频道

func (m *Manager) newSession(p Peer, url string) *chanSession {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	s := &chanSession{id: hex.EncodeToString(b), peer: p, title: p.Title, url: url, lastUsed: time.Now(),
		items: map[int]*Item{}, scans: map[string]*scanPos{}, albums: map[string]string{}}
	m.sessMu.Lock()
	m.sessions[s.id] = s
	m.sessMu.Unlock()
	return s
}

func (m *Manager) session(id string) (*chanSession, error) {
	m.sessMu.Lock()
	defer m.sessMu.Unlock()
	s := m.sessions[id]
	if s == nil {
		return nil, ErrSessionExpired
	}
	s.lastUsed = time.Now()
	return s, nil
}

// CloseSession 关掉打开的频道（界面移除卡片时调用）。
func (m *Manager) CloseSession(id string) {
	m.sessMu.Lock()
	delete(m.sessions, id)
	m.sessMu.Unlock()
}

func (m *Manager) closeAllSessions() {
	m.sessMu.Lock()
	m.sessions = map[string]*chanSession{}
	m.sessMu.Unlock()
}

func (m *Manager) gcSessions() {
	m.sessMu.Lock()
	defer m.sessMu.Unlock()
	for id, s := range m.sessions {
		s.mu.Lock()
		busy := s.scanned > 0
		s.mu.Unlock()
		if !busy && time.Since(s.lastUsed) > sessionTTL {
			delete(m.sessions, id)
		}
	}
}

// add 记下扫描到的文件，并按相册的说明文字补全文件名。
func (s *chanSession) add(items []*Item) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, it := range items {
		if it.Grouped != "" && it.Caption != "" {
			if _, ok := s.albums[it.Grouped]; !ok {
				s.albums[it.Grouped] = it.Caption
			}
		}
	}
	for _, it := range items {
		if old, ok := s.items[it.MsgID]; ok {
			*it = *old // 已经有了（例如扫描「文件」时又遇到了视频）：用同一份，名字保持一致
			continue
		}
		album := ""
		if it.Grouped != "" && it.Caption == "" {
			album = s.albums[it.Grouped]
			if t := captionTitle(album); t != "" && it.Kind != KindAudio && it.Kind != KindFile {
				it.Title = t
			}
		}
		it.Name = fileName(it, album, s.title)
		s.items[it.MsgID] = it
	}
}

// ---------------------------------------------------------------- 扫描

// ScanResult 是一次扫描的结果。
type ScanResult struct {
	Kind   string  `json:"kind"`
	Items  []*Item `json:"items"`  // 这次新扫到的
	Loaded int     `json:"loaded"` // 这一类一共扫到了多少条
	Total  int     `json:"total"`  // 这一类一共有多少条（Telegram 给的数）
	Done   bool    `json:"done"`   // 已经扫完了
}

// Scan 继续扫描某一类文件（从最新的往前），limit 是这次最多读多少条（0 表示读完为止）。
func (m *Manager) Scan(ctx context.Context, sessionID, kind string, limit int) (*ScanResult, error) {
	sess, err := m.session(sessionID)
	if err != nil {
		return nil, err
	}
	filter, ok := kindFilters[kind]
	if !ok {
		return nil, fmt.Errorf("不支持的分类：%s", kind)
	}
	if limit <= 0 || limit > maxScanItems {
		limit = maxScanItems
	}
	sess.mu.Lock()
	sess.scanned++
	pos := sess.scans[kind]
	if pos == nil {
		pos = &scanPos{}
		sess.scans[kind] = pos
	}
	sess.mu.Unlock()
	defer func() {
		sess.mu.Lock()
		sess.scanned--
		sess.lastUsed = time.Now()
		sess.mu.Unlock()
	}()

	res := &ScanResult{Kind: kind, Items: []*Item{}}
	err = m.call(ctx, func(api *tg.Client) error {
		for got := 0; got < limit; {
			sess.mu.Lock()
			offset, done := pos.offset, pos.done
			sess.mu.Unlock()
			if done {
				break
			}
			n := min(scanPage, limit-got)
			r, err := api.MessagesSearch(ctx, &tg.MessagesSearchRequest{
				Peer: sess.inputPeer(), Filter: filter, OffsetID: offset, Limit: n,
			})
			if err != nil {
				if d, ok := tgerr.AsFloodWait(err); ok && got > 0 {
					log.Printf("扫描频道被限速（%v），先返回已扫到的", d)
					return nil
				}
				return err
			}
			msgs, total, complete := searchMessages(r)
			var items []*Item
			minID := 0
			for _, mc := range msgs {
				if id := mc.GetID(); minID == 0 || id < minID {
					minID = id
				}
				if it := itemFromMessage(mc); it != nil {
					items = append(items, it)
				}
			}
			sess.add(items)
			res.Items = append(res.Items, items...)
			got += len(msgs)
			sess.mu.Lock()
			pos.loaded += len(items)
			pos.msgs += len(msgs)
			if total > 0 {
				pos.total = total
			}
			// 一页不满不一定是到头了（Telegram 偶尔少给几条）：有总数的话以总数为准，下一页一条都没有才算完
			short := len(msgs) < n && (pos.total == 0 || pos.msgs >= pos.total)
			if complete || len(msgs) == 0 || short || minID <= 1 {
				pos.done = true
			} else {
				pos.offset = minID
			}
			loaded, tot, d := pos.loaded, pos.total, pos.done
			sess.mu.Unlock()
			if limit > scanPage && !d {
				m.reportScan(ScanProgress{SessionID: sessionID, Kind: kind, Loaded: loaded, Total: tot})
				t := time.NewTimer(350 * time.Millisecond) // 慢一点，免得被限速
				select {
				case <-t.C:
				case <-ctx.Done():
					t.Stop()
					return ctx.Err()
				}
			}
		}
		return nil
	})
	sess.mu.Lock()
	res.Loaded, res.Total, res.Done = pos.loaded, pos.total, pos.done
	if res.Done && res.Total < res.Loaded {
		res.Total = res.Loaded
	}
	sess.mu.Unlock()
	if err != nil && len(res.Items) == 0 {
		return nil, err
	}
	return res, nil
}

func (m *Manager) reportScan(p ScanProgress) {
	m.sessMu.Lock()
	e := m.events
	m.sessMu.Unlock()
	if e != nil {
		e.ScanProgress(p)
	}
}

// searchMessages 取出搜索结果里的消息；complete 表示已经是全部结果。
func searchMessages(r tg.MessagesMessagesClass) (msgs []tg.MessageClass, total int, complete bool) {
	switch v := r.(type) {
	case *tg.MessagesMessages:
		return v.Messages, len(v.Messages), true
	case *tg.MessagesMessagesSlice:
		return v.Messages, v.Count, false
	case *tg.MessagesChannelMessages:
		return v.Messages, v.Count, false
	}
	return nil, 0, true
}

// ---------------------------------------------------------------- 我加入的频道和群组

// Dialog 是账号加入的一个频道 / 群组。
type Dialog struct {
	ID       int64  `json:"id"`
	Kind     string `json:"kind"`
	Title    string `json:"title"`
	Username string `json:"username,omitempty"`
	URL      string `json:"url"`
	Members  int    `json:"members,omitempty"`
	Avatar   string `json:"avatar,omitempty"` // 模糊的小头像
	Date     int64  `json:"date,omitempty"`   // 最后一条消息的时间
}

// Dialogs 列出账号加入的频道和群组（按最近有消息的排在前面）。
func (m *Manager) Dialogs(ctx context.Context) ([]Dialog, error) {
	var out []Dialog
	err := m.call(ctx, func(api *tg.Client) error {
		var err error
		out, err = m.dialogs(ctx, api)
		return err
	})
	return out, err
}

func (m *Manager) dialogs(ctx context.Context, api *tg.Client) ([]Dialog, error) {
	out := []Dialog{}
	seen := map[int64]bool{}
	var peers []Peer
	req := &tg.MessagesGetDialogsRequest{OffsetPeer: &tg.InputPeerEmpty{}, Limit: 100}
	for page := 0; page < maxDialogs/100; page++ {
		r, err := api.MessagesGetDialogs(ctx, req)
		if err != nil {
			if len(out) > 0 {
				break
			}
			return nil, err
		}
		md, ok := r.AsModified()
		if !ok {
			break
		}
		dialogs := md.GetDialogs()
		chats := map[int64]tg.ChatClass{}
		for _, c := range md.GetChats() {
			chats[c.GetID()] = c
		}
		users := map[int64]*tg.User{}
		for _, u := range md.GetUsers() {
			if uu, ok := u.(*tg.User); ok {
				users[uu.ID] = uu
			}
		}
		dates := map[string]int{}
		for _, mc := range md.GetMessages() {
			if msg, ok := mc.(*tg.Message); ok {
				dates[peerKey(msg.PeerID)+"/"+strconv.Itoa(msg.ID)] = msg.Date
			} else if ms, ok := mc.(*tg.MessageService); ok {
				dates[peerKey(ms.PeerID)+"/"+strconv.Itoa(ms.ID)] = ms.Date
			}
		}
		var last *tg.Dialog
		for _, dc := range dialogs {
			d, ok := dc.(*tg.Dialog)
			if !ok {
				continue
			}
			last = d
			var chat tg.ChatClass
			switch p := d.Peer.(type) {
			case *tg.PeerChannel:
				chat = chats[p.ChannelID]
			case *tg.PeerChat:
				chat = chats[p.ChatID]
			default:
				continue
			}
			p, ok := peerFromChat(chat)
			if !ok || seen[p.ID] {
				continue
			}
			if c, ok := chat.(*tg.Chat); ok && (c.Left || c.MigratedTo != nil) {
				continue // 退出的、已升级成超级群的老群
			}
			if c, ok := chat.(*tg.Channel); ok && c.Left {
				continue
			}
			seen[p.ID] = true
			peers = append(peers, p)
			dl := Dialog{ID: p.ID, Kind: p.Kind, Title: p.Title, Username: p.Username,
				Date: int64(dates[peerKey(d.Peer)+"/"+strconv.Itoa(d.TopMessage)])}
			if p.Username != "" {
				dl.URL = "https://t.me/" + p.Username
			} else {
				dl.URL = "https://t.me/c/" + strconv.FormatInt(p.ID, 10)
			}
			var photo tg.ChatPhotoClass
			switch c := chat.(type) {
			case *tg.Channel:
				photo = c.Photo
				dl.Members, _ = c.GetParticipantsCount()
			case *tg.Chat:
				photo = c.Photo
				dl.Members = c.ParticipantsCount
			}
			if ph, ok := photo.(*tg.ChatPhoto); ok {
				if b, ok := ph.GetStrippedThumb(); ok {
					if jpg, err := thumbnail.Expand(b); err == nil {
						dl.Avatar = "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(jpg)
					}
				}
			}
			out = append(out, dl)
		}
		if _, complete := md.(*tg.MessagesDialogs); complete || len(dialogs) < req.Limit || last == nil {
			break
		}
		// 下一页从这一页最后一个对话之后开始
		next := &tg.MessagesGetDialogsRequest{Limit: 100, OffsetID: last.TopMessage,
			OffsetDate: dates[peerKey(last.Peer)+"/"+strconv.Itoa(last.TopMessage)]}
		switch p := last.Peer.(type) {
		case *tg.PeerUser:
			if u := users[p.UserID]; u != nil {
				next.OffsetPeer = &tg.InputPeerUser{UserID: u.ID, AccessHash: u.AccessHash}
			}
		case *tg.PeerChat:
			next.OffsetPeer = &tg.InputPeerChat{ChatID: p.ChatID}
		case *tg.PeerChannel:
			if c, ok := chats[p.ChannelID].(*tg.Channel); ok {
				next.OffsetPeer = &tg.InputPeerChannel{ChannelID: c.ID, AccessHash: c.AccessHash}
			}
		}
		if next.OffsetPeer == nil {
			break
		}
		req = next
	}
	m.store.putPeers(peers...)
	return out, nil
}

func peerKey(p tg.PeerClass) string {
	switch v := p.(type) {
	case *tg.PeerUser:
		return "u" + strconv.FormatInt(v.UserID, 10)
	case *tg.PeerChat:
		return "g" + strconv.FormatInt(v.ChatID, 10)
	case *tg.PeerChannel:
		return "c" + strconv.FormatInt(v.ChannelID, 10)
	}
	return ""
}

// ---------------------------------------------------------------- 清晰一点的缩略图

// Thumbs 下载几个文件的缩略图（320 像素左右，比扫描结果里的模糊小图清楚），返回 ID → JPEG data URI。
func (m *Manager) Thumbs(ctx context.Context, sessionID string, ids []string) (map[string]string, error) {
	sess, err := m.session(sessionID)
	if err != nil {
		return nil, err
	}
	c, _, err := m.api(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)
	for _, id := range ids {
		n, _ := strconv.Atoi(id)
		sess.mu.Lock()
		it := sess.items[n]
		sess.mu.Unlock()
		if it == nil || it.doc == nil {
			continue
		}
		thumbType := bestThumb(it.doc)
		if thumbType == "" {
			continue
		}
		wg.Add(1)
		go func(id string, doc *tg.Document) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			tctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			inv, err := c.FileDC(tctx, doc.DCID)
			if err != nil {
				return
			}
			r, err := tg.NewClient(inv).UploadGetFile(tctx, &tg.UploadGetFileRequest{
				Location: &tg.InputDocumentFileLocation{ID: doc.ID, AccessHash: doc.AccessHash,
					FileReference: doc.FileReference, ThumbSize: thumbType},
				Limit: 1024 * 1024,
			})
			if f, ok := r.(*tg.UploadFile); err == nil && ok && len(f.Bytes) > 0 {
				mu.Lock()
				out[id] = "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(f.Bytes)
				mu.Unlock()
			}
		}(id, it.doc)
	}
	wg.Wait()
	return out, nil
}

// bestThumb 选一个 320 像素左右的缩略图尺寸。
func bestThumb(doc *tg.Document) string {
	best, bestW := "", 0
	for _, t := range doc.Thumbs {
		var typ string
		var w int
		switch v := t.(type) {
		case *tg.PhotoSize:
			typ, w = v.Type, v.W
		case *tg.PhotoSizeProgressive:
			typ, w = v.Type, v.W
		default:
			continue
		}
		if w <= 0 {
			continue
		}
		if best == "" || (w <= 400 && w > bestW) || (bestW > 400 && w < bestW) {
			best, bestW = typ, w
		}
	}
	return best
}
