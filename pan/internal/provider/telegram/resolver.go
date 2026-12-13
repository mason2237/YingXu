package telegram

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"strconv"
	"time"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"pandl/internal/engine"
	"pandl/internal/queue"
)

// 每个文件最多同时用几条连接（每个数据中心一共 filePoolSize 条，几个文件同时下载时分着用）。
const connsPerFile = 8

// 读一块（最多 1MB）最多等多久：网络里有「半死」的连接时请求会一直没有回音，超时后换一个请求重试，
// 不用等下载引擎 30 秒的卡死检测。
const partTimeout = 20 * time.Second

// 一块读得比这慢就记一条日志（排查网络问题用）。
const slowPart = 8 * time.Second

// 每次请求的大小：Telegram 规定最大 1MB，offset 是 4KB 的倍数，一次请求不能跨过 1MB 的整数倍位置。
const (
	partMax   = 1 << 20
	partAlign = 4 << 10
)

// taskSource 是保存在下载任务里的信息（重新打开软件后还能继续下载）。
type taskSource struct {
	Peer    Peer   `json:"peer"`
	MsgID   int    `json:"msg"`
	DocID   int64  `json:"doc"`
	DocHash int64  `json:"dh"`
	FileRef []byte `json:"ref"`
	DC      int    `json:"dc"`
	Size    int64  `json:"size"`
}

// TaskRequests 把选中的文件转成下载任务（ids 是扫描结果里的 ID）。找不到的 ID 放在 errs 里。
func (m *Manager) TaskRequests(sessionID string, ids []string, saveDir string) (reqs []queue.AddRequest, errs []string, err error) {
	sess, err := m.session(sessionID)
	if err != nil {
		return nil, nil, err
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	for _, id := range ids {
		n, _ := strconv.Atoi(id)
		it := sess.items[n]
		if it == nil || it.doc == nil {
			errs = append(errs, fmt.Sprintf("第 %s 条消息不在扫描结果里", id))
			continue
		}
		d := it.doc
		src, _ := json.Marshal(taskSource{Peer: sess.peer, MsgID: it.MsgID, DocID: d.ID, DocHash: d.AccessHash,
			FileRef: d.FileReference, DC: d.DCID, Size: d.Size})
		reqs = append(reqs, queue.AddRequest{Provider: ProviderID, Source: src, Name: it.Name, NameFixed: true,
			SaveDir: saveDir, Size: d.Size})
	}
	return reqs, errs, nil
}

// Resolver 是下载队列用的 Telegram 适配器。
type Resolver struct{ m *Manager }

// NewResolver 创建下载队列用的适配器。
func NewResolver(m *Manager) *Resolver { return &Resolver{m: m} }

// Resolve 实现 queue.Resolver：给出读取文件内容的方法（不是 HTTP 地址）。
// refresh 为 true 表示文件信息（file_reference）过期了：重新读一次消息拿新的。
func (r *Resolver) Resolve(ctx context.Context, raw json.RawMessage, refresh bool) (*engine.Source, error) {
	var src taskSource
	if err := json.Unmarshal(raw, &src); err != nil {
		return nil, engine.Permanent(errors.New("任务信息损坏，请删除后重新下载"))
	}
	m := r.m
	_, api, err := m.api(ctx)
	if err != nil {
		if errors.Is(err, ErrNotLoggedIn) || errors.Is(err, ErrNoAPI) {
			return nil, engine.Permanent(errors.New("Telegram 没有登录：登录后点「继续」"))
		}
		return nil, err
	}
	out := &engine.Source{Size: src.Size, MaxConns: connsPerFile}
	if refresh || len(src.FileRef) == 0 {
		engine.ReportPhase(ctx, "正在重新获取文件信息…")
		msgs, err := m.getMessages(ctx, api, src.Peer, []int{src.MsgID})
		if err != nil {
			if telegram.IsAuthLost(err) {
				_ = m.store.clearLogin()
				m.dropClientAsync()
				return nil, engine.Permanent(errors.New("Telegram 登录已失效：重新登录后点「继续」"))
			}
			if tgerr.Is(err, "CHANNEL_PRIVATE", "CHANNEL_INVALID", "CHAT_ID_INVALID", "PEER_ID_INVALID") {
				return nil, engine.Permanent(friendly(err))
			}
			return nil, friendly(err)
		}
		var doc *tg.Document
		for _, mc := range msgs {
			if it := itemFromMessage(mc); it != nil && it.doc.ID == src.DocID {
				doc = it.doc
			}
		}
		if doc == nil {
			return nil, engine.Permanent(errors.New("这条消息里的文件已经被删除或替换了"))
		}
		src.FileRef, src.DocHash, src.DC, src.Size = doc.FileReference, doc.AccessHash, doc.DCID, doc.Size
		out.Size = doc.Size
		out.Persist, _ = json.Marshal(src)
	}
	loc := &tg.InputDocumentFileLocation{ID: src.DocID, AccessHash: src.DocHash, FileReference: src.FileRef}
	dc := src.DC
	out.Open = func(ctx context.Context, offset, end int64) (io.ReadCloser, error) {
		// 每次都取当前的连接：中途换了代理、重新登录过，旧的连接已经关掉了，重试时不能还用它
		cur, err := m.client(ctx)
		if err != nil {
			return nil, err
		}
		inv, err := cur.FileDC(ctx, dc)
		if err != nil {
			return nil, friendly(err)
		}
		return &fileReader{ctx: ctx, m: m, api: tg.NewClient(inv), loc: loc, size: out.Size, dc: dc,
			pos: offset - offset%partAlign, skip: int(offset % partAlign), end: end}, nil
	}
	return out, nil
}

// fileReader 从 Telegram 一块一块地读文件（从 pos 开始，读到 end 为止）。
type fileReader struct {
	ctx  context.Context
	m    *Manager
	dc   int
	api  *tg.Client
	loc  *tg.InputDocumentFileLocation
	size int64
	pos  int64 // 下一块从哪里开始读（4KB 对齐）
	skip int   // 下一块开头要丢掉的字节数（起点没对齐时）
	end  int64
	buf  []byte
	eof  bool
}

// partLimit 返回从 pos 开始这一块可以读多少：不超过 1MB，是 4KB 的 2 的幂倍，而且不跨过下一个 1MB 边界。
func partLimit(pos int64) int {
	room := partMax - int(pos%partMax)
	l := partMax
	for l > room {
		l >>= 1
	}
	if l < partAlign {
		l = partAlign
	}
	return l
}

func (r *fileReader) Read(p []byte) (int, error) {
	for len(r.buf) == 0 {
		if r.eof || r.pos >= r.end || (r.size > 0 && r.pos >= r.size) {
			return 0, io.EOF
		}
		limit := partLimit(r.pos)
		start := time.Now()
		pctx, cancel := context.WithTimeout(r.ctx, partTimeout)
		res, err := r.api.UploadGetFile(pctx, &tg.UploadGetFileRequest{Location: r.loc, Offset: r.pos, Limit: limit})
		cancel()
		if took := time.Since(start); took > slowPart || (err != nil && r.ctx.Err() == nil) {
			log.Printf("Telegram 下载：DC%d 第 %d MB 起的 %d KB 用了 %.1f 秒（%v）", r.dc, r.pos>>20, limit>>10, took.Seconds(),
				errText(err))
		}
		if err != nil {
			if r.ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded) {
				return 0, errors.New("Telegram 服务器 20 秒没有回应，换一个请求重试") // 下载引擎会马上重试
			}
			return 0, r.mapErr(err)
		}
		f, ok := res.(*tg.UploadFile)
		if !ok {
			return 0, engine.Permanent(errors.New("Telegram 要求从 CDN 下载这个文件，暂不支持"))
		}
		data := f.Bytes
		if len(data) < limit {
			r.eof = true // 最后一块
		}
		r.pos += int64(limit)
		if r.skip > 0 {
			data = data[min(r.skip, len(data)):]
			r.skip = 0
		}
		r.buf = data
	}
	n := copy(p, r.buf)
	r.buf = r.buf[n:]
	return n, nil
}

