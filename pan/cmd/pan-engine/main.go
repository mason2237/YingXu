// pan-engine：网盘下载核心的后台进程，给电脑版界面（Python）用。
//
// 用法：pan-engine.exe -data <数据目录> -download <默认下载目录>
//
// 通信（UTF-8，一行一个 JSON）：
//
//	标准输入：请求 {"id":1,"method":"openShare","params":{...}}（id 为 0 表示不需要回复）
//	标准输出：回复 {"id":1,"result":...} 或 {"id":1,"error":"..."}；
//	          事件 {"event":"ready"|"tasks"|"progress"|"addProgress"|"listProgress"|"tgScanProgress"|"captcha"|"fatal","data":...}
//	标准错误：日志
//
// 标准输入关闭（界面退出或崩溃）时保存进度后退出；也可以发 shutdown 请求。
// 业务逻辑都在 internal/core（和原来的 PanDL 网盘下载器同一套），这里只做转发。
// Telegram 频道（tg 开头的方法）在 internal/provider/telegram，下载也走同一个队列。
// Modified for YingXu on 2026-12-12. See YINGXU-CHANGES.md.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"pandl/internal/config"
	"pandl/internal/core"
	"pandl/internal/provider/telegram"
	"pandl/internal/queue"
	"pandl/internal/share"
)

const version = "1.1.0-yx4"

func main() {
	os.Setenv("YINGXU_PRIVATE_QUEUE", "1")
	dataDir := flag.String("data", "", "保存任务、账号和设置的目录")
	downloadDir := flag.String("download", "", "默认下载目录")
	appVersion := flag.String("app-version", "", "软件版本（Telegram 的「设备」列表里显示）")
	flag.Parse()
	log.SetOutput(os.Stderr)
	log.SetFlags(log.Ltime)

	out := &writer{w: bufio.NewWriter(os.Stdout)}
	fatal := func(msg string) {
		out.send(event{Event: "fatal", Data: msg})
		os.Exit(2)
	}
	if *dataDir == "" {
		fatal("缺少 -data 参数")
	}
	if *downloadDir == "" {
		home, _ := os.UserHomeDir()
		*downloadDir = filepath.Join(home, "Downloads")
	}
	if err := os.MkdirAll(*dataDir, 0o755); err != nil {
		fatal("无法创建数据目录：" + err.Error())
	}
	unlock, err := lockDir(*dataDir)
	if err != nil {
		fatal("网盘下载数据正被另一个窗口使用，请先关闭它")
	}
	defer unlock()

	prot, err := keyProtectorFromEnv()
	if err != nil {
		fatal("账号加密密钥不对：" + err.Error())
	}
	bridge := newBridge(out)
	c, err := core.New(core.Options{
		Interactive: true,
		DataDir:     *dataDir,
		Defaults:    config.Defaults(*downloadDir),
		Events:      bridge,
		Protector:   prot, // nil = 本平台默认（Windows 为 DPAPI）
		AppVersion:  *appVersion,
	})
	if err != nil {
		fatal("网盘下载核心启动失败：" + err.Error())
	}
	c.Telegram.SetEvents(bridge)
	c.Queue.PauseAll()
	c.Start()
	s := &server{core: c, out: out, inflight: map[int64]context.CancelFunc{}}
	s.base, s.stop = context.WithCancel(context.Background())
	out.send(event{Event: "ready", Data: map[string]any{"version": version, "settings": c.Queue.Settings()}})

	in := bufio.NewReaderSize(os.Stdin, 1<<20)
	for {
		line, err := in.ReadBytes('\n')
		if len(line) > 0 {
			var req request
			if jerr := json.Unmarshal(line, &req); jerr != nil {
				log.Printf("无法识别的请求：%v", jerr)
			} else if req.Method == "shutdown" {
				s.shutdown(bridge)
				out.send(reply{ID: req.ID, Result: true})
				return
			} else {
				s.handle(req)
			}
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				log.Printf("读取请求失败：%v", err)
			}
			s.shutdown(bridge) // 界面已经退出：保存进度
			return
		}
	}
}

