// Package telegram 解析和下载 Telegram 频道 / 群组里的视频和音频。
//
// 用用户自己的 Telegram 账号登录（扫码，或手机号 + 验证码 + 两步验证密码），走 MTProto 接口（gotd/td），
// 所以公开频道、已经加入的私有频道和群组都能读，不受网页版预览「内容受限」「文件太大」的限制。
// 下载交给 queue（和网盘文件同一套多连接、断点续传），见 resolver.go。
package telegram

import (
	"bufio"
	"context"
	"embed"
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/proxy"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/telegram/dcs"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"pandl/internal/account"
)

// ProviderID 是队列里 Telegram 任务的平台 ID。
const ProviderID = "telegram"

// 内置的 api_id / api_hash（每个 Telegram 客户端软件都要有自己的一对，在 my.telegram.org 申请）。
// 放在 builtin/api.txt（不进 Git，见 builtin/README.md），编译时嵌进来；也可以用
// -ldflags "-X pandl/internal/provider/telegram.builtinAPIID=… -X …builtinAPIHash=…" 写入。
// 都没有的时候，用户在登录窗口里填自己申请的。
var (
	builtinAPIID   string
	builtinAPIHash string
)

//go:embed builtin
var builtinFS embed.FS

func init() {
	if builtinAPIID != "" {
		return
	}
	data, err := builtinFS.ReadFile("builtin/api.txt")
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(data), "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok {
			continue
		}
		switch strings.TrimSpace(strings.ToLower(k)) {
		case "api_id":
			builtinAPIID = strings.TrimSpace(v)
		case "api_hash":
			builtinAPIHash = strings.TrimSpace(v)
		}
	}
}

// filePoolSize 是每个数据中心用来下载文件的连接数（每条连接同一时间只跑一个请求）。
const filePoolSize = 8

// Options 是创建 Manager 的参数。
type Options struct {
	DataDir    string
	Protector  account.Protector // nil 表示用本平台默认的（Windows 为 DPAPI）
	AppVersion string            // 软件版本，显示在 Telegram 的「设备」列表里
}

// Manager 管理 Telegram 登录、打开频道、扫描媒体和下载。所有方法都可以并发调用。
type Manager struct {
	opts  Options
	store *store

	mu       sync.Mutex
	proxy    string
	cl       *telegram.Client
	starting chan struct{} // 正在连接时不为 nil，连接完成（成功或失败）后关闭

	loginMu sync.Mutex
	login   *loginAttempt

	sessMu   sync.Mutex
	sessions map[string]*chanSession
	events   Events

	resolveMu sync.Mutex // 查用户名一个一个来（Telegram 对它限制得很严）

	stop     chan struct{}
	stopOnce sync.Once
}

// New 创建 Manager（不会马上连接 Telegram，第一次用到时才连）。
func New(opts Options) (*Manager, error) {
	st, err := openStore(filepath.Join(opts.DataDir, "telegram.dat"), opts.Protector)
	if err != nil {
		log.Printf("读取 Telegram 登录信息失败：%v", err) // 当作没有登录
	}
	if st == nil {
		return nil, err
	}
	m := &Manager{opts: opts, store: st, sessions: map[string]*chanSession{}, stop: make(chan struct{})}
	go m.gcLoop()
	return m, nil
}

// Close 断开连接。
func (m *Manager) Close() {
	m.stopOnce.Do(func() { close(m.stop) })
	m.cancelLogin()
	m.mu.Lock()
	c := m.cl
	m.cl = nil
	m.mu.Unlock()
	if c != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = c.Shutdown(ctx)
		cancel()
	}
}

// SetProxy 设置连接 Telegram 用的代理（http://、socks5:// 或 主机:端口，空表示直连）。变了就重新连接。
func (m *Manager) SetProxy(p string) {
	p = strings.TrimSpace(p)
	m.mu.Lock()
	if p == m.proxy {
		m.mu.Unlock()
		return
	}
	m.proxy = p
	c := m.cl
	m.cl = nil
	m.mu.Unlock()
	if c != nil {
		go c.Close() // 正在进行的请求会失败，下载任务会自动重试
	}
}

// ---------------------------------------------------------------- 状态

