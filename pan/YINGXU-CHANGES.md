# YingXu private engine build 1.1.0-yx4

Opening a cached magnet also checks the stored info hash and restores the explicit numeric peer hints from that magnet in memory. This lets a user resume a subtitle-only job across app restarts. The metadata cache does not receive those endpoints.

Modified 2026-12-13 for post-download subtitle pairing. Completion preserves the bounded in-memory peer hints for a subsequent subtitle-only transfer from the same torrent. The test process sets YINGXU_BT_LOCAL_FIXTURE=1 to disable DHT, trackers and IPv6 and bind to loopback for its own generated magnet and local seed. It supplies the sole peer explicitly. This test switch is absent on normal launches.

Modified 2026-12-13 to add btCacheInspect and btCacheClear. These commands use a single-use inventory held by the engine. Metadata referenced by a file picker or an unfinished task is protected. The engine checks file identity and the info hash before removing an orphaned cache entry. No download payload directory is traversed.

Modified 2026-12-12 for local testing on Windows x64. Based on the pan module at https://github.com/MoyerZhang-Claude/link-downloader/tree/c510f7a4f0d7db43c901e17297271d95b719175e/pan. Keep the upstream GPLv3 license with this independent command-line component. The original code and its dependencies retain their notices. See the bundled tools folder for dependency license files.

The entry point pauses restored tasks before starting the queue. It enables private queue mode, which encrypts queue records via the Windows account protector and fails closed on unreadable records. Private mode disables broad cloud sweeps and the initial retry at startup. Normal task-specific cleanup and periodic retries remain enabled. The Quark and 123 adapters use a dedicated transfer folder and bind temporary IDs to the account UID. If account ownership cannot be validated, the temporary copy may remain. Do not store personal files in this folder.

Every new torrent starts with DisallowDataUpload. Downloads can opt into reciprocal transfer through a global rate limiter for the current engine session. Metadata-only transfers never opt in. Seeding after completion, WebSeeds and magnet URL sources are disabled. The provider rejects marked private torrents and conflicting or unsafe paths. Network discovery and trackers specified by the torrent may still contact external peers. Cached metadata may include original tracker URLs. Keep the profile private.

The client can try more peer connections and reuse up to 32 recently connected endpoints per torrent for ten minutes in memory. A sustained slow transfer with few peers can request another DHT search, subject to a cooldown. An optional public tracker catalog is restricted to a built-in selection of endpoints from https://github.com/ngosang/trackerslist and applied only to active transports. No opt-in is stored across engine restarts. Progress now carries connected seeders, known peers, additional discovery count and uploaded data bytes.

## Build

Use Go 1.27.5 on Windows x64 from the pan directory. The Go module versions and hashes are in go.mod and go.sum. Use a fresh writable test data directory. This version uses a different queue format from the upstream application.

```powershell
$env:CGO_ENABLED='0'
go build -mod=readonly -trimpath -tags nowebtorrent,purego_utp -ldflags "-s -w" -o pan-engine.exe ./cmd/pan-engine
go test -mod=readonly -trimpath -tags nowebtorrent,purego_utp ./internal/core ./internal/engine ./internal/queue ./internal/account ./internal/provider/torrent ./internal/provider/baidu ./internal/provider/quark ./internal/provider/pan123 ./internal/provider/mega ./internal/fsutil ./internal/share
```

The desktop app starts this process with -data and -download. Stdio carries JSON messages. It checks the ready version before sending commands. btCatalog and btTuning list approved endpoints and apply session settings. YingXu 1.0 stores explicit user preferences in the desktop profile and reapplies them on launch.