// ---------------------------------------------------------------- 输出

type reply struct {
	ID     int64  `json:"id"`
	Result any    `json:"result"`
	Error  string `json:"error,omitempty"`
}

type event struct {
	Event string `json:"event"`
	Data  any    `json:"data,omitempty"`
}

type writer struct {
	mu sync.Mutex
	w  *bufio.Writer
}

func (w *writer) send(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		log.Printf("编码输出失败：%v", err)
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.w.Write(b)
	w.w.WriteByte('\n')
	w.w.Flush()
}

// ---------------------------------------------------------------- 请求

type request struct {
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

// params 是所有方法参数的并集（各方法只用到其中几个）。
type params struct {
	Extra      []string         `json:"extra"`
	ShareKiB   int              `json:"shareKiB"`
	Text       string           `json:"text"`
	Link       share.Link       `json:"link"`
	Pwd        string           `json:"pwd"`
	SessionID  string           `json:"sessionId"`
	DirID      string           `json:"dirId"`
	Entries    []share.Entry    `json:"entries"`
	SaveDir    string           `json:"saveDir"`
	Provider   string           `json:"provider"`
	QRID       string           `json:"qrId"`
	Token      string           `json:"token"`
	ID         string           `json:"id"`
	IDs        []string         `json:"ids"`
	DeleteFile bool             `json:"deleteFile"`
	Code       string           `json:"code"`
	Settings   *config.Settings `json:"settings"`
	Request    int64            `json:"request"`
	// Telegram
	URL      string `json:"url"`
	Kind     string `json:"kind"`
	Limit    int    `json:"limit"`
	Phone    string `json:"phone"`
	Password string `json:"password"`
	APIID    int    `json:"apiId"`
	APIHash  string `json:"apiHash"`
	Proxy    string `json:"proxy"`
}

type server struct {
	core     *core.Core
	out      *writer
	base     context.Context
	stop     context.CancelFunc
	mu       sync.Mutex
	inflight map[int64]context.CancelFunc
	wg       sync.WaitGroup
	once     sync.Once
}

// 很快就能返回的方法按收到的顺序直接执行（例如先暂停再继续，顺序不能乱）；其余的放到后台，不阻塞后面的请求。
var inline = map[string]bool{
	"btTuning": true, "btCatalog": true,
	"btCacheInspect": true, "btCacheClear": true,
	"ping": true, "cancel": true, "detect": true, "closeShare": true, "accounts": true, "logout": true,
	"listTasks": true, "pause": true, "resume": true, "pauseMany": true, "resumeMany": true,
	"pauseAll": true, "resumeAll": true, "clearCompleted": true, "retryFailed": true,
	"getSettings": true, "saveSettings": true, "pendingCaptchas": true, "submitCaptcha": true, "cancelCaptcha": true,
	"debugStacks": true, "tgStatus": true, "tgConfig": true, "tgLoginState": true, "tgCancelLogin": true, "tgDetect": true, "tgClose": true,
}

func (s *server) handle(req request) {
	if inline[req.Method] {
		s.run(req)
		return
	}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		s.run(req)
	}()
}

func (s *server) run(req request) {
	ctx, cancel := context.WithCancel(s.base)
	defer cancel()
	if req.ID != 0 {
		s.mu.Lock()
		s.inflight[req.ID] = cancel
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			delete(s.inflight, req.ID)
			s.mu.Unlock()
		}()
	}
	var p params
	if len(req.Params) > 0 {
		if err := json.Unmarshal(req.Params, &p); err != nil {
			s.reply(req.ID, nil, fmt.Errorf("参数格式不对：%w", err))
			return
		}
	}
	res, err := s.dispatch(ctx, req.Method, p)
	s.reply(req.ID, res, err)
}

