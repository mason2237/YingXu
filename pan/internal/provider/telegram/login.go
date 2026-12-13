package telegram

import (
	"context"
	"encoding/base64"
	"errors"
	"log"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/skip2/go-qrcode"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/telegram/auth"
	"github.com/gotd/td/telegram/auth/qrlogin"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// 登录状态
const (
	stageQR       = "qr"       // 显示二维码，等手机上的 Telegram 扫码
	stageCode     = "code"     // 验证码已发出，等用户输入
	stagePassword = "password" // 账号开了两步验证，等用户输入密码
	stageDone     = "done"     // 登录成功
	stageError    = "error"    // 失败（看 Error）
)

// LoginState 是一次登录的当前状态（界面每秒查一次）。
type LoginState struct {
	Stage     string `json:"stage"`
	QR        string `json:"qr,omitempty"`        // 二维码内容（tg://login?token=…）
	QRImage   string `json:"qrImage,omitempty"`   // 二维码图片（PNG 的 data URI）
	QRSeq     int    `json:"qrSeq,omitempty"`     // 二维码每刷新一次加 1
	ExpiresIn int    `json:"expiresIn,omitempty"` // 二维码还有几秒过期
	CodeVia   string `json:"codeVia,omitempty"`   // 验证码发到哪里：app / sms / call / email / fragment
	CodeLen   int    `json:"codeLen,omitempty"`
	NextVia   string `json:"nextVia,omitempty"` // 「重新发送」会改用什么方式
	Timeout   int    `json:"timeout,omitempty"` // 多少秒后可以重新发送
	Hint      string `json:"hint,omitempty"`    // 两步验证密码的提示
	Error     string `json:"error,omitempty"`
	User      *User  `json:"user,omitempty"`
}

type loginAttempt struct {
	m      *Manager
	ctx    context.Context
	cancel context.CancelFunc
	token  chan struct{} // 收到 updateLoginToken（二维码被扫了）

	mu       sync.Mutex
	st       LoginState
	qrExpire time.Time
	phone    string
	codeHash string
	busy     bool // 正在提交验证码 / 密码
}

func (a *loginAttempt) stage() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.st.Stage
}

func (a *loginAttempt) tokenAccepted() {
	select {
	case a.token <- struct{}{}:
	default:
	}
}

func (a *loginAttempt) set(fn func(st *LoginState)) {
	a.mu.Lock()
	fn(&a.st)
	a.mu.Unlock()
}

func (a *loginAttempt) fail(err error) {
	if errors.Is(err, context.Canceled) {
		return
	}
	msg := friendly(err).Error()
	a.set(func(st *LoginState) { st.Stage, st.Error = stageError, msg })
}

// newAttempt 取消之前的登录，开始新的一次。
func (m *Manager) newAttempt() *loginAttempt {
	m.cancelLogin()
	ctx, cancel := context.WithCancel(context.Background())
	a := &loginAttempt{m: m, ctx: ctx, cancel: cancel, token: make(chan struct{}, 1)}
	m.loginMu.Lock()
	m.login = a
	m.loginMu.Unlock()
	return a
}

func (m *Manager) cancelLogin() {
	m.loginMu.Lock()
	a := m.login
	m.login = nil
	m.loginMu.Unlock()
	if a != nil {
		a.cancel()
	}
}

func (m *Manager) attempt() (*loginAttempt, error) {
	m.loginMu.Lock()
	a := m.login
	m.loginMu.Unlock()
	if a == nil {
		return nil, errors.New("登录已经结束，请重新开始")
	}
	return a, nil
}

