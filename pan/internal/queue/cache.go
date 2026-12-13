// YingXu modification 2026-12-13. Only expose hashes, never source credentials.
package queue

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
)

func (m *Manager) TorrentCacheKeys() (map[string]bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	keys := make(map[string]bool)
	for _, t := range m.tasks {
		if t.Provider != "torrent" || t.Status == StatusCompleted {
			continue
		}
		var src struct{ IH string }
		if json.Unmarshal(t.Source, &src) != nil || len(src.IH) != 40 {
			return nil, errors.New("无法核对种子任务，缓存已保留。")
		}
		if _, err := hex.DecodeString(src.IH); err != nil {
			return nil, errors.New("种子标识异常，缓存已保留。")
		}
		keys[strings.ToLower(src.IH)] = true
	}
	return keys, nil
}