func (s *server) reply(id int64, res any, err error) {
	if id == 0 {
		return
	}
	if err != nil {
		msg := err.Error()
		if errors.Is(err, context.Canceled) {
			msg = "已取消"
		}
		s.out.send(reply{ID: id, Error: msg})
		return
	}
	s.out.send(reply{ID: id, Result: res})
}

func (s *server) dispatch(ctx context.Context, method string, p params) (any, error) {
	c := s.core
	q := c.Queue
	switch method {
	case "btCacheInspect":
		return c.TorrentCache(ctx, false, "")
	case "btCacheClear":
		return c.TorrentCache(ctx, true, p.ID)
	case "btCatalog":
		return c.BTCatalog(), nil
	case "btTuning":
		return nil, c.SetBTTuning(p.Extra, p.ShareKiB)
	case "ping":
		return version, nil
	case "debugStacks": // 排查卡住的问题：返回所有 goroutine 的调用栈
		buf := make([]byte, 4<<20)
		return string(buf[:runtime.Stack(buf, true)]), nil
	case "cancel": // 取消一个还在进行的请求（例如关掉了还在读取的分享）
		s.mu.Lock()
		cancel := s.inflight[p.Request]
		s.mu.Unlock()
		if cancel != nil {
			cancel()
		}
		return nil, nil

	// 链接识别与分享解析
	case "detect":
		return c.Detect(p.Text), nil
	case "openShare":
		return c.OpenShare(ctx, p.Link, p.Pwd)
	case "listDir":
		return c.ListShareDir(ctx, p.SessionID, p.DirID)
	case "listTree":
		return c.ListShareTree(ctx, p.SessionID, p.IDs)
	case "addShareTasks":
		return c.AddShareTasks(ctx, p.SessionID, p.Entries, p.SaveDir)
	case "closeShare":
		c.CloseShare(p.SessionID)
		return nil, nil
	case "downloadNote":
		return c.ShareDownloadNote(p.SessionID)

	// 账号
	case "accounts":
		return c.Accounts(), nil
	case "startQR":
		return c.StartQRLogin(ctx, p.Provider)
	case "pollQR":
		return c.PollQRLogin(ctx, p.Provider, p.QRID)
	case "loginToken":
		return c.LoginWithToken(ctx, p.Provider, p.Token)
	case "refreshAccount":
		return c.RefreshAccount(ctx, p.Provider)
	case "logout":
		return nil, c.Logout(p.Provider)

	// 下载队列
	case "listTasks":
		return q.List(), nil
	case "pause":
		return nil, q.Pause(p.ID)
	case "resume":
		return nil, q.Resume(p.ID)
	case "pauseMany":
		return nil, each(p.IDs, q.Pause)
	case "resumeMany":
		return nil, each(p.IDs, q.Resume)
	case "removeMany":
		return nil, each(p.IDs, func(id string) error { return q.Remove(id, p.DeleteFile) })
	case "pauseAll":
		q.PauseAll()
		return nil, nil
	case "resumeAll":
		q.ResumeAll()
		return nil, nil
	case "clearCompleted":
		q.ClearCompleted()
		return nil, nil
	case "retryFailed":
		return q.RetryFailed(), nil
	case "getSettings":
		return q.Settings(), nil
	case "saveSettings":
		if p.Settings == nil {
			return nil, errors.New("缺少设置")
		}
		return q.UpdateSettings(*p.Settings)

	// 验证码
	case "pendingCaptchas":
		return c.PendingCaptchas(), nil
	case "submitCaptcha":
		return nil, c.SubmitCaptcha(p.ID, p.Code)
	case "cancelCaptcha":
		return nil, c.CancelCaptcha(p.ID)
	}
	if strings.HasPrefix(method, "tg") {
		return s.telegram(ctx, method, p)
	}
	return nil, fmt.Errorf("未知的方法：%s", method)
}

