package engine

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

// blockReader 模拟 Telegram：只能按 4KB 对齐的位置一块一块地读（每块最多 64KB）。
type blockReader struct {
	data  []byte
	pos   int64
	skip  int
	end   int64
	buf   []byte
	calls *atomic.Int32
	fail  *atomic.Int32 // 大于 0 时下一次读失败一次（模拟凭证过期）
}

func (r *blockReader) Read(p []byte) (int, error) {
	for len(r.buf) == 0 {
		if r.pos >= int64(len(r.data)) || r.pos >= r.end {
			return 0, io.EOF
		}
		if r.fail != nil && r.fail.Add(-1) >= 0 {
			return 0, &RefreshError{Err: errors.New("过期了")}
		}
		r.calls.Add(1)
		n := min(int64(64<<10), int64(len(r.data))-r.pos)
		chunk := r.data[r.pos : r.pos+n]
		r.pos += n
		if r.skip > 0 {
			chunk = chunk[r.skip:]
			r.skip = 0
		}
		r.buf = chunk
	}
	n := copy(p, r.buf)
	r.buf = r.buf[n:]
	return n, nil
}

func (r *blockReader) Close() error { return nil }

func openSource(data []byte, calls, fail *atomic.Int32, refreshes *atomic.Int32) SourceFunc {
	return func(ctx context.Context, refresh bool) (*Source, error) {
		if refresh {
			refreshes.Add(1)
		}
		return &Source{Size: int64(len(data)), Open: func(ctx context.Context, off, end int64) (io.ReadCloser, error) {
			return &blockReader{data: data, pos: off - off%4096, skip: int(off % 4096), end: end, calls: calls, fail: fail}, nil
		}}, nil
	}
}

func TestOpenSourceMultiConnection(t *testing.T) {
	data := make([]byte, 5<<20+12345)
	_, _ = rand.Read(data)
	path := filepath.Join(t.TempDir(), "out.bin")
	var calls, fail, refreshes atomic.Int32
	fail.Store(1)
	d := New(Options{Path: path, Conns: 6, MinSplit: 256 << 10}, openSource(data, &calls, &fail, &refreshes), State{})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := d.Run(ctx); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(path)
	if !bytes.Equal(got, data) {
		t.Fatal("下载的内容和原文件不一样")
	}
	if refreshes.Load() != 1 {
		t.Fatalf("凭证过期后应该刷新一次，实际 %d 次", refreshes.Load())
	}
}

func TestOpenSourceResume(t *testing.T) {
	data := make([]byte, 3<<20+777)
	_, _ = rand.Read(data)
	path := filepath.Join(t.TempDir(), "out.bin")
	var calls, fail, refreshes atomic.Int32
	src := openSource(data, &calls, &fail, &refreshes)
	ctx, cancel := context.WithCancel(context.Background())
	d := New(Options{Path: path, Conns: 3, MinSplit: 256 << 10}, src, State{})
	go func() {
		for d.Downloaded() < 1<<20 {
			time.Sleep(time.Millisecond)
		}
		cancel()
	}()
	_ = d.Run(ctx)
	st := d.Checkpoint()
	d2 := New(Options{Path: path, Conns: 3, MinSplit: 256 << 10}, src, st)
	if err := d2.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(path)
	if !bytes.Equal(got, data) {
		t.Fatal("续传后的内容不对")
	}
}

func TestThrottleErrorIsThrottle(t *testing.T) {
	if classify(&ThrottleError{Wait: time.Second}) != kindThrottle {
		t.Fatal("ThrottleError 应该按限流处理")
	}
	if classify(&RefreshError{Err: errors.New("x")}) != kindRefresh {
		t.Fatal("RefreshError 应该刷新来源")
	}
	if throttleWait(&ThrottleError{Wait: 7 * time.Second}) != 7*time.Second {
		t.Fatal("等待时间不对")
	}
}