// LoginState 返回当前登录的状态。
func (m *Manager) LoginState() LoginState {
	a, err := m.attempt()
	if err != nil {
		if st := m.Status(); st.LoggedIn {
			return LoginState{Stage: stageDone, User: st.User}
		}
		return LoginState{Stage: stageError, Error: err.Error()}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	st := a.st
	if st.Stage == stageQR && !a.qrExpire.IsZero() {
		st.ExpiresIn = max(0, int(time.Until(a.qrExpire).Seconds()))
	}
	return st
}

// CancelLogin 关掉登录窗口时调用。
func (m *Manager) CancelLogin() { m.cancelLogin() }

// connectForLogin 连接 Telegram（还没登录也可以连）。已经登录的先退出：一个软件只登录一个账号。
func (m *Manager) connectForLogin(ctx context.Context) (*telegram.Client, error) {
	if m.store.hasSession() && m.store.user() != nil {
		if err := m.Logout(ctx); err != nil {
			log.Printf("退出旧的 Telegram 账号失败：%v", err)
		}
	}
	return m.client(ctx)
}

// ---------------------------------------------------------------- 扫码登录

// StartQR 开始扫码登录：返回二维码，之后用 LoginState 查进度（二维码过期会自动换新的）。
func (m *Manager) StartQR(ctx context.Context) (LoginState, error) {
	a := m.newAttempt()
	c, err := m.connectForLogin(ctx)
	if err != nil {
		m.cancelLogin()
		return LoginState{}, err
	}
	id, hash, _ := m.creds()
	shown := make(chan struct{})
	var once sync.Once
	go func() {
		defer once.Do(func() { close(shown) })
		qr := qrlogin.NewQR(c.API(), id, hash, qrlogin.Options{Migrate: c.MigrateTo})
		res, err := qr.Auth(a.ctx, qrlogin.LoggedIn(a.token), func(_ context.Context, t qrlogin.Token) error {
			img := ""
			if png, err := qrcode.Encode(t.URL(), qrcode.Medium, 512); err == nil {
				img = "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
			}
			a.mu.Lock()
			a.st.Stage, a.st.QR, a.st.QRImage, a.st.Error = stageQR, t.URL(), img, ""
			a.st.QRSeq++
			a.qrExpire = t.Expires()
			a.mu.Unlock()
			once.Do(func() { close(shown) })
			return nil
		})
		switch {
		case err == nil:
			a.done(res.User)
		case tgerr.Is(err, "SESSION_PASSWORD_NEEDED"):
			a.askPassword(c)
		default:
			a.fail(err)
		}
	}()
	select {
	case <-shown:
	case <-ctx.Done():
		m.cancelLogin()
		return LoginState{}, ctx.Err()
	}
	st := m.LoginState()
	if st.Stage == stageError {
		m.cancelLogin()
		return st, errors.New(st.Error)
	}
	return st, nil
}

// ---------------------------------------------------------------- 手机号登录

// SendCode 给手机号发验证码（一般发到这个号码已经登录的 Telegram App 里，不是短信）。
func (m *Manager) SendCode(ctx context.Context, phone string) (LoginState, error) {
	phone = normalizePhone(phone)
	if len(phone) < 8 {
		return LoginState{}, errors.New(rpcMessages["PHONE_NUMBER_INVALID"])
	}
	a := m.newAttempt()
	c, err := m.connectForLogin(ctx)
	if err != nil {
		m.cancelLogin()
		return LoginState{}, err
	}
	sent, err := c.Auth().SendCode(ctx, phone, auth.SendCodeOptions{})
	if err != nil {
		m.cancelLogin()
		return LoginState{}, friendly(err)
	}
	a.phone = phone
	if err := a.applySentCode(sent); err != nil {
		m.cancelLogin()
		return LoginState{}, err
	}
	return m.LoginState(), nil
}

// ResendCode 换一种方式重新发验证码（例如改发短信）。
func (m *Manager) ResendCode(ctx context.Context) (LoginState, error) {
	a, err := m.attempt()
	if err != nil {
		return LoginState{}, err
	}
	c, err := m.client(ctx)
	if err != nil {
		return LoginState{}, err
	}
	sent, err := c.Auth().ResendCode(ctx, a.phone, a.codeHash)
	if err != nil {
		return LoginState{}, friendly(err)
	}
	if err := a.applySentCode(sent); err != nil {
		return LoginState{}, err
	}
	return m.LoginState(), nil
}

func (a *loginAttempt) applySentCode(sent tg.AuthSentCodeClass) error {
	switch s := sent.(type) {
	case *tg.AuthSentCode:
		via, n := codeVia(s.Type)
		next := ""
		if t, ok := s.GetNextType(); ok {
			next = nextVia(t)
		}
		timeout, _ := s.GetTimeout()
		a.mu.Lock()
		a.codeHash = s.PhoneCodeHash
		a.st = LoginState{Stage: stageCode, CodeVia: via, CodeLen: n, NextVia: next, Timeout: timeout}
		a.mu.Unlock()
		if via == "email_setup" {
			return errors.New("Telegram 要求这个账号先绑定邮箱才能在新设备上登录，请先在手机 App 里设置登录邮箱，或改用扫码登录")
		}
		return nil
	case *tg.AuthSentCodeSuccess:
		if au, ok := s.Authorization.(*tg.AuthAuthorization); ok {
			a.done(au.User)
			return nil
		}
		return errors.New("登录需要注册新账号，请先在 Telegram App 里注册")
	case *tg.AuthSentCodePaymentRequired:
		return errors.New("Telegram 要求付费才能给这个号码发验证码，请改用扫码登录")
	}
	return errors.New("Telegram 返回了无法识别的验证码信息，请改用扫码登录")
}

// SignIn 提交验证码。
func (m *Manager) SignIn(ctx context.Context, code string) (LoginState, error) {
	a, err := m.attempt()
	if err != nil {
		return LoginState{}, err
	}
	code = strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || r == '-' {
			return -1
		}
		return r
	}, code)
	if code == "" {
		return LoginState{}, errors.New(rpcMessages["PHONE_CODE_EMPTY"])
	}
	if !a.begin() {
		return m.LoginState(), nil
	}
	defer a.end()
	c, err := m.client(ctx)
	if err != nil {
		return LoginState{}, err
	}
	au, err := c.Auth().SignIn(ctx, a.phone, code, a.codeHash)
	switch {
	case errors.Is(err, auth.ErrPasswordAuthNeeded):
		a.askPassword(c)
		return m.LoginState(), nil
	case err != nil:
		return LoginState{}, friendly(err) // 验证码不对：停在输入验证码这一步
	}
	a.done(au.User)
	return m.LoginState(), nil
}

