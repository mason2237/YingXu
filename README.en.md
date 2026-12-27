<p align="center">
  <img src="docs/images/yingxu.svg" width="68" height="68" alt="">
</p>

<h1 align="center">YingXu 映序</h1>

<p align="center"><a href="README.md">简体中文</a> &nbsp;·&nbsp; <strong>English</strong></p>

<p align="center">
  <strong>Match subtitles for an entire season or fill in the gaps in your library.</strong>
</p>

<p align="center">
  <a href="https://github.com/mason2237/YingXu/releases/download/v1.2.2/YingXu-1.2.2-windows-x64.zip"><strong>Download for Windows · 1.2.2</strong></a>
  &nbsp; · &nbsp; <a href="https://github.com/mason2237/YingXu/releases/tag/v1.2.2">Release notes</a>
  &nbsp; · &nbsp; <a href="https://github.com/mason2237/YingXu/releases/download/v1.2.2/YingXu-1.2.2-SHA256.txt">SHA-256</a>
</p>

<p align="center">Windows 11 x64 · English / 简体中文 · Portable · Extract the entire archive and run <code>YingXu.exe</code></p>

> **New in 1.2.2**　YingXu now recognizes more embedded Chinese subtitle tracks, including those labeled Mandarin and Cantonese. It suggests matches from season packs by show, season and episode. Open **Choose external subtitle** to review cached subtitles for the current episode before applying changes.
>
> **New in 1.2.1**　Select multiple folders with Ctrl or Shift, or drop them into the workspace together. Each folder is matched independently. **Find duplicate files** compares subtitles and videos across folders without changing them. In the preview, review the paths and tick the box beside **Apply changes**.
>
> **Software update**　On 1.2.1, check for updates in the top right, download the update and confirm the restart. On older versions, close YingXu and extract the entire ZIP to a new folder. Starting with 1.2.1, YingXu checks for stable releases once a day by default. Background downloads are optional. Installation requires confirmation and keeps a backup. Open **Appearance & motion** to customize glass effects or audition three sound packs.

YingXu is a Windows video downloader and subtitle manager. Open a cloud share, magnet link or torrent in **Downloads** (下载中心), or drag a folder into the **Subtitle Workspace** (字幕工作台) to see which episodes still need subtitles. The screenshots show the Chinese interface in version 1.0.0.

**Switch languages** with **English** or **简体中文** in the top right of either window. Both windows update immediately. YingXu remembers your choice and keeps your preferred subtitle language separate.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/v1-workspace-dark.webp">
  <img src="docs/images/v1-workspace-light.webp" width="1160" alt="The workspace shows six episodes. Four have external subtitles, one has an embedded track and episode three needs subtitles.">
</picture>

## Find the one missing subtitle

In this six-episode example, four episodes have bilingual subtitles and episode four has a suitable embedded track. Choose **Unmatched** (未匹配) to show only episode three.

1. Select the episode, choose **Search online** (在线查找此视频), check the title and download a result.
2. In the left column, choose **Match to this video** (匹配到当前视频). If the archive contains several versions, pick the one that matches your release and select **Use this subtitle** (使用这份字幕).
3. Confirm the match and choose **Preview changes** (预览变更). For a single subtitle, **Confirm and preview** (确认并预览) combines these steps.
4. Review the filenames, tick the confirmation box and choose **Apply changes** (确认整理). YingXu saves the external subtitle beside the video and keeps the original video and embedded tracks intact.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/v1-match-dark.webp">
    <img src="docs/images/v1-match-light.webp" width="340" alt="The blue button on a download card matches the subtitle to the selected video.">
  </picture>
</p>

If you open the **Subtitle inbox** (下载暂存) directly, choose **Match to original video** (匹配到原视频). You can use this even after adding a subtitle to the workspace. To try another translation, use **Choose external subtitles** (选择外挂字幕) or **Replace subtitles** (更换字幕) in the details panel.

## Download and match a season

YingXu supports Baidu Netdisk, Quark Drive, 123 Cloud, public MEGA shares, magnet links and local `.torrent` files.

1. Paste a link and choose **Parse link** (解析链接), or drag a torrent file into the window.
2. Leave **Auto-match** (自动配字幕) on. The default preference is Chinese–English subtitles. You can also choose Simplified Chinese, Traditional Chinese or English.
3. Choose **Videos only** (只选视频), review the episode list and destination, and select **Download and match** (下载并配字幕).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/v1-downloads-dark.webp">
  <img src="docs/images/v1-downloads-light.webp" width="1160" alt="Six episodes selected in Downloads with automatic subtitle matching enabled.">
