// Package torrent 是 BT 下载：磁力链接、.torrent 种子（网址或本地文件）。
//
// 和网盘分享一样用：打开 = 拿到种子信息（磁力链接要先从 DHT / Tracker / 别的用户那里取元数据），
// 列目录 = 种子里的文件树。下载时一个种子是一个任务（只下勾选的文件，见 share.Bundler），
// 数据由 BT 库直接写进队列给的临时位置（单文件：xxx.pandl；多文件：文件夹 xxx.pandl\），不写两遍，
// 下完由队列改成正式名字。下完就停（不做种）。
//
// 用 anacrolix/torrent（MPL-2.0，纯 Go，编译时加 nowebtorrent 标签去掉 WebRTC）。
// Modified for YingXu on 2026-12-12. See YINGXU-CHANGES.md.
package torrent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	alog "github.com/anacrolix/log"
	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/anacrolix/torrent/storage"

	"pandl/internal/engine"
	"pandl/internal/fsutil"
	"pandl/internal/share"
)

// ProviderID 是 BT 种子的平台 ID。
const ProviderID = share.Torrent

// 取磁力链接元数据最多等多久（没人做种的磁力链接会一直等不到）。
const metadataTimeout = 3 * time.Minute

// 种子文件（.torrent）最大多少：正常的几十 KB 到几 MB。
const maxTorrentFile = 32 << 20

// Manager 持有 BT 客户端（第一次用到时才启动：监听端口、加入 DHT），电脑、手机共用。
type Manager struct {
	dir  string       // 种子信息缓存：<dir>\<infohash>.torrent
	http *http.Client // 下载 .torrent 网址用

	mu      sync.Mutex
	client  *torrent.Client
	closed  bool
	tuning  tuningState
	running map[metainfo.Hash]bool // 正在下载的种子（同一个种子同时只能有一个任务）

	// 测试用：改客户端设置（关掉 DHT、Tracker）、种子加进客户端后（加上本地做种的节点）
	testConfig func(*torrent.ClientConfig)
	testAdded  func(*torrent.Torrent)
}

// New 创建 BT 管理器。dataDir 是引擎的数据目录。
func New(dataDir string, httpClient *http.Client) *Manager {
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	return &Manager{dir: filepath.Join(dataDir, "torrent"), http: httpClient, running: map[metainfo.Hash]bool{}}
}

// Close 关掉 BT 客户端（退出时调用）。
func (m *Manager) Close() {
	m.mu.Lock()
	cl := m.client
	m.client = nil
	m.closed = true
	m.mu.Unlock()
	if cl != nil {
		done := make(chan struct{})
		go func() { cl.Close(); close(done) }()
		select {
		case <-done:
		case <-time.After(5 * time.Second): // 关闭时要向 Tracker 告别，网络不通时不等太久
		}
	}
}

func (m *Manager) getClient() (*torrent.Client, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, errors.New("程序正在退出")
	}
	if m.client != nil {
		return m.client, nil
	}
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		return nil, fmt.Errorf("无法创建 BT 数据目录：%w", err)
	}
	cfg := torrent.NewDefaultClientConfig()
	cfg.DataDir = filepath.Join(m.dir, "data") // 只是兜底：每个任务都会给自己的存储位置
	m.configureClient(cfg)
	// YingXu 2026-12-13: run packaged integration checks with a local seed.
	// The flag only restricts discovery and listeners, never adds a source.
	if os.Getenv("YINGXU_BT_LOCAL_FIXTURE") == "1" {
		cfg.NoDHT = true
		cfg.DisableTrackers = true
		cfg.DisableIPv6 = true
		cfg.ListenHost = func(string) string { return "127.0.0.1" }
	}
	cfg.Seed = false   // 下完不做种
	cfg.ListenPort = 0 // 随机端口：同一台电脑上开着别的 BT 软件也不冲突
	cfg.Logger = alog.Default.FilterLevel(alog.Error)
	cfg.Slogger = quietLogger()
	if m.testConfig != nil {
		m.testConfig(cfg)
	}
	cl, err := torrent.NewClient(cfg)
	if err != nil {
		return nil, fmt.Errorf("BT 组件启动失败：%w", err)
	}
	m.client = cl
	return cl, nil
}

