// YingXu 2026-12-12. Real loopback peers, no public traffic.
package torrent

import (
	"bytes"
	"context"
	"fmt"
	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"os"
	"pandl/internal/engine"
	"pandl/internal/share"
	"path/filepath"
	"testing"
	"time"
)

func TestWarmMagnetHandoff(t *testing.T) {
	data := random(1024 << 10)
	mi, seeder := seed(t, t.TempDir(), "Sample.mkv", map[string][]byte{"": data}, 512<<10)
	m := testManager(t, seeder)
	m.testAdded = nil // fetch has no DHT or tracker, only the cached connection hints
	ih := mi.HashInfoBytes()
	uri := fmt.Sprintf("magnet:?xt=urn:btih:%s&x.pe=127.0.0.1:%d", ih.HexString(), seeder.LocalPort())
	ctx, cancel := context.WithTimeout(context.Background(), 16*time.Second)
	defer cancel()
	if err := m.SetTuning(TrackerCatalog()[:2], 0); err != nil {
		t.Fatal(err)
	}
	session, err := NewProvider(m).Open(ctx, share.Link{Provider: ProviderID, URL: uri, Extra: map[string]string{"kind": "magnet"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	if peers := m.recentPeers(ih); len(peers) == 0 || peers[0].Trusted {
		t.Fatalf("bad handoff hints %+v", peers)
	}
	cached, err := m.loadCached(ih)
	if err != nil || len(cached.UpvertedAnnounceList()) > 0 {
		t.Fatalf("public trackers leaked %+v %v", cached, err)
	}
	entries, err := session.List(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	_, _, raw, err := session.(share.Bundler).Bundle(entries)
	if err != nil {
		t.Fatal(err)
	}
	src, err := NewResolver(m).Resolve(ctx, raw, false)
	if err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "sample.mkv")
	peers, seeds := 0, 0
	var uploaded int64
	start := time.Now()
	err = src.Fetch(ctx, dest, func(p engine.FetchProgress) {
		peers = max(peers, p.Peers)
		seeds = max(seeds, p.Seeders)
		uploaded = max(uploaded, p.Uploaded)
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(dest)
	if err != nil || !bytes.Equal(data, got) || seeds == 0 || peers == 0 || uploaded != 0 {
		t.Fatalf("peers=%d seeds=%d uploaded=%d err=%v size=%d", peers, seeds, uploaded, err, len(got))
	}
	t.Logf("reconnected: %d bytes, %d peers, %d seeds, %d uploaded, duration %v", len(got), peers, seeds, uploaded, time.Since(start))
	if len(m.tuning.live) != 0 {
		t.Fatal("task did not release")
	}
}
func TestCachedMagnetReopensExplicitSeed(t *testing.T) {
	t.Setenv("YINGXU_BT_LOCAL_FIXTURE", "1")
	mi, seeder := seed(t, t.TempDir(), "Subtitles.srt", map[string][]byte{"": random(8192)}, 512<<10)
	m := testManager(t, seeder)
	ih := mi.HashInfoBytes()
	if err := m.remember(mi); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(m.cachePath(ih))
	if err != nil {
		t.Fatal(err)
	}
	uri := fmt.Sprintf("magnet:?xt=urn:btih:%s&x.pe=127.0.0.1:%d", ih.HexString(), seeder.LocalPort())
	if _, err = m.magnetInfo(context.Background(), uri); err != nil {
		t.Fatal(err)
	}
	if peers := m.recentPeers(ih); len(peers) != 1 || peers[0].Trusted ||
		peers[0].Addr.String() != fmt.Sprintf("127.0.0.1:%d", seeder.LocalPort()) {
		t.Fatalf("unexpected hints %+v", peers)
	}
	after, err := os.ReadFile(m.cachePath(ih))
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("modified cached metadata")
	}
	var other metainfo.Hash
	m.magnetHints(other, []string{"127.0.0.1:30", "192.168.1.8:4", "host:50", "203.0.113.8:0"}, false)
	if len(m.recentPeers(other)) != 0 {
		t.Fatal("unexpected local endpoint")
	}
	if err = os.WriteFile(m.cachePath(other), before, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = m.loadCached(other); err == nil {
		t.Fatal("accepted mismatched identity")
	}
}

func TestTuningSession(t *testing.T) {
	m := New(t.TempDir(), nil)
	if m.tuning.shareKiB != 0 || len(m.tuning.extra) > 0 {
		t.Fatal("expected privacy defaults")
	}
	if m.SetTuning([]string{"https://example.org/announce"}, 32) == nil || m.SetTuning(nil, 32000) == nil {
		t.Fatal("unchecked options")
	}
	base := metainfo.AnnounceList{{"udp://unit.invalid:1234/announce", TrackerCatalog()[0]}}
	if got := withExtra(base, TrackerCatalog()[:3]); len(got) != 3 || len(base) != 1 {
		t.Fatal("deduplication")
	}
	ih := metainfo.Hash{}
	m.tuning.hints = map[metainfo.Hash]peerHint{ih: {expiry: time.Now().Add(-time.Minute), peers: []torrent.PeerInfo{{}}}}
	if len(m.recentPeers(ih)) != 0 || len(m.tuning.hints) != 0 {
		t.Fatal("hint expiry")
	}
	if err := m.SetTuning(TrackerCatalog()[:4], 64); err != nil {
		t.Fatal(err)
	}
	cfg := torrent.NewDefaultClientConfig()
	m.configureClient(cfg)
	if cfg.Seed || cfg.UploadRateLimiter.Limit() != 64<<10 {
		t.Fatal("limiter")
	}
	if err := m.SetTuning(nil, 0); err != nil || len(m.tuning.extra) > 0 {
		t.Fatal("failed to disable")
	}
}
func TestLowThroughputDiscovery(t *testing.T) {
	start := time.Now()
	window := discoveryWindow{start: start}
	var stats torrent.TorrentStats
	probe := func(after time.Duration, n int64) bool {
		return window.shouldSearch(start.Add(after*time.Second), n, stats)
	}
	if probe(25, 0) || !probe(30, 1<<20) || probe(60, 2<<20) || probe(209, 2<<20) {
		t.Fatal("retry interval")
	}
	stats.ActivePeers = 15
	if probe(240, 2<<20) {
		t.Fatal("dense swarm")
	}
	stats.ActivePeers = 2
	if probe(270, 10<<20) || !probe(300, 11<<20) {
		t.Fatal("speed threshold")
	}
}