// Status 是给界面显示的登录状态。
type Status struct {
	HasAPI     bool   `json:"hasApi"`     // 有可用的 api_id（内置的或自己填的）
	BuiltinAPI bool   `json:"builtinApi"` // 软件里内置了 api_id
	CustomAPI  bool   `json:"customApi"`  // 正在用自己填的 api_id
	APIID      int    `json:"apiId"`      // 自己填的 api_id（不回显 api_hash）
	LoggedIn   bool   `json:"loggedIn"`
	User       *User  `json:"user,omitempty"`
	Login      string `json:"login,omitempty"` // 正在进行的登录：qr / code / password
}

// Status 返回登录状态（不联网）。
func (m *Manager) Status() Status {
	id, _ := m.store.apiCreds()
	_, _, err := m.creds()
	st := Status{HasAPI: err == nil, BuiltinAPI: builtinID() != 0, CustomAPI: id != 0, APIID: id}
	if u := m.store.user(); u != nil && m.store.hasSession() {
		st.LoggedIn, st.User = true, u
	}
	m.loginMu.Lock()
	if a := m.login; a != nil {
		st.Login = a.stage()
	}
	m.loginMu.Unlock()
	return st
}

// SetAPI 设置自己申请的 api_id / api_hash（id 为 0 表示改回用内置的）。换了 api_id 要重新登录。
func (m *Manager) SetAPI(ctx context.Context, id int, hash string) error {
	hash = strings.TrimSpace(hash)
	if id != 0 && (id < 0 || len(hash) != 32 || !isHex(hash)) {
		return errors.New("api_hash 应该是 32 位的字母数字（在 my.telegram.org → API development tools 里复制）")
	}
	if id == 0 {
		hash = ""
	}
	oldID, oldHash := m.store.apiCreds()
	if oldID == id && oldHash == hash {
		return nil
	}
	if m.store.hasSession() && m.store.user() != nil {
		// 登录是跟 api_id 绑定的：先用旧的凭据在服务器上退出（Telegram 的「设备」列表里不会留下一个用不了的登录）
		_ = m.Logout(ctx)
	}
	m.cancelLogin()
	m.dropClient()
	if err := m.store.setAPICreds(id, hash); err != nil {
		return err
	}
	if m.store.hasSession() {
		// 登录是跟 api_id 绑定的：换了以后旧的登录不能再用
		_ = m.store.clearLogin()
	}
	return nil
}

func isHex(s string) bool {
	for _, r := range s {
		if !strings.ContainsRune("0123456789abcdefABCDEF", r) {
			return false
		}
	}
	return true
}

func builtinID() int {
	id, _ := strconv.Atoi(strings.TrimSpace(builtinAPIID))
	if id <= 0 || len(strings.TrimSpace(builtinAPIHash)) != 32 {
		return 0
	}
	return id
}

// creds 返回要用的 api_id / api_hash：自己填的优先，否则用内置的。
func (m *Manager) creds() (int, string, error) {
	if id, hash := m.store.apiCreds(); id != 0 && hash != "" {
		return id, hash, nil
	}
	if id := builtinID(); id != 0 {
		return id, strings.TrimSpace(builtinAPIHash), nil
	}
	return 0, "", ErrNoAPI
}

// ---------------------------------------------------------------- 连接

