package core

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"pandl/internal/share"
)

// 文件夹最多展开多少层。
const maxWalkDepth = 64

// walkNode 是读取过程中的一个文件或文件夹；读完后按原顺序展开成文件列表。
type walkNode struct {
	entry    share.Entry
	children []*walkNode
}

// collectFiles 把选中的文件和文件夹展开成文件列表（保持分享里的顺序）。
// 同时读取几个子文件夹，并定时把进度报告给界面。
func (c *Core) collectFiles(ctx context.Context, sid string, sess share.Session, entries []share.Entry) ([]share.Entry, error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)

	var (
		wg         sync.WaitGroup
		sem        = make(chan struct{}, walkConcurrency)
		folders    atomic.Int64
		files      atomic.Int64
		lastReport atomic.Int64
	)
	sink, _ := c.events.(AddProgressSink)
	report := func(force bool) {
		if sink == nil {
			return
		}
		now := time.Now().UnixMilli()
		last := lastReport.Load()
		if !force && now-last < 300 {
			return
		}
		if lastReport.CompareAndSwap(last, now) || force {
			sink.AddProgress(AddProgress{SessionID: sid, Folders: int(folders.Load()), Files: int(files.Load())})
		}
	}
	countFile := func() bool {
		if files.Add(1) > maxFilesPerAdd {
			cancel(fmt.Errorf("选中的文件太多（超过 %d 个），请分批添加", maxFilesPerAdd))
			return false
		}
		return true
	}

	var visit func(n *walkNode, depth int)
	visit = func(n *walkNode, depth int) {
		defer wg.Done()
		if depth > maxWalkDepth {
			cancel(errors.New("文件夹层级太深"))
			return
		}
		select {
		case sem <- struct{}{}:
		case <-ctx.Done():
			return
		}
		children, err := listWithRetry(ctx, sess, n.entry.ID)
		<-sem
		if err != nil {
			if ctx.Err() == nil {
				cancel(fmt.Errorf("读取文件夹「%s」失败：%w", n.entry.Name, err))
			}
			return
		}
		folders.Add(1)
		n.children = make([]*walkNode, len(children))
		for i, ch := range children {
			cn := &walkNode{entry: ch}
			n.children[i] = cn
			if ch.IsDir {
				wg.Add(1)
				go visit(cn, depth+1)
			} else if !countFile() {
				return
			}
		}
		report(false)
	}

	roots := make([]*walkNode, len(entries))
	for i, e := range entries {
		roots[i] = &walkNode{entry: e}
		if e.IsDir {
			wg.Add(1)
			go visit(roots[i], 0)
		} else if !countFile() {
			break
		}
	}
	wg.Wait()
	if err := context.Cause(ctx); err != nil {
		if errors.Is(err, context.Canceled) {
			return nil, errors.New("已取消")
		}
		return nil, err
	}
	report(true)

	out := make([]share.Entry, 0, files.Load())
	var flatten func(nodes []*walkNode)
	flatten = func(nodes []*walkNode) {
		for _, n := range nodes {
			if n.entry.IsDir {
				flatten(n.children)
			} else {
				out = append(out, n.entry)
			}
		}
	}
	flatten(roots)
	return out, nil
}

// listWithRetry 读取一个文件夹；网络抖动或被限流时等一会儿再试（最多 3 次）。
func listWithRetry(ctx context.Context, sess share.Session, dirID string) ([]share.Entry, error) {
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-time.After(time.Duration(attempt*attempt) * 2 * time.Second): // 2 秒、8 秒
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		var children []share.Entry
		children, err = sess.List(ctx, dirID)
		if err == nil {
			return children, nil
		}
		var pe *share.PasswordError
		if ctx.Err() != nil || errors.As(err, &pe) || errors.Is(err, share.ErrNotFound) {
			return nil, err // 不是临时问题，重试也没用
		}
	}
	return nil, err
}

// maxTreeEntries 是 listTree 最多读出的条目数（文件 + 文件夹），超过就停下，界面提示只搜了一部分。
const maxTreeEntries = maxFilesPerAdd

// TreeResult 是 listTree 的结果：文件夹 ID → 里面的条目（每一层都有）。
type TreeResult struct {
	Dirs      map[string][]share.Entry `json:"dirs"`
	Failed    int                      `json:"failed,omitempty"`    // 重试后还是没读出来的文件夹数
	Truncated bool                     `json:"truncated,omitempty"` // 条目太多，没读完
}

// listTree 把几个文件夹连同下面每一层子文件夹一次读完（网盘文件搜索用：没点开过的文件夹也要能搜到）。
// 和 collectFiles 一样同时读几个、失败重试、定时报告进度（AddProgress）；
// 和它不同的是某个文件夹读不出来不会中止整个读取，只记进 Failed。
func (c *Core) listTree(ctx context.Context, sid string, sess share.Session, dirIDs []string) (TreeResult, error) {
	var (
		mu         sync.Mutex
		res        = TreeResult{Dirs: map[string][]share.Entry{}}
		wg         sync.WaitGroup
		sem        = make(chan struct{}, walkConcurrency)
		entries    atomic.Int64
		lastReport atomic.Int64
	)
	parent := ctx
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	sink, _ := c.events.(AddProgressSink)
	report := func(force bool) {
		if sink == nil {
			return
		}
		now := time.Now().UnixMilli()
		last := lastReport.Load()
		if !force && now-last < 300 {
			return
		}
		if lastReport.CompareAndSwap(last, now) || force {
			mu.Lock()
			folders := len(res.Dirs)
			mu.Unlock()
			sink.AddProgress(AddProgress{SessionID: sid, Folders: folders, Files: int(entries.Load())})
		}
	}

	var visit func(id string, depth int)
	visit = func(id string, depth int) {
		defer wg.Done()
		if depth > maxWalkDepth {
			return
		}
		select {
		case sem <- struct{}{}:
		case <-ctx.Done():
			return
		}
		children, err := listWithRetry(ctx, sess, id)
		<-sem
		if ctx.Err() != nil {
			return
		}
		mu.Lock()
		if err != nil {
			res.Failed++
			mu.Unlock()
			return
		}
		if children == nil {
			children = []share.Entry{}
		}
		res.Dirs[id] = children
		mu.Unlock()
		if entries.Add(int64(len(children))) > maxTreeEntries {
			mu.Lock()
			res.Truncated = true
			mu.Unlock()
			cancel()
			return
		}
		for _, ch := range children {
			if ch.IsDir {
				wg.Add(1)
				go visit(ch.ID, depth+1)
			}
		}
		report(false)
	}
	for _, id := range dirIDs {
		wg.Add(1)
		go visit(id, 0)
	}
	wg.Wait()
	if parent.Err() != nil { // 界面取消了（关掉了这个分享）
		return TreeResult{}, errors.New("已取消")
	}
	report(true)
	return res, nil
}