// ---------------------------------------------------------------- 链接

func (m *Manager) cachePath(ih metainfo.Hash) string {
	return filepath.Join(m.dir, ih.HexString()+".torrent")
}

func (m *Manager) loadCached(ih metainfo.Hash) (*metainfo.MetaInfo, error) {
	mi, err := metainfo.LoadFromFile(m.cachePath(ih))
	if err == nil && mi.HashInfoBytes() != ih {
		return nil, errors.New("缓存的种子与任务不一致，请重新解析")
	}
	return mi, err
}

func (m *Manager) saveCached(mi *metainfo.MetaInfo) error {
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		return err
	}
	var b strings.Builder
	if err := mi.Write(&b); err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(m.cachePath(mi.HashInfoBytes()), []byte(b.String()))
}

// metainfo 取种子信息：缓存里有就直接用；磁力链接连 DHT / Tracker 去取；种子网址下载；本地种子文件直接读。
func (m *Manager) metainfo(ctx context.Context, link share.Link) (*metainfo.MetaInfo, error) {
	switch link.Extra["kind"] {
	case "magnet":
		return m.magnetInfo(ctx, link.URL)
	case "url":
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, link.URL, nil)
		if err != nil {
			return nil, err
		}
		resp, err := m.http.Do(req)
		if err != nil {
			return nil, fmt.Errorf("下载种子文件失败：%w", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("下载种子文件失败：HTTP %d", resp.StatusCode)
		}
		mi, err := metainfo.Load(io.LimitReader(resp.Body, maxTorrentFile))
		if err != nil {
			return nil, fmt.Errorf("这不是有效的种子文件：%w", err)
		}
		return mi, m.remember(mi)
	case "file":
		mi, err := metainfo.LoadFromFile(link.URL)
		if err != nil {
			return nil, fmt.Errorf("读取种子文件失败：%w", err)
		}
		return mi, m.remember(mi)
	}
	return nil, fmt.Errorf("不认识的种子链接：%s", link.URL)
}

// remember 把种子信息存进缓存（下载任务靠它，不用再去网上取）。
func (m *Manager) remember(mi *metainfo.MetaInfo) error {
	if _, err := mi.UnmarshalInfo(); err != nil {
		return fmt.Errorf("这不是有效的种子文件：%w", err)
	}
	if err := m.saveCached(mi); err != nil {
		return fmt.Errorf("保存种子信息失败：%w", err)
	}
	return nil
}

func (m *Manager) magnetInfo(ctx context.Context, uri string) (*metainfo.MetaInfo, error) {
	spec, err := torrent.TorrentSpecFromMagnetUri(uri)
	if err != nil {
		return nil, fmt.Errorf("磁力链接格式不对：%w", err)
	}
	if spec.InfoHash.IsZero() {
		return nil, errors.New("暂不支持只有 v2 哈希的磁力链接")
	}
	if mi, err := m.loadCached(spec.InfoHash); err == nil {
		// The authorized magnet may be the only source of a direct seed after a restart.
		// Peer endpoints are never added to the on-disk metainfo.
		m.magnetHints(spec.InfoHash, spec.PeerAddrs, os.Getenv("YINGXU_BT_LOCAL_FIXTURE") == "1")
		// A later magnet can supply useful trackers even if an earlier magnet
		// contained only a hash. Never carry over a session's public additions.
		if len(spec.Trackers) > 0 && len(spec.Trackers[0]) > 0 && mi.HashInfoBytes() == spec.InfoHash {
			mi.Announce = ""
			mi.AnnounceList = metainfo.AnnounceList(spec.Trackers).Clone()
			return mi, m.remember(mi)
		}
		return mi, nil
	}
	cl, err := m.getClient()
	if err != nil {
		return nil, err
	}
	spec.Webseeds = nil
	spec.Sources = nil
	spec.DisallowDataUpload = true
	spec.DeferStorageOpen = true // 只要种子信息：不建文件、不下数据
	spec.DisallowDataDownload = true
	t, isNew, err := cl.AddTorrentSpec(spec)
	if err != nil {
		return nil, fmt.Errorf("添加磁力链接失败：%w", err)
	}
	if isNew {
		m.track(t, spec.Trackers, true)
		defer func() { m.release(t, spec.InfoHash, false); t.Drop() }()
	}
	ctx, cancel := context.WithTimeout(ctx, metadataTimeout)
	defer cancel()
	select {
	case <-t.GotInfo():
	case <-ctx.Done():
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, engine.Permanent(errors.New("等了 3 分钟还没拿到种子信息：可能没有人在分享这个资源，或者网络连不上 DHT / Tracker"))
		}
		return nil, ctx.Err()
	}
	mi := t.Metainfo()
	// Never persist session-only additions or mix trackers across openings.
	mi.Announce = ""
	mi.AnnounceList = metainfo.AnnounceList(spec.Trackers).Clone()
	info, err := mi.UnmarshalInfo()
	if err != nil {
		return nil, err
	}
	if info.Private != nil && *info.Private {
		return nil, engine.Permanent(errors.New("暂不支持私有种子"))
	}
	m.rememberPeers(spec.InfoHash, t)
	return &mi, m.remember(&mi)
}