// telegram 处理 Telegram 相关的请求。
func (s *server) telegram(ctx context.Context, method string, p params) (any, error) {
	t := s.core.Telegram
	switch method {
	case "tgStatus":
		return t.Status(), nil
	case "tgConfig": // 连接 Telegram 用的代理（界面算好的：自己填的代理，或者系统代理）
		t.SetProxy(p.Proxy)
		return nil, nil
	case "tgSetApi":
		if err := t.SetAPI(ctx, p.APIID, p.APIHash); err != nil {
			return nil, err
		}
		return t.Status(), nil
	case "tgDetect":
		links := telegram.FindLinks(p.Text)
		if links == nil {
			links = []telegram.Link{}
		}
		return links, nil

	// 登录
	case "tgLoginQR":
		return t.StartQR(ctx)
	case "tgLoginState":
		return t.LoginState(), nil
	case "tgSendCode":
		return t.SendCode(ctx, p.Phone)
	case "tgResendCode":
		return t.ResendCode(ctx)
	case "tgSignIn":
		return t.SignIn(ctx, p.Code)
	case "tgPassword":
		return t.Password(ctx, p.Password)
	case "tgCancelLogin":
		t.CancelLogin()
		return nil, nil
	case "tgLogout":
		return nil, t.Logout(ctx)

	// 频道
	case "tgDialogs":
		return t.Dialogs(ctx)
	case "tgOpen":
		l, ok := telegram.ParseLink(p.URL)
		if !ok {
			return nil, errors.New("不是 Telegram 频道 / 消息链接")
		}
		return t.Open(ctx, l)
	case "tgScan":
		return t.Scan(ctx, p.SessionID, p.Kind, p.Limit)
	case "tgThumbs":
		return t.Thumbs(ctx, p.SessionID, p.IDs)
	case "tgDownload":
		return s.core.AddTelegramTasks(p.SessionID, p.IDs, p.SaveDir)
	case "tgClose":
		t.CloseSession(p.SessionID)
		return nil, nil
	}
	return nil, fmt.Errorf("未知的方法：%s", method)
}

// each 对每个任务执行操作，返回第一个错误（任务已不存在之类的不影响其它任务）。
func each(ids []string, fn func(string) error) error {
	var first error
	for _, id := range ids {
		if err := fn(id); err != nil && first == nil {
			first = err
		}
	}
	return first
}

func (s *server) shutdown(b *bridge) {
	s.once.Do(func() {
		s.stop() // 取消还在进行的解析请求
		s.core.Close()
		b.close()
	})
}

// ---------------------------------------------------------------- 事件（合并后发给界面）

// tasksChanged 是合并后的一批任务变化：一次添加几千个文件时界面也不会卡。
type tasksChanged struct {
	Updated []queue.TaskView `json:"updated"`
	Removed []string         `json:"removed"`
}

type bridge struct {
	out      *writer
	mu       sync.Mutex
	index    map[string]int
	updated  []queue.TaskView
	removed  []string
	gone     map[string]bool
	progress *queue.Progress
	addProg  *core.AddProgress
	listProg map[string]core.ListProgress     // 文件夹 → 读取进度（只留最新的）
	scanProg map[string]telegram.ScanProgress // Telegram 频道的分类 → 扫描进度（只留最新的）
	captcha  bool
	wake     chan struct{}
	quit     chan struct{}
	done     chan struct{}
}

func newBridge(out *writer) *bridge {
	b := &bridge{out: out, index: map[string]int{}, gone: map[string]bool{},
		wake: make(chan struct{}, 1), quit: make(chan struct{}), done: make(chan struct{})}
	go b.loop()
	return b
}

func (b *bridge) loop() {
	defer close(b.done)
	for {
		select {
		case <-b.wake:
		case <-b.quit:
			b.flush()
			return
		}
		b.flush()
		select { // 这段时间里的事件合并到下一批
		case <-b.quit:
			b.flush()
			return
		case <-timeAfter():
		}
	}
}

