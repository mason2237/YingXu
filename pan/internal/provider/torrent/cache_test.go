package torrent

import (
	"context"
	"github.com/anacrolix/torrent/metainfo"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCacheRechecksReferencesAndFiles(t *testing.T) {
	ctx := context.Background()
	m := New(t.TempDir(), nil)
	put := func(ch string) string {
		mi := &metainfo.MetaInfo{InfoBytes: []byte("d4:name1:" + ch + "e")}
		if err := m.saveCached(mi); err != nil {
			t.Fatal(err)
		}
		return mi.HashInfoBytes().HexString()
	}
	a, b, c, d := put("a"), put("b"), put("c"), put("d")
	untouched := []string{"data", "user.torrent", strings.Repeat("e", 40) + ".torrent", "unfinished.part"}
	for _, name := range untouched {
		if err := os.WriteFile(filepath.Join(m.dir, name), []byte("test"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	stats, prev, err := m.ManageCache(ctx, map[string]bool{a: true}, nil)
	if err != nil || stats.Files != 3 || stats.Total <= stats.Available {
		t.Fatal(err, stats)
	}
	late := put("z")
	if err := os.WriteFile(filepath.Join(m.dir, c+".torrent"), []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	stats, _, err = m.ManageCache(ctx, map[string]bool{b: true}, prev)
	if err != nil || stats.Skipped != 2 || stats.Released == 0 {
		t.Fatal(err, stats)
	}
	if _, err = os.Stat(filepath.Join(m.dir, d+".torrent")); !os.IsNotExist(err) {
		t.Fatal("orphan still present")
	}
	for _, name := range append(untouched, a+".torrent", b+".torrent", c+".torrent", late+".torrent") {
		if _, err = os.Stat(filepath.Join(m.dir, name)); err != nil {
			t.Fatal(name, err)
		}
	}
}
