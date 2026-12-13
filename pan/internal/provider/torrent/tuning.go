// YingXu 2026-12-12. Runtime-only discovery and reciprocal transfer policy.
package torrent

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"slices"
	"time"

	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"golang.org/x/time/rate"
)

// An external list can rank these endpoints but cannot add a new host or path.
// https://github.com/ngosang/trackerslist
func TrackerCatalog() []string {
	return []string{
		"udp://tracker.opentrackr.org:1337/announce",
		"udp://open.stealth.si:80/announce",
		"udp://tracker.torrent.eu.org:451/announce",
		"udp://open.demonii.com:1337/announce",
		"udp://open.tracker.cl:1337/announce",
		"udp://exodus.desync.com:6969/announce",
		"udp://tracker.qu.ax:6969/announce",
		"udp://tracker-udp.gbitt.info:80/announce",
		"udp://tracker.dler.org:6969/announce",
		"udp://explodie.org:6969/announce",
		"https://tracker.nekomi.cn:443/announce",
		"https://open.ftorrent.com:443/announce",
		"https://tracker.pmman.tech:443/announce",
		"https://tr.nyacat.pw:443/announce",
	}
}

type liveTorrent struct {
	base     metainfo.AnnounceList
	metadata bool
}
type peerHint struct {
	expiry time.Time
	peers  []torrent.PeerInfo
}
type tuningState struct {
	extra    []string
	shareKiB int
	limiter  *rate.Limiter
	live     map[*torrent.Torrent]liveTorrent
	hints    map[metainfo.Hash]peerHint
}

// Caller holds m.mu. Upload permission is independently gated on each spec,
// including while opening magnets. Only a live download can be opted in.
func (m *Manager) configureClient(cfg *torrent.ClientConfig) {
	cfg.EstablishedConnsPerTorrent = 80
	cfg.HalfOpenConnsPerTorrent = 32
	cfg.TotalHalfOpenConns = 100
	cfg.TorrentPeersLowWater = 80
	cfg.DialRateLimiter = rate.NewLimiter(16, 16)
	cfg.NominalDialTimeout = 12 * time.Second
	m.tuning.limiter = rate.NewLimiter(rate.Limit(max(32, m.tuning.shareKiB)*1024), 32<<10)
	cfg.UploadRateLimiter = m.tuning.limiter
}
func withExtra(base metainfo.AnnounceList, extra []string) metainfo.AnnounceList {
	combined := base.Clone()
	seen := map[string]bool{}
	for _, tier := range combined {
		for _, addr := range tier {
			seen[addr] = true
		}
	}
	for _, addr := range extra {
		if !seen[addr] {
			combined = append(combined, []string{addr})
			seen[addr] = true
		}
	}
	return combined
}

