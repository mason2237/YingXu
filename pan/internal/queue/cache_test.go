package queue

import (
	"strings"
	"testing"
)

func TestTorrentCacheKeys(t *testing.T) {
	key := strings.Repeat("a", 40)
	task := &Task{Provider: "torrent", Source: []byte(`{"ih":"` + key + `"}`)}
	m := &Manager{tasks: map[string]*Task{"sample": task}}
	for _, s := range []Status{StatusPaused, StatusFailed, StatusCompleted} {
		task.Status = s
		if keys, err := m.TorrentCacheKeys(); err != nil || keys[key] != (s != StatusCompleted) {
			t.Fatal(keys, err)
		}
	}
	task.Status = StatusPaused
	task.Source = nil
	if _, err := m.TorrentCacheKeys(); err == nil {
		t.Fatal("unreadable task accepted")
	}
}
