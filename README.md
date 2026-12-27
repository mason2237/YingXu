<p align="center">
  <img src="docs/images/yingxu.svg" width="68" height="68" alt="">
</p>

<h1 align="center">映序 YingXu</h1>

<p align="center"><strong>简体中文</strong> &nbsp;·&nbsp; <a href="README.en.md">English</a></p>

<p align="center">
  <strong>下载整季剧集，逐集配好字幕。整理本地片库，只补缺的那几集。</strong><br>
  <strong>Match subtitles for an entire season or fill in the gaps in your library.</strong>
</p>

<p align="center">
  <a href="https://github.com/mason2237/YingXu/releases/download/v1.2.2/YingXu-1.2.2-windows-x64.zip"><strong>下载 Windows 版 / Download for Windows · 1.2.2</strong></a>
  &nbsp; · &nbsp; <a href="https://github.com/mason2237/YingXu/releases/tag/v1.2.2">更新说明</a>
  &nbsp; · &nbsp; <a href="docs/DOWNLOAD_CENTER.zh-CN.md">下载与配对指南</a>
  &nbsp; · &nbsp; <a href="https://github.com/mason2237/YingXu/releases/download/v1.2.2/YingXu-1.2.2-SHA256.txt">SHA-256</a>
</p>

<p align="center">Windows 11 x64 · 简体中文 / English · 免安装 · 完整解压后双击 <code>YingXu.exe</code></p>

> **1.2.2 更新**　修复普通话、粤语等中文内嵌字幕被标为「未匹配」的问题。下载整季字幕后，映序会按剧名、季号和集号提出匹配建议。点「选择外挂字幕」就能查看本集的暂存字幕，确认后再整理。
>
> **1.2.1 新功能**　按住 Ctrl 或 Shift 一次选好多个文件夹，也可以把它们一起拖进工作台。不同目录独立配对。点「查重」可跨目录比对字幕和视频，查看结果不会改动文件。点「预览变更」后，核对框就在「确认整理」旁边。
>
> **软件更新**　使用 1.2.1 时，点右上角「更新」→「检查更新」，下载后确认重启。更早的版本请先退出，把 ZIP 完整解压到新文件夹。从 1.2.1 起，右上角「更新」默认每天检查一次正式版。后台下载可选，安装前会请你确认重启，并保留旧版备份。[查看更新、主题与音效设置](docs/FEEDBACK_1.2.zh-CN.md)

映序是 Windows 上的视频下载与字幕管理器。你可以在 **下载中心** 添加网盘分享、磁力链接或种子文件，也可以把已有的视频文件夹拖进 **字幕工作台**，一次看清哪些字幕已匹配、哪些还要找。

YingXu is a Windows video downloader and subtitle manager. Open a cloud share, magnet link or torrent in **Downloads**, or drag a folder into the **Subtitle Workspace** to see which episodes still need subtitles. [Read the English guide →](README.en.md)

**切换界面语言**　点主窗口或在线字幕窗口右上角的 **English** 或 **简体中文**。两个窗口同步切换，重启后保留选择。切换界面语言不会改变字幕语言偏好。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/v1-workspace-dark.webp">
  <img src="docs/images/v1-workspace-light.webp" width="1160" alt="字幕工作台扫描《北境来信》第一季，6 集中有 4 集匹配了外挂字幕，第 3 集未匹配，第 4 集已有内嵌字幕">
</picture>

## 只给缺字幕的那一集补上

上图的《北境来信》一共 6 集。4 集已匹配中英双语字幕，第 4 集自带符合要求的中文字幕。点 **未匹配**，列表里就只剩第 3 集。

1. 选中第 3 集，点右侧的 **在线查找此视频**，核对片名后查找并下载。
2. 在「在线字幕」左侧找到下载卡片，点 **匹配到当前视频**。如果压缩包里有多个版本，选中合适的一份，点 **使用这份字幕**。
3. 这批有多份字幕，点 **确认匹配**，再点右下角的 **预览变更**。如果只整理一份下载的字幕，可直接点 **确认并预览**。
4. 核对文件名并勾选确认框，点 **确认整理**。外挂字幕会保存在视频旁边，原视频和内嵌字幕都保留。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/v1-match-dark.webp">
    <img src="docs/images/v1-match-light.webp" width="340" alt="在线字幕左侧的下载卡片，蓝色按钮为匹配到当前视频">
  </picture>
</p>

从工作台单独打开「下载暂存」时，卡片上的按钮叫 **匹配到原视频**。即使显示「已加入工作台」，仍然可以点它继续匹配。

**视频已有内嵌字幕，还想换个译本？** 选中视频，在右侧「匹配详情」点 **选择外挂字幕**。如果已有外挂字幕，点 **更换字幕**。

## 从下载开始，整季自动配对

「下载中心」支持百度网盘、夸克网盘、123 云盘、MEGA 公开分享、磁力链接和本地 `.torrent` 文件。

1. 粘贴分享或磁力链接，点 **解析链接**。有种子文件就直接拖入窗口。
2. 保持 **自动配字幕** 开启，按需选择语言。默认优先中英双语，也可以选简体中文、繁体中文或英语。
3. 点 **只选视频**，核对集数和保存目录，再点 **下载并配字幕**。进度和逐集配对结果都在同一条任务里。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/v1-downloads-dark.webp">
  <img src="docs/images/v1-downloads-light.webp" width="1160" alt="下载中心从本地种子中选中 6 集视频，开启自动配字幕并优先中英双语">
