package queue

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"pandl/internal/engine"
)

// folderResolver 模拟 BT 种子：平台自己把一个文件夹写到队列给的临时位置（engine.Source.Fetch）。
type folderResolver struct {
	files map[string][]byte
	block chan struct{} // 不为 nil 时写完一个文件后等它（测试暂停 / 删除）
}

func (r *folderResolver) Resolve(context.Context, json.RawMessage, bool) (*engine.Source, error) {
	var size int64
	for _, b := range r.files {
		size += int64(len(b))
	}
	return &engine.Source{Size: size, FileName: "种子名", Fetch: func(ctx context.Context, path string, report func(engine.FetchProgress)) error {
		var done int64
		for rel, b := range r.files {
			p := filepath.Join(path, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				return err
			}
			if err := os.WriteFile(p, b, 0o644); err != nil {
				return err
			}
			done += int64(len(b))
			report(engine.FetchProgress{Done: done, Size: size, Received: done, Peers: 3})
			if r.block != nil {
				select {
				case <-r.block:
				case <-ctx.Done():
					return ctx.Err()
				}
			}
		}
		return nil
	}}, nil
}

func TestFetchFolderIsRenamedWhenDone(t *testing.T) {
	dl := t.TempDir()
	m := newManager(t, t.TempDir(), dl, newRecorder(), nil)
	defer m.Close()
	m.Register("folder", &folderResolver{files: map[string][]byte{"a.bin": randBytes(1000), "sub/b.bin": randBytes(500)}})
	v, err := m.Add(AddRequest{Provider: "folder", Source: json.RawMessage(`{}`), Name: "种子名", NameFixed: true, Size: 1500})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "下载完成", func() bool { return status(m, v.ID) == StatusCompleted })
	g, _ := m.Get(v.ID)
	if g.FilePath != filepath.Join(dl, "种子名") || g.Downloaded != 1500 {
		t.Fatalf("完成后 %+v", g)
	}
	for _, rel := range []string{"a.bin", filepath.Join("sub", "b.bin")} {
		if _, err := os.Stat(filepath.Join(g.FilePath, rel)); err != nil {
			t.Fatalf("改名后的文件夹里缺 %s：%v", rel, err)
		}
	}
	if _, err := os.Stat(g.FilePath + partialExt); !os.IsNotExist(err) {
		t.Fatal("临时文件夹应该已经改名")
	}
	// 删除任务并删除文件：整个文件夹删掉
	if err := m.Remove(v.ID, true); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "文件夹被删除", func() bool { _, err := os.Stat(g.FilePath); return os.IsNotExist(err) })
}

func TestFetchFolderRemovedWhileRunning(t *testing.T) {
	dl := t.TempDir()
	rec := newRecorder()
	m := newManager(t, t.TempDir(), dl, rec, nil)
	defer m.Close()
	m.Register("folder", &folderResolver{files: map[string][]byte{"a.bin": randBytes(1000), "b.bin": randBytes(10)},
		block: make(chan struct{})})
	v, err := m.Add(AddRequest{Provider: "folder", Source: json.RawMessage(`{}`), Name: "种子名", NameFixed: true, Size: 1010})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "开始有进度", func() bool { g, _ := m.Get(v.ID); return g.Downloaded > 0 })
	partial := filepath.Join(dl, "种子名") + partialExt
	if st, err := os.Stat(partial); err != nil || !st.IsDir() {
		t.Fatalf("下载中应该有临时文件夹：%v", err)
	}
	if err := m.Remove(v.ID, false); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "任务被删除", func() bool { rec.mu.Lock(); defer rec.mu.Unlock(); return rec.gone[v.ID] })
	if _, err := os.Stat(partial); !os.IsNotExist(err) {
		t.Fatal("临时文件夹应该连里面的文件一起删掉")
	}
}
