// YingXu modification 2026-12-13. Only exact, verified metadata blobs are disposable.
package torrent

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/anacrolix/torrent/metainfo"
)

type CacheSnapshot map[string]os.FileInfo
type CacheStats struct {
	Ticket    string `json:"ticket,omitempty"`
	Total     int64  `json:"total"`
	Available int64  `json:"available"`
	Files     int    `json:"files"`
	Released  int64  `json:"released"`
	Skipped   int    `json:"skipped"`
}

func (s *session) CacheKey() string { return s.ih.HexString() }

var metadataName = regexp.MustCompile("^[a-f0-9]{40}[.]torrent$")

func unchanged(a, b os.FileInfo) bool {
	return a != nil && b != nil && b.Mode().IsRegular() && a.Size() == b.Size() && a.ModTime() == b.ModTime() && os.SameFile(a, b)
}
func verifiedMetadata(root *os.Root, name string, info os.FileInfo) bool {
	if info.Size() <= 0 || info.Size() > 32<<20 {
		return false
	}
	f, err := root.Open(name)
	if err != nil {
		return false
	}
	defer f.Close()
	current, err := f.Stat()
	if err != nil || !unchanged(info, current) {
		return false
	}
	mi, err := metainfo.Load(io.LimitReader(f, info.Size()))
	return err == nil && mi.HashInfoBytes().HexString()+".torrent" == name
}

// A non-nil prior snapshot restricts cleanup to the exact files that were offered.
func (m *Manager) ManageCache(ctx context.Context, pinned map[string]bool, prior CacheSnapshot) (CacheStats, CacheSnapshot, error) {
	var stats CacheStats
	items := make(CacheSnapshot)
	dir, err := filepath.EvalSymlinks(m.dir)
	if errors.Is(err, os.ErrNotExist) {
		return stats, items, nil
	}
	if err != nil || !strings.EqualFold(filepath.Clean(m.dir), dir) {
		return stats, items, errors.New("无法核对种子缓存目录。")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return stats, items, err
	}
	defer root.Close()
	if prior != nil {
		for name, old := range prior {
			if ctx.Err() != nil {
				return stats, items, ctx.Err()
			}
			if !metadataName.MatchString(name) || pinned[strings.TrimSuffix(name, ".torrent")] || !verifiedMetadata(root, name, old) {
				stats.Skipped++
				continue
			}
			now, err := root.Lstat(name)
			if err != nil || !unchanged(old, now) || root.Remove(name) != nil {
				stats.Skipped++
				continue
			}
			stats.Released += old.Size()
		}
		return stats, items, nil
	}
	d, err := root.Open(".")
	if err != nil {
		return stats, items, err
	}
	defer d.Close()
	entries, err := d.ReadDir(-1)
	if err != nil {
		return stats, items, err
	}
	for _, entry := range entries {
		if ctx.Err() != nil {
			return stats, items, ctx.Err()
		}
		name := entry.Name()
		if !metadataName.MatchString(name) {
			continue
		}
		info, err := root.Lstat(name)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		stats.Total += info.Size()
		if pinned[strings.TrimSuffix(name, ".torrent")] || !verifiedMetadata(root, name, info) {
			continue
		}
		items[name] = info
		stats.Available += info.Size()
		stats.Files++
	}
	return stats, items, nil
}
