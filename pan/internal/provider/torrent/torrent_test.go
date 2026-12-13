package torrent

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/bencode"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/anacrolix/torrent/storage"
	"golang.org/x/time/rate"

	"pandl/internal/engine"
	"pandl/internal/share"
)

// 本地做种：parent\<名字>\ 下的文件做成种子（files 只有一个键 "" 时是单文件种子 parent\<名字>），
// 用另一个 BT 客户端做种（不连 DHT、Tracker）。
func seed(t *testing.T, parent, name string, files map[string][]byte, uploadBps int) (*metainfo.MetaInfo, *torrent.Client) {
	t.Helper()
	root := filepath.Join(parent, name)
	for rel, data := range files {
		p := filepath.Join(root, filepath.FromSlash(rel))
		if rel == "" {
			p = root
		}
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	info := metainfo.Info{PieceLength: 64 << 10}
	if err := info.BuildFromFilePath(root); err != nil {
		t.Fatal(err)
	}
	ib, err := bencode.Marshal(info)
	if err != nil {
		t.Fatal(err)
	}
	mi := &metainfo.MetaInfo{InfoBytes: ib}
	cfg := torrent.NewDefaultClientConfig()
	cfg.DataDir = parent
	cfg.Seed = true
	cfg.NoDHT = true
	cfg.DisableTrackers = true
	cfg.ListenPort = 0
	cfg.ListenHost = func(string) string { return "127.0.0.1" }
	cfg.DisableIPv6 = true
	if uploadBps > 0 {
		cfg.UploadRateLimiter = rate.NewLimiter(rate.Limit(uploadBps), 64<<10)
	}
	cfg.DefaultStorage = storage.NewFileOpts(storage.NewFileClientOpts{ClientBaseDir: parent, DisableMmap: true})
	cl, err := torrent.NewClient(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cl.Close() })
	tt, err := cl.AddTorrent(mi)
	if err != nil {
		t.Fatal(err)
	}
	<-tt.GotInfo()
	if err := tt.VerifyData(); err != nil {
		t.Fatal(err)
	}
	if tt.BytesCompleted() != info.TotalLength() {
		t.Fatalf("做种的数据不完整：%d/%d", tt.BytesCompleted(), info.TotalLength())
	}
	return mi, cl
}

func testManager(t *testing.T, seeder *torrent.Client) *Manager {
	m := New(t.TempDir(), nil)
	m.testConfig = func(cfg *torrent.ClientConfig) {
		cfg.NoDHT = true
		cfg.DisableTrackers = true
		cfg.ListenHost = func(string) string { return "127.0.0.1" }
		cfg.DisableIPv6 = true
	}
	m.testAdded = func(tt *torrent.Torrent) { tt.AddClientPeer(seeder) }
	t.Cleanup(m.Close)
	return m
}

func random(n int) []byte {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return b
}