// client 返回正在运行的客户端，没有就连接一个（第一次连接要几秒）。
func (m *Manager) client(ctx context.Context) (*telegram.Client, error) {
	for {
		m.mu.Lock()
		if c := m.cl; c != nil {
			select {
			case <-c.Done(): // 断开了（登录失效、致命错误）：重新连
				m.cl = nil
			default:
				m.mu.Unlock()
				return c, nil
			}
		}
		if wait := m.starting; wait != nil {
			m.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		done := make(chan struct{})
		m.starting = done
		proxyAddr := m.proxy
		m.mu.Unlock()

		c, err := m.connect(ctx, proxyAddr)
		m.mu.Lock()
		m.starting = nil
		if err == nil {
			if m.proxy != proxyAddr { // 连接期间代理改了：作废重连
				go c.Close()
				err = errors.New("代理设置变了，请重试")
			} else {
				m.cl = c
			}
		}
		m.mu.Unlock()
		close(done)
		if err != nil {
			return nil, friendly(err)
		}
		return c, nil
	}
}

func (m *Manager) connect(ctx context.Context, proxyAddr string) (*telegram.Client, error) {
	id, hash, err := m.creds()
	if err != nil {
		return nil, err
	}
	dial, err := dialerFor(proxyAddr)
	if err != nil {
		return nil, err
	}
	d := tg.NewUpdateDispatcher()
	d.OnLoginToken(func(context.Context, tg.Entities, *tg.UpdateLoginToken) error {
		m.loginMu.Lock()
		a := m.login
		m.loginMu.Unlock()
		if a != nil {
			a.tokenAccepted()
		}
		return nil
	})
	var c *telegram.Client
	c = telegram.NewClient(id, hash, telegram.Options{
		SessionStorage: m.store,
		UpdateHandler:  d,
		Resolver:       dcs.Plain(dcs.PlainOptions{Dial: dial}),
		Device:         m.device(),
		FilePoolSize:   filePoolSize,
		DialTimeout:    15 * time.Second,
		// 每 15 秒 ping 一次：连接在网络里「断了但没报错」（手机切网络、代理掉线）时，最多 30 秒就能发现并重连
		PingInterval: 15 * time.Second,
		Middlewares:  []telegram.Middleware{telegram.MiddlewareFunc(floodWait)},
		OnAuthLost: func(_ context.Context, err error) error {
			log.Printf("Telegram 登录已失效：%v", err)
			_ = m.store.clearLogin()
			return err // 停掉这个客户端；下次用到时会用空会话重新连接
		},
	})
	sctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	if err := c.Start(sctx, telegram.WithLifetime(context.Background())); err != nil {
		if ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded) {
			return nil, errors.New("连不上 Telegram（45 秒没有响应），请检查网络或代理")
		}
		return nil, err
	}
	return c, nil
}

func (m *Manager) device() telegram.DeviceConfig {
	ver := m.opts.AppVersion
	if ver == "" {
		ver = "2.6"
	}
	model, system := "PC", "Windows"
	switch runtime.GOOS {
	case "android":
		model, system = "Android", "Android"
	case "darwin":
		model, system = "Mac", "macOS"
	case "linux":
		model, system = "PC", "Linux"
	}
	return telegram.DeviceConfig{
		DeviceModel:    model,
		SystemVersion:  system,
		AppVersion:     ver,
		SystemLangCode: "zh-Hans",
		LangCode:       "zh-hans",
	}
}

// dropClient 断开当前连接（下次用到时重新连）。
func (m *Manager) dropClient() {
	m.mu.Lock()
	c := m.cl
	m.cl = nil
	m.mu.Unlock()
	if c != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = c.Shutdown(ctx)
		cancel()
	}
}

// api 返回已登录账号的接口；没登录时返回 ErrNotLoggedIn。
func (m *Manager) api(ctx context.Context) (*telegram.Client, *tg.Client, error) {
	if !m.store.hasSession() || m.store.user() == nil {
		return nil, nil, ErrNotLoggedIn
	}
	c, err := m.client(ctx)
	if err != nil {
		return nil, nil, err
	}
	return c, c.API(), nil
}

// call 执行一个需要登录的请求，把错误转成中文；发现登录失效时标记为未登录。
func (m *Manager) call(ctx context.Context, fn func(api *tg.Client) error) error {
	_, api, err := m.api(ctx)
	if err != nil {
		return err
	}
	err = fn(api)
	if err != nil && telegram.IsAuthLost(err) {
		_ = m.store.clearLogin()
		m.dropClientAsync()
		return ErrNotLoggedIn
	}
	return friendly(err)
}

func (m *Manager) dropClientAsync() { go m.dropClient() }

// floodWait：Telegram 要求等一会儿（FLOOD_WAIT_X，X ≤ 30 秒）时等够了自动重试；等得更久就把错误交给调用方。
// 下载文件的请求不在这里等：交给下载引擎按要求的时间退避（见 resolver.go）。
func floodWait(next tg.Invoker) telegram.InvokeFunc {
	return func(ctx context.Context, input bin.Encoder, output bin.Decoder) error {
		if _, ok := input.(*tg.UploadGetFileRequest); ok {
			return next.Invoke(ctx, input, output)
		}
		for attempt := 0; ; attempt++ {
			err := next.Invoke(ctx, input, output)
			d, ok := tgerr.AsFloodWait(err)
			if !ok || attempt >= 3 || d > 30*time.Second {
				return err
			}
			t := time.NewTimer(d + 500*time.Millisecond)
			select {
			case <-t.C:
			case <-ctx.Done():
				t.Stop()
				return ctx.Err()
			}
		}
	}
}