// ---------------------------------------------------------------- 两步验证

func (a *loginAttempt) askPassword(c *telegram.Client) {
	hint := ""
	ctx, cancel := context.WithTimeout(a.ctx, 15*time.Second)
	defer cancel()
	if p, err := c.API().AccountGetPassword(ctx); err == nil {
		hint, _ = p.GetHint()
	}
	a.set(func(st *LoginState) {
		*st = LoginState{Stage: stagePassword, Hint: hint}
	})
}

// Password 提交两步验证密码。
func (m *Manager) Password(ctx context.Context, password string) (LoginState, error) {
	a, err := m.attempt()
	if err != nil {
		return LoginState{}, err
	}
	if a.stage() != stagePassword {
		return LoginState{}, errors.New("现在不需要输入密码")
	}
	if password == "" {
		return LoginState{}, errors.New("请输入两步验证密码")
	}
	if !a.begin() {
		return m.LoginState(), nil
	}
	defer a.end()
	c, err := m.client(ctx)
	if err != nil {
		return LoginState{}, err
	}
	au, err := c.Auth().Password(ctx, password)
	if err != nil {
		if errors.Is(err, auth.ErrPasswordInvalid) {
			return LoginState{}, errors.New(rpcMessages["PASSWORD_HASH_INVALID"])
		}
		return LoginState{}, friendly(err)
	}
	a.done(au.User)
	return m.LoginState(), nil
}

func (a *loginAttempt) begin() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.busy {
		return false
	}
	a.busy = true
	return true
}

func (a *loginAttempt) end() {
	a.mu.Lock()
	a.busy = false
	a.mu.Unlock()
}

// done 登录成功：记下账号信息。
func (a *loginAttempt) done(uc tg.UserClass) {
	u := userInfo(uc)
	if u == nil {
		a.fail(errors.New("登录成功了，但没拿到账号信息，请重试"))
		return
	}
	if err := a.m.store.setUser(u); err != nil {
		a.fail(err)
		return
	}
	log.Printf("Telegram 已登录：%s", u.Name)
	a.set(func(st *LoginState) { *st = LoginState{Stage: stageDone, User: u} })
}