// ---------------------------------------------------------------- 打开（列文件）

// Provider 实现 share.Provider。
type Provider struct{ m *Manager }

// NewProvider 创建 BT 种子的「网盘」。
func NewProvider(m *Manager) *Provider { return &Provider{m: m} }

// ID 返回平台 ID。
func (p *Provider) ID() string { return ProviderID }

// Open 拿到种子信息，列出里面的文件。
func (p *Provider) Open(ctx context.Context, link share.Link, _ string) (share.Session, error) {
	mi, err := p.m.metainfo(ctx, link)
	if err != nil {
		return nil, err
	}
	info, err := mi.UnmarshalInfo()
	if err != nil {
		return nil, fmt.Errorf("种子信息损坏：%w", err)
	}
	if info.Private != nil && *info.Private {
		return nil, errors.New("暂不支持私有种子")
	}
	seen := map[string]bool{}
	for _, f := range info.UpvertedFiles() {
		var parts []string
		for _, part := range f.BestPath() {
			if part == "." || part == ".." || strings.ContainsAny(part, "/\\") {
				return nil, errors.New("种子路径异常")
			}
			parts = append(parts, strings.ToLower(fsutil.SanitizeName(part)))
		}
		name := strings.Join(parts, "/")
		if seen[name] {
			return nil, errors.New("种子中存在重名文件")
		}
		seen[name] = true
	}
	s := &session{ih: mi.HashInfoBytes(), info: &info, files: info.UpvertedFiles()}
	s.build()
	return s, nil
}

type session struct {
	ih    metainfo.Hash
	info  *metainfo.Info
	files []metainfo.FileInfo
	tree  map[string][]share.Entry // 目录 ID → 里面的文件和文件夹
}

func fileID(i int) string { return "f:" + strconv.Itoa(i) }

func (s *session) single() bool { return len(s.info.Files) == 0 }

func (s *session) build() {
	s.tree = map[string][]share.Entry{"": {}}
	if s.single() {
		s.tree[""] = append(s.tree[""], share.Entry{ID: fileID(0), Name: s.info.BestName(), Size: s.info.TotalLength(),
			Path: s.info.BestName()})
		return
	}
	dirs := map[string]bool{}
	for i, f := range s.files {
		parts := f.BestPath()
		if len(parts) == 0 {
			continue
		}
		parent := ""
		for _, d := range parts[:len(parts)-1] {
			id := "d:" + strings.TrimPrefix(parent+"/"+d, "/")
			if !dirs[id] {
				dirs[id] = true
				s.tree[dirKey(parent)] = append(s.tree[dirKey(parent)], share.Entry{ID: id, Name: d, IsDir: true, Size: -1,
					Path: strings.TrimPrefix(parent+"/"+d, "/")})
			}
			parent = strings.TrimPrefix(parent+"/"+d, "/")
		}
		s.tree[dirKey(parent)] = append(s.tree[dirKey(parent)], share.Entry{ID: fileID(i), Name: parts[len(parts)-1],
			Size: f.Length, Path: strings.Join(parts, "/")})
	}
	for _, list := range s.tree {
		sort.SliceStable(list, func(a, b int) bool {
			if list[a].IsDir != list[b].IsDir {
				return list[a].IsDir
			}
			return strings.ToLower(list[a].Name) < strings.ToLower(list[b].Name)
		})
	}
}