// ---------------------------------------------------------------- 代理

// dialerFor 返回连接 Telegram 服务器用的拨号函数：直连、HTTP 代理（CONNECT）或 SOCKS5 代理。
//
// 只用 IPv4（和 Telegram 电脑版默认一样）：gotd 会同时连一个数据中心的所有地址、谁先连上用谁，
// 手机上的代理 / VPN App 往往只接管 IPv4，IPv6 的连接就绕过代理直连出去——能连上，但下载一会儿就卡住。
func dialerFor(p string) (dcs.DialFunc, error) {
	d, err := baseDialer(p)
	if err != nil {
		return nil, err
	}
	return ipv4Only(d), nil
}

var errNoIPv6 = errors.New("不使用 IPv6 地址")

func ipv4Only(d dcs.DialFunc) dcs.DialFunc {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if host, _, err := net.SplitHostPort(addr); err == nil {
			if ip := net.ParseIP(host); ip != nil && ip.To4() == nil {
				return nil, errNoIPv6
			}
		}
		if network == "tcp" {
			network = "tcp4"
		}
		return d(ctx, network, addr)
	}
}

func baseDialer(p string) (dcs.DialFunc, error) {
	direct := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	p = strings.TrimSpace(p)
	if p == "" {
		return direct.DialContext, nil
	}
	if !strings.Contains(p, "://") {
		p = "http://" + p
	}
	u, err := url.Parse(p)
	if err != nil || u.Host == "" {
		return nil, fmt.Errorf("代理地址格式不对：%s", p)
	}
	switch strings.ToLower(u.Scheme) {
	case "socks5", "socks5h", "socks":
		d, err := proxy.FromURL(&url.URL{Scheme: "socks5", Host: u.Host, User: u.User}, direct)
		if err != nil {
			return nil, fmt.Errorf("代理地址格式不对：%w", err)
		}
		cd, ok := d.(proxy.ContextDialer)
		if !ok {
			return nil, errors.New("SOCKS5 代理不支持")
		}
		return cd.DialContext, nil
	case "http", "https":
		return httpConnect(direct, u), nil
	}
	return nil, fmt.Errorf("不支持的代理类型：%s（只支持 http:// 和 socks5://）", u.Scheme)
}

// httpConnect 通过 HTTP 代理的 CONNECT 方法连接（Clash、v2rayN 等的「HTTP 代理端口」都支持）。
func httpConnect(direct *net.Dialer, u *url.URL) dcs.DialFunc {
	auth := ""
	if u.User != nil {
		pw, _ := u.User.Password()
		auth = "Proxy-Authorization: Basic " +
			base64.StdEncoding.EncodeToString([]byte(u.User.Username()+":"+pw)) + "\r\n"
	}
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := direct.DialContext(ctx, "tcp", u.Host)
		if err != nil {
			return nil, fmt.Errorf("连不上代理 %s：%w", u.Host, err)
		}
		deadline := time.Now().Add(20 * time.Second)
		if dl, ok := ctx.Deadline(); ok && dl.Before(deadline) {
			deadline = dl
		}
		_ = conn.SetDeadline(deadline)
		req := "CONNECT " + addr + " HTTP/1.1\r\nHost: " + addr + "\r\n" + auth + "\r\n"
		if _, err := conn.Write([]byte(req)); err != nil {
			conn.Close()
			return nil, err
		}
		br := bufio.NewReader(conn)
		resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
		if err != nil {
			conn.Close()
			return nil, fmt.Errorf("代理没有正确回应：%w", err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			conn.Close()
			return nil, fmt.Errorf("代理拒绝连接 Telegram：%s", resp.Status)
		}
		_ = conn.SetDeadline(time.Time{})
		if br.Buffered() > 0 {
			return &bufferedConn{Conn: conn, r: br}, nil
		}
		return conn, nil
	}
}

type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) { return c.r.Read(p) }

// ---------------------------------------------------------------- 清理

func (m *Manager) gcLoop() {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		select {
		case <-m.stop:
			return
		case <-t.C:
			m.gcSessions()
		}
	}
}
