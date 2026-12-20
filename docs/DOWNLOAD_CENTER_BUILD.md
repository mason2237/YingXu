# 下载中心开发记录

映序基线为 mason2237/YingXu 的 92cfe2c735d6d4dc588d823caa853e220d080ac6。引擎基线为 MoyerZhang-Claude/link-downloader 的 c510f7a4f0d7db43c901e17297271d95b719175e。源码归档将两个程序分开，分别保留各自许可。独立引擎采用 GPLv3，见 pan/LICENSE。

1. 在 Windows x64 按映序 DEVELOPMENT.md 准备 Python、构建环境和 Electron 45.0.0。下载中心使用桌面主进程，无需额外 npm 运行依赖。
2. 在独立的 pan 目录按 YINGXU-CHANGES.md 构建。将 pan-engine.exe 放到 YingXu/work/tools。桌面通过 JSONL 调用，要求版本 1.1.0-yx4。开发环境使用 python run_electron.py 启动。
3. PowerShell 7 下执行 `./tests/transfer/loopback.ps1 -Pan ./pan`。测试使用 Go overlay 关闭 DHT、Tracker 和外网监听。单独运行 `python -S -m unittest tests.integration.test_transfer_center` 可检查导入。
4. 运行 `python scripts/build_electron.py`。脚本在 work/tools 中发现独立引擎后会把它复制到运行目录的 tools。分发时还须带齐相应许可、源码与构建说明。Windows 包在 tools 目录提供这些文件。
5. 可选参考同步可按原项目文档使用 --with-sync 编译。本次本机包复用原安装包中已核对 SHA-256 的 YingXuSync.exe 和它自己的运行库，存放在 sync/，避免与新的 Python 后端混用。未附带 FFmpeg。

主进程持有链接、会话和文件权限，页面只接触可显示的元数据和当次会话索引。文件列表分段传递。已完成的字幕先由主进程检查边界并复制进一次性暂存目录，再由 Python 检查内容、去重和创建审阅草稿。视频扫描沿用工作台的原有流程。切换目录前的确认与最终执行确认相互独立。

## 自动配对

桌面进程用任务键连接下载队列、字幕校验与逐集回执。带有 --pair-subtitles 参数的私有 Python 后端只执行本地规划、校验、写入和撤销。原分享的授权信息使用 Windows 用户保护，字幕来源、文件路径和下载指令由主进程控制。在线窗口保留网站确认，主进程只接收与目标任务一致的已准备回执。

运行 `python -S -m unittest -v tests.integration.test_transfer_pairing` 和 `node tests/transfer/pairing.cjs`。合成音效的可复现脚本为 `python -S scripts/make_interface_sounds.py`。WAV 文件已随源码提供，无需另找音频样本。

## 桌面交互验证

在仓库根目录运行 `node tests/frontend/ui_language.cjs`、`node tests/frontend/online_verification.cjs`、`node tests/frontend/visibility.cjs`、`node tests/frontend/online.cjs`、`node tests/frontend/review_details.cjs` 和 `node tests/frontend/subtitle_quality.cjs`。运行 `node scripts/check_noqt_desktop.cjs <YingXu.exe 的完整路径>` 可用临时的 300 个视频检查窗口，并运行列表、按键和动效断言。活动桌面上的恢复测试需要窗口实际可见。在后台测试桌面，本次单独对测试进程关闭 Chromium 原生遮挡检测，保留 Windows 最小化、恢复和页面可见性断言。