func (r *fileReader) Close() error { return nil }

func errText(err error) string {
	if err == nil {
		return "成功"
	}
	return err.Error()
}

func (r *fileReader) mapErr(err error) error {
	if r.ctx.Err() != nil {
		return r.ctx.Err()
	}
	if d, ok := tgerr.AsFloodWait(err); ok {
		msg := fmt.Sprintf("Telegram 限速，%s后继续", humanWait(d))
		if tgerr.Is(err, tgerr.ErrPremiumFloodWait) {
			msg = fmt.Sprintf("Telegram 对非会员限速，%s后继续（Telegram Premium 不限速）", humanWait(d))
		}
		return &engine.ThrottleError{Wait: d, Msg: msg}
	}
	if rpc, ok := tgerr.As(err); ok {
		switch {
		case rpc.Type == "FILE_REFERENCE_EXPIRED" || rpc.Type == "FILE_REFERENCE_INVALID" ||
			len(rpc.Type) > 15 && rpc.Type[:15] == "FILE_REFERENCE_":
			return &engine.RefreshError{Err: errors.New("文件信息过期了")}
		case rpc.Type == "OFFSET_INVALID" || rpc.Type == "LIMIT_INVALID":
			log.Printf("Telegram 下载参数不对：%v（offset=%d）", err, r.pos)
			return engine.Permanent(friendly(err))
		case rpc.Type == "FILE_ID_INVALID" || rpc.Type == "LOCATION_INVALID" || rpc.Type == "MEDIA_EMPTY":
			return engine.Permanent(friendly(err))
		case rpc.Code == 420 || rpc.Code >= 500:
			return &engine.ThrottleError{Wait: 3 * time.Second, Msg: "Telegram 服务器忙，稍后继续"}
		}
	}
	if telegram.IsAuthLost(err) {
		_ = r.m.store.clearLogin()
		r.m.dropClientAsync()
		return engine.Permanent(errors.New("Telegram 登录已失效：重新登录后点「继续」"))
	}
	return friendly(err) // 网络问题等：引擎会自动重试
}