func (b *bridge) signal() {
	select {
	case b.wake <- struct{}{}:
	default:
	}
}

func (b *bridge) flush() {
	b.mu.Lock()
	changed := tasksChanged{Updated: b.updated, Removed: b.removed}
	progress, addProg, listProg, scanProg, captcha := b.progress, b.addProg, b.listProg, b.scanProg, b.captcha
	b.index, b.gone = map[string]int{}, map[string]bool{}
	b.updated, b.removed, b.progress, b.addProg, b.listProg, b.scanProg, b.captcha = nil, nil, nil, nil, nil, nil, false
	b.mu.Unlock()
	if len(changed.Updated) > 0 || len(changed.Removed) > 0 {
		if changed.Updated == nil {
			changed.Updated = []queue.TaskView{}
		}
		if changed.Removed == nil {
			changed.Removed = []string{}
		}
		b.out.send(event{Event: "tasks", Data: changed})
	}
	if progress != nil {
		b.out.send(event{Event: "progress", Data: progress})
	}
	if addProg != nil {
		b.out.send(event{Event: "addProgress", Data: addProg})
	}
	for _, p := range listProg {
		b.out.send(event{Event: "listProgress", Data: p})
	}
	for _, p := range scanProg {
		b.out.send(event{Event: "tgScanProgress", Data: p})
	}
	if captcha {
		b.out.send(event{Event: "captcha"})
	}
}

func (b *bridge) TaskUpdated(v queue.TaskView) {
	b.mu.Lock()
	if !b.gone[v.ID] {
		if i, ok := b.index[v.ID]; ok {
			b.updated[i] = v
		} else {
			b.index[v.ID] = len(b.updated)
			b.updated = append(b.updated, v)
		}
	}
	b.mu.Unlock()
	b.signal()
}

func (b *bridge) TaskRemoved(id string) {
	b.mu.Lock()
	if !b.gone[id] {
		b.gone[id] = true
		b.removed = append(b.removed, id)
		if i, ok := b.index[id]; ok { // 同一批里先更新后删除：只发删除
			b.updated = append(b.updated[:i], b.updated[i+1:]...)
			delete(b.index, id)
			for k, j := range b.index {
				if j > i {
					b.index[k] = j - 1
				}
			}
		}
	}
	b.mu.Unlock()
	b.signal()
}

func (b *bridge) Progress(p queue.Progress) {
	b.mu.Lock()
	b.progress = &p
	b.mu.Unlock()
	b.signal()
}

func (b *bridge) AddProgress(p core.AddProgress) {
	b.mu.Lock()
	b.addProg = &p
	b.mu.Unlock()
	b.signal()
}

// ListProgress：带着第一页内容的那次马上发（不能被后面的进度覆盖掉），之后的条数合并到下一批。
func (b *bridge) ListProgress(p core.ListProgress) {
	if len(p.Entries) > 0 {
		b.out.send(event{Event: "listProgress", Data: p})
		return
	}
	b.mu.Lock()
	if b.listProg == nil {
		b.listProg = map[string]core.ListProgress{}
	}
	b.listProg[p.SessionID+"\x00"+p.DirID] = p
	b.mu.Unlock()
	b.signal()
}

// ScanProgress：Telegram 频道「扫描全部」的进度（合并到下一批）。
func (b *bridge) ScanProgress(p telegram.ScanProgress) {
	b.mu.Lock()
	if b.scanProg == nil {
		b.scanProg = map[string]telegram.ScanProgress{}
	}
	b.scanProg[p.SessionID+"\x00"+p.Kind] = p
	b.mu.Unlock()
	b.signal()
}

func (b *bridge) CaptchaAsked() {
	b.mu.Lock()
	b.captcha = true
	b.mu.Unlock()
	b.signal()
}

func (b *bridge) close() {
	select {
	case <-b.quit:
	default:
		close(b.quit)
	}
	<-b.done
}
