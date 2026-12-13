package telegram

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"

	"github.com/gotd/td/session"

	"pandl/internal/account"
	"pandl/internal/fsutil"
)

const storeMagic = "PANDL-TELEGRAM-1:"

// maxPeers 是缓存的频道数上限（解析过的公开频道 + 加入的频道 / 群组）。
const maxPeers = 5000

// User 是登录的 Telegram 账号。
type User struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Username string `json:"username,omitempty"`
	Phone    string `json:"phone,omitempty"` // 只保存打了码的号码，如 +86 138****5678
	Premium  bool   `json:"premium,omitempty"`
}

// Peer 是缓存的频道 / 群组：查一次用户名后记住 ID 和 access_hash，避免反复查（Telegram 对查用户名限制得很严）。
type Peer struct {
	Kind     string `json:"k"`           // channel 频道 / group 超级群 / chat 普通群
	ID       int64  `json:"id"`          // 频道 ID（不带 -100）
	Hash     int64  `json:"h,omitempty"` // access_hash
	Username string `json:"u,omitempty"`
	Title    string `json:"t,omitempty"`
}

// state 是加密保存到磁盘的内容。
type state struct {
	APIID   int             `json:"apiId,omitempty"` // 用户自己填的 api_id（0 表示用内置的）
	APIHash string          `json:"apiHash,omitempty"`
	Session []byte          `json:"session,omitempty"` // gotd 的会话（含 auth key）：等于登录凭证，必须加密
	User    *User           `json:"user,omitempty"`
	Peers   map[string]Peer `json:"peers,omitempty"` // "u:<小写用户名>" 或 "id:<频道ID>" → 频道
}

// store 保存 Telegram 的登录信息（Windows 用 DPAPI，安卓用 Keystore 管理的密钥加密）。
// 它同时实现 gotd 的 session.Storage。
type store struct {
	path string
	prot account.Protector

	mu sync.Mutex
	st state
}

func openStore(path string, prot account.Protector) (*store, error) {
	if prot == nil {
		prot = account.DefaultProtector()
	}
	s := &store{path: path, prot: prot}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	text := strings.TrimSpace(string(data))
	if !strings.HasPrefix(text, storeMagic) {
		return s, errors.New("Telegram 登录信息文件格式不对，已忽略")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(text, storeMagic))
	if err != nil {
		return s, errors.New("Telegram 登录信息文件损坏，已忽略")
	}
	plain, err := prot.Unprotect(raw)
	if err != nil {
		return s, errors.New("Telegram 登录信息无法解密（可能是换了电脑或系统用户），需要重新登录")
	}
	if err := json.Unmarshal(plain, &s.st); err != nil {
		return s, errors.New("Telegram 登录信息文件损坏，已忽略")
	}
	return s, nil
}

func (s *store) saveLocked() error {
	plain, err := json.Marshal(s.st)
	if err != nil {
		return err
	}
	enc, err := s.prot.Protect(plain)
	if err != nil {
		return fmt.Errorf("加密 Telegram 登录信息失败：%w", err)
	}
	return fsutil.WriteFileAtomic(s.path, []byte(storeMagic+base64.StdEncoding.EncodeToString(enc)))
}

// LoadSession 实现 session.Storage。
func (s *store) LoadSession(context.Context) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.st.Session) == 0 {
		return nil, session.ErrNotFound
	}
	return append([]byte(nil), s.st.Session...), nil
}

// StoreSession 实现 session.Storage。
func (s *store) StoreSession(_ context.Context, data []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.st.Session = append([]byte(nil), data...)
	return s.saveLocked()
}

func (s *store) hasSession() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.st.Session) > 0
}

func (s *store) user() *User {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.st.User == nil {
		return nil
	}
	u := *s.st.User
	return &u
}

func (s *store) setUser(u *User) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.st.User = u
	return s.saveLocked()
}

// clearLogin 退出登录：删掉会话和账号（频道缓存里的 access_hash 是跟账号绑定的，也一起删）。
func (s *store) clearLogin() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.st.Session = nil
	s.st.User = nil
	s.st.Peers = nil
	return s.saveLocked()
}

func (s *store) apiCreds() (int, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.st.APIID, s.st.APIHash
}

func (s *store) setAPICreds(id int, hash string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.st.APIID, s.st.APIHash = id, hash
	return s.saveLocked()
}

func (s *store) peer(key string) (Peer, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.st.Peers[key]
	return p, ok
}

// putPeers 记住一批频道（按用户名和 ID 各存一份），一次写盘。
func (s *store) putPeers(ps ...Peer) {
	if len(ps) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.st.Peers == nil {
		s.st.Peers = map[string]Peer{}
	}
	changed := false
	for _, p := range ps {
		if p.ID == 0 || (p.Hash == 0 && p.Kind != kindChat) {
			continue
		}
		keys := []string{peerIDKey(p.ID)}
		if p.Username != "" {
			keys = append(keys, peerNameKey(p.Username))
		}
		for _, k := range keys {
			if old, ok := s.st.Peers[k]; !ok || old != p {
				s.st.Peers[k] = p
				changed = true
			}
		}
	}
	if len(s.st.Peers) > maxPeers*2 { // 太多了就清空重来（只是缓存）
		s.st.Peers = map[string]Peer{}
		for _, p := range ps {
			s.st.Peers[peerIDKey(p.ID)] = p
		}
	}
	if changed {
		_ = s.saveLocked()
	}
}

func peerIDKey(id int64) string { return fmt.Sprintf("id:%d", id) }

func peerNameKey(name string) string { return "u:" + strings.ToLower(name) }
