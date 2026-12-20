# 映序 YingXu 1.1.0

## 简体中文

- **界面语言**　点右上角的 **English** 或 **简体中文** 可切换两个窗口。重启后保留选择，字幕语言偏好保持不变。
- **大字幕**　在线下载与手动导入支持单份 256 MiB 的 SUP 图形字幕。文字字幕单份上限为 8 MiB，每批源文件和解压后字幕各最多 512 MiB。旧版已下完但未解压的文件可在「下载暂存」点「重新检查缓存」。
- **网站验证**　在右侧手动完成验证。检测到验证页面消失后，「查找字幕」会亮起，再点一次继续。
- **其他修复**　修复部分 Windows 路径引起的启动白屏，减少大文件续传时的重复读取。

**安装与升级**　先退出旧版，下载 `YingXu-1.1.0-windows-x64.zip`，完整解压到新文件夹后双击 `YingXu.exe`。沿用 1.0.0 的配置、暂存字幕和审阅草稿。请保留原目录和备份。可用同页的 SHA-256 文件核对下载。

## English

- **Interface language** — Select **English** or **简体中文** in the top right. Both windows update together. The choice persists across restarts and leaves your subtitle preferences intact.
- **Larger subtitles** — Online downloads and manual imports accept SUP bitmap subtitles up to 256 MiB each and text subtitles up to 8 MiB each. A batch can include up to 512 MiB of source files and 512 MiB of extracted subtitles. For a completed download that failed extraction, open **Subtitle inbox** and choose **Recheck cache**.
- **Website verification** — Complete the challenge on the right. When **Find subtitles** lights up, click it again to resume.
- **Other fixes** — Fixed a blank window on startup with some Windows paths and reduced repeated reads when resuming large downloads.

**Install or upgrade** — Close the old version. Extract the entire `YingXu-1.1.0-windows-x64.zip` archive into a new folder and run `YingXu.exe`. YingXu reuses settings, cached subtitles and drafts from 1.0.0. Keep a backup. Use the attached SHA-256 file to verify the download.

---

Windows x64 免安装版，未签名。验证码提醒通过了模拟测试，未实测真实网盘登录或公网下载。音轨同步需自行指定 FFmpeg。仅下载已获授权的内容，BT 节点可能看到你的公网 IP。

The portable Windows x64 build is unsigned. Verification reminders were tested with simulations. Live cloud sign-in and public downloads were not tested. Audio sync requires a local FFmpeg executable. Only download authorized content. BitTorrent peers may see your public IP address.

[中文指南](https://github.com/mason2237/YingXu/blob/v1.1.0/README.md) · [English guide](https://github.com/mason2237/YingXu/blob/v1.1.0/README.en.md) · [License](https://github.com/mason2237/YingXu/blob/v1.1.0/LICENSE) · [Download engine source and license](https://github.com/mason2237/YingXu/tree/v1.1.0/pan)
