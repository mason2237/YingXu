# 内置的 Telegram API 凭据

每个 Telegram 客户端软件都要有自己的 `api_id` / `api_hash`（在 https://my.telegram.org → API development tools 申请）。
把它们写进这个文件夹里的 `api.txt`（这个文件不进 Git），编译时会嵌进引擎，用户就不用自己申请了：

```
api_id=1234567
api_hash=0123456789abcdef0123456789abcdef
```

没有 `api.txt` 时，用户第一次登录 Telegram 时要在登录窗口的「API 凭据」里填自己申请的。
电脑版（打包.bat / 编译网盘引擎.bat）和安卓版（Gradle 的 buildPanEngine）编译的是同一份代码，都会带上。
