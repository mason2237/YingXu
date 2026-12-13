# PowerShell 7. Supply the directory containing the modified Go module.
param([Parameter(Mandatory=$true)][string]$Pan)
$ErrorActionPreference='Stop'
$source=(Resolve-Path -LiteralPath $Pan).Path
$repo=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$work=New-Item -ItemType Directory -Force -Path (Join-Path $repo 'work/transfer-loopback')
$src=Join-Path $source 'internal/provider/torrent/torrent.go'
$new=Join-Path $work 'offline.go'
$text=Get-Content -Raw -LiteralPath $src
if (-not $text.Contains('m.configureClient(cfg)')) { throw 'Unexpected source revision' }
$text.Replace('m.configureClient(cfg)','m.configureClient(cfg); cfg.NoDHT = true; cfg.DisableTrackers = true; cfg.DisableIPv6 = true; cfg.ListenHost = func(string) string {return "127.0.0.1"}') | Set-Content -LiteralPath $new -Encoding utf8NoBOM
$overlay=Join-Path $work 'overlay.json'
@{Replace=@{$src=$new}} | ConvertTo-Json | Set-Content -Encoding utf8NoBOM -LiteralPath $overlay
$exe=Join-Path $work 'pan-loopback.exe'
Push-Location $source
try {
    $env:CGO_ENABLED='0'
    go build -mod=readonly -trimpath -tags nowebtorrent,purego_utp -overlay $overlay -ldflags "-s -w" -o $exe ./cmd/pan-engine
    if ($LASTEXITCODE -ne 0) { throw 'Go build failed' }
    node (Join-Path $repo 'scripts/check_transfer_center.cjs') $exe
    if ($LASTEXITCODE -ne 0) { throw 'Transfer test failed' }
} finally { Pop-Location }