</picture>

Once each video finishes downloading, YingXu compares the title, year, season, episode and release against subtitles in the same share or torrent and previously verified downloads. It saves clear matches automatically. You initiate online searches and complete any website verification yourself.

| Situation | What to do |
| --- | --- |
| Several translations or different releases | Open **Needs attention** (待处理) to compare languages, filenames and sources. |
| A subtitle already exists | Keep the existing file or save the new subtitle separately. |
| Only the subtitle failed | Select **Retry subtitles only** (仅重试字幕) to keep the downloaded video. |
| You want to undo a match | **Undo match** (撤销配对) removes only unchanged subtitles created by that batch. |

## Organize your library

- **Batch renaming** lets you compare filenames before applying changes. Replace or skip individual matches, save a draft, or preview an undo in History.
- **Subtitle checks** locate blank lines, duplicates, overlaps and reading-speed issues in SRT, ASS, SSA and VTT files. You can keep simplified, traditional, forced and SDH variants separately.
- **Timing adjustments** let you shift a whole track or align it to a local reference subtitle. Audio-based alignment requires a local FFmpeg executable. Preview changes and retain the original track.

## Shortcuts and settings

| Shortcut | Action |
| --- | --- |
| `Ctrl + 1` / `Ctrl + 2` | Switch between the workspace and downloads |
| `Ctrl + O` / `Ctrl + F` | Choose folders or search the workspace |
| `Ctrl + Shift + O` | Add folders from another location and rescan (1.2.1) |
| `Ctrl + Enter` | Preview changes |
| `Ctrl + Shift + Delete` | Manage the cache |

YingXu remembers the download folder, automatic scanning, subtitle preferences and BitTorrent settings. The cache manager protects files needed for downloads, reviews and undo operations. Appearance settings include light and dark themes, reduced motion and notification sounds.

## Online subtitles

- **Continue a Zimuku search after verification.** Complete verification on the right. When **Find subtitles** turns green, click it once to open the search results. **Cancel search** now appears on the message row below.
- Online downloads and manual imports support **256 MiB per SUP bitmap subtitle** and 8 MiB per text subtitle. Each batch can contain up to 512 MiB of source files and up to 512 MiB of extracted subtitles. You can match SUP files to videos and check timing in your player.
- If an earlier version finished downloading an archive but rejected a large subtitle, open **Subtitle inbox** and select **Recheck cache** to retry offline.

## Before you start

- **Upgrades** — Version 1.2.2 reuses settings, cached subtitles and drafts from 1.2.1, 1.2.0, 1.1.1, 1.1.0, 1.0.0, 0.13.0-rc.5 and 0.13.0-rc.6. Keep a backup.
- **Privacy** — Local organization runs on your computer. Online searches send your query to the selected website. BitTorrent peers may see your public IP address. Additional public trackers and piece uploads are off by default. Only download content you have permission to use.
- **Limitations** — A filename match cannot guarantee synchronized dialogue. The 1.2.2 Windows build is unsigned. Screenshots use fictional episodes. The download workflow was tested with local fixtures. Live cloud sign-in and public downloads were not tested. [Validation notes](docs/RELEASE_VALIDATION.md)

[User manual in Chinese](release/README.zh-CN.md) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/mason2237/YingXu/issues)

## Development and licensing

YingXu uses Electron and Python, with a separate Go process for transfers. See the [development guide](docs/DEVELOPMENT.md), [download engine build instructions](docs/DOWNLOAD_CENTER_BUILD.md) and [architecture](architecture.txt).

The original application code uses [PolyForm Noncommercial 1.0.0](LICENSE). Commercial use requires separate permission from the copyright holder. The independent [pan](pan/) download engine is based on [MoyerZhang-Claude/link-downloader](https://github.com/MoyerZhang-Claude/link-downloader) and uses [GPLv3](pan/LICENSE). See [NOTICE](NOTICE), [third-party notices](THIRD_PARTY_NOTICES.md) and [dependencies](docs/DEPENDENCIES.md).

Required Notice: Copyright 2026 YingXu project authors and contributors.