</picture>

视频完整下载后，映序会从**同一份分享或种子**以及**已校验的暂存字幕**中查找候选，核对片名、年份、季集和版本。匹配明确的字幕会自动保存。需要到字幕网站另找时，由你发起搜索并完成网站验证。

| 遇到的情况 | 怎么处理 |
| --- | --- |
| 同一集有多个译本，或片源版本不同 | 在 **待处理** 里核对语言、文件名和来源，再选用合适的版本。 |
| 视频旁边已经有字幕 | 保留原字幕，或选 **另存新字幕**。映序不会自动覆盖已有文件。 |
| 视频已下完，字幕下载失败 | 点 **仅重试字幕**，无需重新下载视频。 |
| 想撤回本次配对 | 点 **撤销配对**，只移除本批生成且未被修改的字幕。 |

## 整理本地片库

- **批量改名**　扫描后点「预览变更」，对照原名与目标名。可以逐项换字幕、跳过，或保存草稿下次继续。整理后可在「操作记录」中预览撤销。
- **检查字幕**　支持 SRT、ASS、SSA、VTT。检查空白、重复、时间重叠和阅读速度，定位到具体行。简体、繁体、强制字幕和 SDH 可以分别保留。
- **校准时间轴**　整段字幕提前或延后时，可统一平移。也可用本地参考字幕辅助对齐。用音轨同步时需自行指定 FFmpeg，调整前可以预览，原字幕保留。

<details>
<summary><strong>常用设置与快捷键</strong></summary>

- 「下载中心」右上角的 **保存到** 会记住新任务的默认目录。更改目录不会移动已有任务。自动扫描、语言偏好和 BT 设置在重启后保留。
- 右上角的 **缓存** 可以打开缓存目录，或按类别清理可回收文件。正在下载、审阅或撤销所需的文件会保留。
- 在 **外观与动效** 里切换主题、减少动态或关闭提示音。**音效** 页有映序、木语、琉璃三套音效，每套可逐项试听 20 种声音，单独调节音量，或切换成 **仅重要提示**。

| 快捷键 | 操作 |
| --- | --- |
| `Ctrl + 1` / `Ctrl + 2` | 切换字幕工作台和下载中心 |
| `Ctrl + O` / `Ctrl + F` | 在工作台选择文件夹或搜索 |
| `Ctrl + Shift + O` | 追加其他位置的文件夹并重新扫描（1.2.1） |
| `Ctrl + Enter` | 预览整理变更 |
| `Ctrl + Shift + Delete` | 打开缓存管理 |

</details>

## 在线字幕

- **字幕库验证后继续搜索** 在右侧完成验证，等 **查找字幕** 变绿后再点一次，即可进入搜索结果页。**取消查找** 已移到下方提示行。
- 在线下载和手动导入支持单份 **256 MiB** 的 SUP 图形字幕。文字字幕单份上限为 8 MiB，每批源文件和解压后字幕各最多 512 MiB。SUP 可以匹配到视频，画面和时间轴请在播放器中核对。
- 旧版已下载完整、解压时被大小限制拦下的字幕，可以在 **下载暂存** 点 **重新检查缓存**，无需再次下载。

## 使用前请留意

- **升级**　1.2.2 沿用 1.2.1、1.2.0、1.1.1、1.1.0、1.0.0、0.13.0-rc.5 和 rc.6 的配置、暂存字幕与审阅草稿。请保留旧版和数据备份。
- **隐私与网络**　本地整理在电脑上完成。在线查找会向所选网站发送搜索词。BT 节点可能看到你的公网 IP，补充公共 Tracker 和上传文件分块默认关闭。请仅下载有权使用的内容。
- **适用范围**　匹配结果不能保证每句台词都与画面同步。当前 Windows 包未签名。截图使用虚构剧集和示例路径，下载流程使用本地测试源验证，未实测真实网盘扫码与公网下载。[查看验证记录](docs/RELEASE_VALIDATION.md)

[使用手册](release/README.zh-CN.md) · [变更记录](CHANGELOG.md) · [反馈问题](https://github.com/mason2237/YingXu/issues)

## 开发与许可

映序使用 Electron 和 Python，下载中心通过独立的 Go 进程处理传输。[开发指南](docs/DEVELOPMENT.md) · [下载引擎构建](docs/DOWNLOAD_CENTER_BUILD.md) · [项目架构](architecture.txt) · [业务原型教程](docs/learning.md)

原创部分采用 [PolyForm Noncommercial 1.0.0](LICENSE)，允许按许可个人免费使用、学习、修改和非商业性再分发。商业用途须提前取得版权所有者的单独授权。

独立下载引擎 [pan](pan/) 基于 [MoyerZhang-Claude/link-downloader](https://github.com/MoyerZhang-Claude/link-downloader)，适用 [GPLv3](pan/LICENSE)。第三方组件保留各自许可和作者署名，见 [NOTICE](NOTICE)、[第三方声明](THIRD_PARTY_NOTICES.md) 和 [依赖说明](docs/DEPENDENCIES.md)。

Required Notice: Copyright 2026 YingXu project authors and contributors.