func (m *Manager) SetTuning(extra []string, shareKiB int) error {
	if !slices.Contains([]int{0, 32, 64, 128, 256}, shareKiB) || len(extra) > 8 {
		return errors.New("BT 设置超出范围")
	}
	for _, url := range extra {
		if !slices.Contains(TrackerCatalog(), url) {
			return errors.New("不支持的 Tracker 地址")
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return errors.New("下载引擎已经关闭")
	}
	s := &m.tuning
	changed := !slices.Equal(s.extra, extra)
	if changed && len(extra) == 0 {
		clear(s.hints)
	}
	s.extra = slices.Clone(extra)
	s.shareKiB = shareKiB
	if s.limiter != nil {
		s.limiter.SetLimit(rate.Limit(max(32, shareKiB) * 1024))
	}
	for t, record := range s.live {
		if !record.metadata && shareKiB > 0 {
			t.AllowDataUpload()
		} else {
			t.DisallowDataUpload()
		}
		if changed {
			t.ModifyTrackers(withExtra(record.base, s.extra))
		}
	}
	return nil
}
func (m *Manager) track(t *torrent.Torrent, original [][]string, metadata bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := &m.tuning
	if s.live == nil {
		s.live = make(map[*torrent.Torrent]liveTorrent)
	}
	record := liveTorrent{metainfo.AnnounceList(original).Clone(), metadata}
	s.live[t] = record
	if len(s.extra) > 0 {
		t.ModifyTrackers(withExtra(record.base, s.extra))
	}
	if !metadata && s.shareKiB > 0 {
		t.AllowDataUpload()
	}
}
func (m *Manager) release(t *torrent.Torrent, ih metainfo.Hash, remember bool) {
	if remember {
		m.rememberPeers(ih, t)
	}
	m.mu.Lock()
	delete(m.tuning.live, t)
	m.mu.Unlock()
}

// Copy connected endpoint values, never peer objects, public IDs or a trust bit.
// KnownSwarm also enumerates pending peers without taking the client lock.
func (m *Manager) rememberPeers(ih metainfo.Hash, t *torrent.Torrent) {
	var peers []torrent.PeerInfo
	seen := map[netip.AddrPort]bool{}
	for _, pc := range t.PeerConns() {
		if pc.RemoteAddr == nil {
			continue
		}
		addr, err := netip.ParseAddrPort(pc.RemoteAddr.String())
		if err != nil || addr.Port() == 0 || seen[addr] || addr.Addr().IsUnspecified() || addr.Addr().IsMulticast() {
			continue
		}
		seen[addr] = true
		peers = append(peers, torrent.PeerInfo{Addr: net.TCPAddrFromAddrPort(addr)})
		if len(peers) >= 32 {
			break
		}
	}
	m.keepHints(ih, peers)
}

func (m *Manager) magnetHints(ih metainfo.Hash, endpoints []string, localOnly bool) {
	seen := make(map[netip.AddrPort]bool)
	var peers []torrent.PeerInfo
	for _, endpoint := range endpoints {
		addr, err := netip.ParseAddrPort(endpoint)
		if err != nil || addr.Port() == 0 || addr.Addr().Zone() != "" || seen[addr] {
			continue
		}
		ip := addr.Addr().Unmap()
		if localOnly && !ip.IsLoopback() || !localOnly && (!ip.IsGlobalUnicast() || ip.IsPrivate()) {
			continue
		}
		seen[addr] = true
		peers = append(peers, torrent.PeerInfo{Addr: net.TCPAddrFromAddrPort(addr)})
		if len(peers) == 32 {
			break
		}
	}
	m.keepHints(ih, peers)
}

func (m *Manager) keepHints(ih metainfo.Hash, peers []torrent.PeerInfo) {
	if len(peers) == 0 {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s := &m.tuning
	now := time.Now()
	if s.hints == nil {
		s.hints = make(map[metainfo.Hash]peerHint)
	}
	for h, entry := range s.hints {
		if !entry.expiry.After(now) {
			delete(s.hints, h)
		}
	}
	if len(s.hints) >= 32 {
		var oldest metainfo.Hash
		var expiry time.Time
		for h, entry := range s.hints {
			if expiry.IsZero() || entry.expiry.Before(expiry) {
				oldest = h
				expiry = entry.expiry
			}
		}
		delete(s.hints, oldest)
	}
	s.hints[ih] = peerHint{now.Add(10 * time.Minute), peers}
}
func (m *Manager) recentPeers(ih metainfo.Hash) []torrent.PeerInfo {
	m.mu.Lock()
	defer m.mu.Unlock()
	entry := m.tuning.hints[ih]
	if !entry.expiry.After(time.Now()) {
		delete(m.tuning.hints, ih)
		return nil
	}
	return slices.Clone(entry.peers)
}

// Probe again only for a slow, poorly connected swarm. Do not repeatedly
// reannounce on every progress tick or during local hash checks.
type discoveryWindow struct {
	start    time.Time
	next     time.Time
	received int64
	searches int
}

func (w *discoveryWindow) shouldSearch(now time.Time, bytes int64, stats torrent.TorrentStats) bool {
	span := now.Sub(w.start)
	if span < 30*time.Second {
		return false
	}
	slow := float64(bytes-w.received)/span.Seconds() < 128*1024
	w.start, w.received = now, bytes
	if !slow || now.Before(w.next) || stats.ActivePeers >= 8 || stats.PiecesQueuedForHash+stats.PiecesHashing > 0 && stats.ActivePeers == 0 {
		return false
	}
	w.next = now.Add(3 * time.Minute)
	return true
}
func seekPeers(ctx context.Context, cl *torrent.Client, t *torrent.Torrent) {
	ctx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	for _, server := range cl.DhtServers() {
		if ctx.Err() != nil {
			return
		}
		done, stop, err := t.AnnounceToDht(server)
		if err != nil {
			continue
		}
		select {
		case <-ctx.Done():
		case <-done:
		}
		stop()
	}
}