// ---------------------------------------------------------------- 退出

// Logout 退出登录（在 Telegram 的「设备」列表里也会消失）。
func (m *Manager) Logout(ctx context.Context) error {
	m.cancelLogin()
	m.closeAllSessions()
	m.mu.Lock()
	c := m.cl
	m.mu.Unlock()
	var err error
	if c != nil && m.store.hasSession() {
		lctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		_, err = c.LogOut(lctx)
		cancel()
	} else if m.store.hasSession() && m.store.user() != nil {
		// 还没连上：连上再退出，否则服务器上的登录还在
		if c2, cerr := m.client(ctx); cerr == nil {
			lctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			_, err = c2.LogOut(lctx)
			cancel()
		} else {
			err = cerr
		}
	}
	m.dropClient()
	if cerr := m.store.clearLogin(); cerr != nil && err == nil {
		err = cerr
	}
	if err != nil {
		log.Printf("Telegram 退出登录：%v", err)
	}
	return nil // 本机的登录信息已经删掉了；服务器上的退出失败不影响
}

// ---------------------------------------------------------------- 工具

func userInfo(uc tg.UserClass) *User {
	u, ok := uc.(*tg.User)
	if !ok {
		return nil
	}
	name := strings.TrimSpace(u.FirstName + " " + u.LastName)
	if name == "" {
		name = u.Username
	}
	return &User{ID: u.ID, Name: name, Username: u.Username, Phone: maskPhone(u.Phone), Premium: u.Premium}
}

// maskPhone 只留号码的头尾：+86138****5678
func maskPhone(p string) string {
	p = strings.TrimPrefix(strings.TrimSpace(p), "+")
	if len(p) < 6 {
		return ""
	}
	keep := min(max(len(p)-8, 2), len(p)-4)
	return "+" + p[:keep] + "****" + p[len(p)-4:]
}

func normalizePhone(p string) string {
	var b strings.Builder
	for i, r := range strings.TrimSpace(p) {
		switch {
		case r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '+' && i == 0:
			b.WriteRune(r)
		}
	}
	s := b.String()
	if strings.HasPrefix(s, "00") {
		s = "+" + s[2:]
	}
	if !strings.HasPrefix(s, "+") {
		if len(s) == 11 && s[0] == '1' { // 中国大陆的 11 位手机号没写国家代码
			s = "+86" + s
		} else {
			s = "+" + s
		}
	}
	return s
}

func codeVia(t tg.AuthSentCodeTypeClass) (string, int) {
	switch v := t.(type) {
	case *tg.AuthSentCodeTypeApp:
		return "app", v.Length
	case *tg.AuthSentCodeTypeSMS:
		return "sms", v.Length
	case *tg.AuthSentCodeTypeCall:
		return "call", v.Length
	case *tg.AuthSentCodeTypeFlashCall:
		return "flashcall", 0
	case *tg.AuthSentCodeTypeMissedCall:
		return "missedcall", v.Length
	case *tg.AuthSentCodeTypeEmailCode:
		return "email", v.Length
	case *tg.AuthSentCodeTypeSetUpEmailRequired:
		return "email_setup", 0
	case *tg.AuthSentCodeTypeFragmentSMS:
		return "fragment", v.Length
	case *tg.AuthSentCodeTypeFirebaseSMS:
		return "sms", v.Length
	case *tg.AuthSentCodeTypeSMSWord, *tg.AuthSentCodeTypeSMSPhrase:
		return "sms", 0
	}
	return "app", 0
}

func nextVia(t tg.AuthCodeTypeClass) string {
	switch t.(type) {
	case *tg.AuthCodeTypeSMS:
		return "sms"
	case *tg.AuthCodeTypeCall:
		return "call"
	case *tg.AuthCodeTypeFlashCall, *tg.AuthCodeTypeMissedCall:
		return "call"
	case *tg.AuthCodeTypeFragmentSMS:
		return "fragment"
	}
	return ""
}