func dirKey(path string) string {
	if path == "" {
		return ""
	}
	return "d:" + path
}

func (s *session) Title() string { return s.info.BestName() }

func (s *session) List(_ context.Context, dirID string) ([]share.Entry, error) {
	list, ok := s.tree[dirID]
	if !ok {
		return nil, errors.New("种子里没有这个文件夹")
	}
	return append([]share.Entry(nil), list...), nil
}

func (s *session) DownloadNote() string { return "" }

// taskSource 是保存在下载任务里的信息：哪个种子、勾选了哪些文件。
type taskSource struct {
	IH    string `json:"ih"`
	Files []int  `json:"files"`
}

func (s *session) TaskSource(e share.Entry) (json.RawMessage, error) {
	i, err := s.index(e)
	if err != nil {
		return nil, err
	}
	return json.Marshal(taskSource{IH: s.ih.HexString(), Files: []int{i}})
}

func (s *session) index(e share.Entry) (int, error) {
	i, err := strconv.Atoi(strings.TrimPrefix(e.ID, "f:"))
	if err != nil || !strings.HasPrefix(e.ID, "f:") || i < 0 || i >= len(s.files) {
		return 0, fmt.Errorf("种子里没有这个文件：%s", e.Name)
	}
	return i, nil
}

// Bundle 实现 share.Bundler：勾选的文件合成一个任务（名字是种子名，单文件种子就是那个文件名）。
func (s *session) Bundle(files []share.Entry) (string, int64, json.RawMessage, error) {
	src := taskSource{IH: s.ih.HexString()}
	var size int64
	seen := map[int]bool{}
	for _, e := range files {
		i, err := s.index(e)
		if err != nil {
			return "", 0, nil, err
		}
		if !seen[i] {
			seen[i] = true
			src.Files = append(src.Files, i)
			size += s.files[i].Length
		}
	}
	if len(src.Files) == 0 {
		return "", 0, nil, errors.New("没有选中文件")
	}
	sort.Ints(src.Files)
	raw, err := json.Marshal(src)
	return s.info.BestName(), size, raw, err
}

// ---------------------------------------------------------------- 下载

// Resolver 实现 queue.Resolver。
type Resolver struct{ m *Manager }

// NewResolver 创建 BT 任务的解析器。
func NewResolver(m *Manager) *Resolver { return &Resolver{m: m} }

// Resolve 给队列一个「平台自己写文件」的下载源（engine.Source.Fetch）。
func (r *Resolver) Resolve(_ context.Context, raw json.RawMessage, _ bool) (*engine.Source, error) {
	var src taskSource
	if err := json.Unmarshal(raw, &src); err != nil {
		return nil, engine.Permanent(fmt.Errorf("任务信息损坏：%w", err))
	}
	var ih metainfo.Hash
	if err := ih.FromHexString(src.IH); err != nil {
		return nil, engine.Permanent(fmt.Errorf("任务信息损坏：%w", err))
	}
	mi, err := r.m.loadCached(ih)
	if err != nil {
		return nil, engine.Permanent(errors.New("找不到这个种子的信息了，请重新打开磁力链接 / 种子再下载"))
	}
	info, err := mi.UnmarshalInfo()
	if err != nil {
		return nil, engine.Permanent(fmt.Errorf("种子信息损坏：%w", err))
	}
	if info.Private != nil && *info.Private {
		return nil, engine.Permanent(errors.New("暂不支持私有种子"))
	}
	files := info.UpvertedFiles()
	var size int64
	for _, i := range src.Files {
		if i < 0 || i >= len(files) {
			return nil, engine.Permanent(errors.New("任务里的文件编号不对"))
		}
		size += files[i].Length
	}
	return &engine.Source{
		Size:     size,
		FileName: info.BestName(),
		Fetch: func(ctx context.Context, path string, report func(engine.FetchProgress)) error {
			return r.m.fetch(ctx, mi, &info, src.Files, size, path, report)
		},
		// BT 的每一块数据收到时都按种子里的哈希校验过了
		Verify:     func(context.Context, string) error { return nil },
		VerifyName: "BT 分块哈希",
	}, nil
}