func open(t *testing.T, m *Manager, mi *metainfo.MetaInfo) *session {
	t.Helper()
	if err := m.remember(mi); err != nil {
		t.Fatal(err)
	}
	p := NewProvider(m)
	f := filepath.Join(t.TempDir(), "x.torrent")
	var buf bytes.Buffer
	if err := mi.Write(&buf); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	s, err := p.Open(context.Background(), share.Link{Provider: ProviderID, URL: f, Extra: map[string]string{"kind": "file"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	return s.(*session)
}

// 多文件种子只勾选一部分：勾选的下全、内容对；没勾选的不留在下载文件夹里（连空文件夹一起）。
func TestFetchSelectedFiles(t *testing.T) {
	files := map[string][]byte{
		"a.bin":     random(700 << 10),
		"sub/b.bin": random(300 << 10),
		"c.txt":     random(5 << 10),
	}
	mi, seeder := seed(t, t.TempDir(), "测试种子", files, 0)
	m := testManager(t, seeder)
	s := open(t, m, mi)
	if s.Title() != "测试种子" {
		t.Fatalf("标题 %q", s.Title())
	}
	root, _ := s.List(context.Background(), "")
	var pick []share.Entry
	for _, e := range root {
		if !e.IsDir { // a.bin、c.txt；不选 sub\b.bin
			pick = append(pick, e)
		}
	}
	if len(pick) != 2 || len(root) != 3 || !root[0].IsDir {
		t.Fatalf("根目录 %+v", root)
	}
	name, size, raw, err := s.Bundle(pick)
	if err != nil || name != "测试种子" || size != int64(len(files["a.bin"])+len(files["c.txt"])) {
		t.Fatalf("Bundle：%q %d %v", name, size, err)
	}
	src, err := NewResolver(m).Resolve(context.Background(), raw, false)
	if err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "测试种子.pandl")
	var last int64
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	if err := src.Fetch(ctx, dest, func(p engine.FetchProgress) { last = p.Done }); err != nil {
		t.Fatal(err)
	}
	if last != size {
		t.Fatalf("最后汇报 %d / %d", last, size)
	}
	for _, rel := range []string{"a.bin", "c.txt"} {
		got, err := os.ReadFile(filepath.Join(dest, rel))
		if err != nil || !bytes.Equal(got, files[rel]) {
			t.Fatalf("%s 内容不对：%v", rel, err)
		}
	}
	left, _ := os.ReadDir(dest)
	if len(left) != 2 {
		var names []string
		for _, e := range left {
			names = append(names, e.Name())
		}
		t.Fatalf("下载文件夹里应该只有勾选的两个文件，实际：%v", names)
	}
}

// 单文件种子：写成 path 本身；中途暂停（取消）后再下，接着下完、内容对。
func TestFetchSingleFilePauseResume(t *testing.T) {
	data := random(3 << 20)
	mi, seeder := seed(t, t.TempDir(), "movie.mkv", map[string][]byte{"": data}, 1<<20)
	m := testManager(t, seeder)
	s := open(t, m, mi)
	root, _ := s.List(context.Background(), "")
	if len(root) != 1 || root[0].Name != "movie.mkv" || root[0].Size != int64(len(data)) {
		t.Fatalf("单文件种子的列表 %+v", root)
	}
	_, _, raw, err := s.Bundle(root)
	if err != nil {
		t.Fatal(err)
	}
	src, err := NewResolver(m).Resolve(context.Background(), raw, false)
	if err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "movie.mkv.pandl")
	ctx, cancel := context.WithCancel(context.Background())
	var paused int64
	err = src.Fetch(ctx, dest, func(p engine.FetchProgress) {
		if p.Done > int64(len(data))/2 && paused == 0 {
			paused = p.Done
			cancel() // 下了一半多时暂停
		}
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("暂停后应该返回 context.Canceled，实际 %v", err)
	}
	if paused <= 0 || paused >= int64(len(data)) {
		t.Fatalf("暂停时的进度 %d", paused)
	}
	ctx2, cancel2 := context.WithTimeout(context.Background(), time.Minute)
	defer cancel2()
	var received int64
	if err := src.Fetch(ctx2, dest, func(p engine.FetchProgress) { received = p.Received }); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(dest)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("续传后内容不对：%v", err)
	}
	if _, err := os.Stat(dest + ".part"); err == nil {
		t.Fatal("留下了 .part 文件")
	}
	// 继续时只从网上收剩下的（已经下好的部分核对一下就用，不重下）
	// 暂停时收了一部分、还没校验的块要重下（BT 只认整块校验过的数据），所以只能这样比：没有从头重下
	if received > int64(len(data))-paused/2 {
		t.Fatalf("继续时从网上收了 %d 字节，暂停前已有 %d / %d", received, paused, len(data))
	}
	t.Logf("暂停时 %d 字节，继续时从网上收了 %d 字节", paused, received)
}

func TestTaskSourceJSON(t *testing.T) {
	var src taskSource
	if err := json.Unmarshal([]byte(`{"ih":"0123456789abcdef0123456789abcdef01234567","files":[0,2]}`), &src); err != nil ||
		len(src.Files) != 2 {
		t.Fatal(err)
	}
}