// layout 算出种子里每个文件写到哪里：单文件种子就是 path 本身；多文件种子在文件夹 path 里按种子的目录结构放
// （每一级名字都清理掉 Windows 不允许的字符）。
func layout(info *metainfo.Info, path string) (baseDir string, rel func(i int) string) {
	if len(info.Files) == 0 {
		return filepath.Dir(path), func(int) string { return filepath.Base(path) }
	}
	files := info.UpvertedFiles()
	return path, func(i int) string {
		parts := files[i].BestPath()
		clean := make([]string, 0, len(parts))
		for _, p := range parts {
			clean = append(clean, fsutil.SanitizeName(p))
		}
		return filepath.Join(clean...)
	}
}

func (m *Manager) fetch(ctx context.Context, mi *metainfo.MetaInfo, info *metainfo.Info, sel []int, size int64,
	path string, report func(engine.FetchProgress)) error {
	ih := mi.HashInfoBytes()
	m.mu.Lock()
	if m.running[ih] {
		m.mu.Unlock()
		return engine.Permanent(errors.New("这个种子已经有一个任务在下载了"))
	}
	m.running[ih] = true
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.running, ih)
		m.mu.Unlock()
	}()

	cl, err := m.getClient()
	if err != nil {
		return err
	}
	baseDir, rel := layout(info, path)
	if err := os.MkdirAll(baseDir, 0o755); err != nil {
		return engine.Permanent(fmt.Errorf("无法创建下载目录：%w", err))
	}
	index := map[string]int{} // 种子里的文件路径 → 编号（FilePathMaker 只给文件信息，按路径找回编号）
	for i, f := range info.UpvertedFiles() {
		index[strings.Join(f.BestPath(), "/")] = i
	}
	st := storage.NewFileOpts(storage.NewFileClientOpts{
		ClientBaseDir:   baseDir,
		TorrentDirMaker: func(base string, _ *metainfo.Info, _ metainfo.Hash) string { return base },
		FilePathMaker: func(o storage.FilePathMakerOpts) string {
			return rel(index[strings.Join(o.File.BestPath(), "/")])
		},
		DisableMmap:   true, // 下完要改名 / 删除：不用内存映射，关掉种子后文件马上能动
		KeepFileModes: true, // 下好的文件不要设成只读
		Logger:        quietLogger(),
	})
	defer st.Close()

	// 打开分享时取元数据加进去的同一个种子（或者上次没关干净的）：先去掉，换上这个任务的存储位置
	if old, ok := cl.Torrent(ih); ok {
		old.Drop()
		waitClosed(old)
	}
	spec, err := torrent.TorrentSpecFromMetaInfoErr(mi)
	if err != nil {
		return engine.Permanent(fmt.Errorf("种子信息损坏：%w", err))
	}
	spec.Webseeds = nil
	spec.DisallowDataUpload = true
	spec.Storage = st
	t, _, err := cl.AddTorrentSpec(spec)
	if err != nil {
		return fmt.Errorf("添加种子失败：%w", err)
	}
	m.track(t, spec.Trackers, false)
	released := false
	defer func() {
		if !released {
			m.release(t, ih, true)
			t.Drop()
			waitClosed(t)
		}
	}()
	if peers := m.recentPeers(ih); len(peers) > 0 {
		t.AddPeers(peers)
	}
	if m.testAdded != nil {
		m.testAdded(t)
	}
	select {
	case <-t.GotInfo():
	case <-ctx.Done():
		return ctx.Err()
	}
	files := t.Files()
	for _, i := range sel {
		files[i].Download()
	}

	tk := time.NewTicker(500 * time.Millisecond)
	defer tk.Stop()
	phase := ""
	var lastRecv int64
	discoveryCtx, stopDiscovery := context.WithCancel(ctx)
	defer stopDiscovery()
	discovery := discoveryWindow{start: time.Now()}
	lastData := time.Now()
	for {
		var done int64
		for _, i := range sel {
			done += files[i].BytesCompleted()
		}
		stats := t.Stats()
		recv := stats.BytesReadUsefulData.Int64() // 包括网页源（ws=）收到的数据
		if recv > lastRecv {
			lastRecv, lastData = recv, time.Now()
		}
		if done < size && discovery.shouldSearch(time.Now(), recv, stats) && len(cl.DhtServers()) > 0 {
			discovery.searches++
			go seekPeers(discoveryCtx, cl, t)
		}
		report(engine.FetchProgress{Done: done, Size: size, Peers: stats.ActivePeers, Received: recv,
			Seeders: stats.ConnectedSeeders, Known: stats.TotalPeers, Searches: discovery.searches,
			Uploaded: stats.BytesWrittenData.Int64()})
		// 「找用户」只在一阵子没收到数据时才显示：ActivePeers 不算网页源，
		// 只靠网页源下载的种子（例如 Sintel）用户数一直是 0，但数据在正常流进来
		idle := recv == 0 || time.Since(lastData) > 5*time.Second
		p := ""
		switch {
		case done >= size:
		case stats.PiecesQueuedForHash+stats.PiecesHashing > 0 && recv == 0:
			p = "正在核对已经下载的部分"
		case !idle:
		case stats.ActivePeers > 0:
			p = "已连上其他用户，等对方发送数据"
		case recv == 0:
			p = "正在寻找分享这个资源的用户"
		default:
			p = "暂时没有可连接的用户，继续寻找中"
		}
		if p != phase {
			phase = p
			engine.ReportPhase(ctx, p)
		}
		if done >= size {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tk.C:
		}
	}

	// 下完：关掉种子（释放文件），删掉没勾选的文件被边界分块顺带写出来的部分
	stopDiscovery()
	// The user may now request a matching subtitle from this same torrent.
	// Retain only the existing short-lived, in-memory endpoint hints.
	m.release(t, ih, true)
	released = true
	t.Drop()
	waitClosed(t)
	wanted := map[int]bool{}
	for _, i := range sel {
		wanted[i] = true
	}
	for i := range info.UpvertedFiles() {
		p := filepath.Join(baseDir, rel(i))
		if wanted[i] {
			// 一般 BT 库已经把 xxx.part 改成了正式名字；万一没改，这里补上
			if _, err := os.Stat(p); err != nil {
				if err := os.Rename(p+".part", p); err != nil {
					return fmt.Errorf("整理下载好的文件失败：%w", err)
				}
			}
			continue
		}
		_ = os.Remove(p + ".part")
		_ = os.Remove(p)
	}
	if len(info.Files) > 0 {
		removeEmptyDirs(path)
	}
	return nil
}

// quietLogger：BT 库的日志只留错误（写进引擎日志），警告很多而且大多无害（例如两块同时下完、重复整理文件）。
func quietLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(log.Writer(), &slog.HandlerOptions{Level: slog.LevelError}))
}

func waitClosed(t *torrent.Torrent) {
	select {
	case <-t.Closed():
	case <-time.After(10 * time.Second):
	}
}

// removeEmptyDirs 删掉 root 下面的空文件夹（没勾选的文件所在的目录），root 本身留着。
func removeEmptyDirs(root string) {
	var dirs []string
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err == nil && d.IsDir() && p != root {
			dirs = append(dirs, p)
		}
		return nil
	})
	for i := len(dirs) - 1; i >= 0; i-- { // 深的先删
		_ = os.Remove(dirs[i]) // 不是空的会失败，正好
	}
}
