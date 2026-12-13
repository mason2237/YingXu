package telegram

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/telegram/auth"
	"github.com/gotd/td/tgerr"
)

var (
	// ErrNotLoggedIn 表示还没有登录 Telegram（或登录已失效）。
	ErrNotLoggedIn = errors.New("请先登录 Telegram")
	// ErrNoAPI 表示没有可用的 api_id / api_hash。
	ErrNoAPI = errors.New("还没有设置 Telegram 的 API ID（在登录窗口的「API 凭据」里填写）")
	// ErrSessionExpired 表示打开的频道太久没用、已经丢弃（界面看到「过期」两个字会重新打开）。
	ErrSessionExpired = errors.New("解析结果过期了，请重新打开频道")
)

// 常见错误 → 中文说明
var rpcMessages = map[string]string{
	"PHONE_NUMBER_INVALID":      "手机号不对（要带国家代码，例如 +86 138 0000 0000）",
	"PHONE_NUMBER_BANNED":       "这个手机号已被 Telegram 封禁",
	"PHONE_NUMBER_FLOOD":        "这个手机号请求验证码太多次了，请过一段时间再试",
	"PHONE_NUMBER_UNOCCUPIED":   "这个手机号还没有注册 Telegram",
	"PHONE_CODE_INVALID":        "验证码不对",
	"PHONE_CODE_EMPTY":          "请输入验证码",
	"PHONE_CODE_EXPIRED":        "验证码过期了，请重新获取",
	"PHONE_PASSWORD_FLOOD":      "密码输错太多次了，请过一段时间再试",
	"PASSWORD_HASH_INVALID":     "两步验证密码不对",
	"SESSION_PASSWORD_NEEDED":   "这个账号设置了两步验证，请输入密码",
	"API_ID_INVALID":            "API ID / API Hash 不对，请检查（在 my.telegram.org 的 API development tools 里查看）",
	"API_ID_PUBLISHED_FLOOD":    "这个 API ID 被 Telegram 限制了，请换一个自己申请的",
	"AUTH_TOKEN_EXPIRED":        "二维码过期了，请刷新",
	"AUTH_TOKEN_INVALID":        "二维码无效，请刷新",
	"AUTH_KEY_UNREGISTERED":     "Telegram 登录已失效，请重新登录",
	"SESSION_REVOKED":           "Telegram 登录已在其他设备上被退出，请重新登录",
	"SESSION_EXPIRED":           "Telegram 登录已过期，请重新登录",
	"USER_DEACTIVATED":          "这个 Telegram 账号已被注销",
	"USER_DEACTIVATED_BAN":      "这个 Telegram 账号已被封禁",
	"USERNAME_NOT_OCCUPIED":     "没有这个频道（用户名不存在）",
	"USERNAME_INVALID":          "没有这个频道（用户名不对）",
	"CHANNEL_PRIVATE":           "这是私有频道 / 群组，你还没有加入（或已被移出）",
	"CHANNEL_INVALID":           "频道不存在或无法访问",
	"CHANNEL_PUBLIC_GROUP_NA":   "这个频道暂时无法访问",
	"CHAT_ID_INVALID":           "群组不存在或无法访问",
	"PEER_ID_INVALID":           "频道不存在或无法访问",
	"INVITE_HASH_EXPIRED":       "邀请链接已失效",
	"INVITE_HASH_INVALID":       "邀请链接无效",
	"INVITE_HASH_EMPTY":         "邀请链接无效",
	"MSG_ID_INVALID":            "这条消息不存在",
	"FILE_REFERENCE_EXPIRED":    "文件信息过期了，正在重新获取",
	"FILE_ID_INVALID":           "文件不存在（可能已被频道删除）",
	"LOCATION_INVALID":          "文件不存在（可能已被频道删除）",
	"MEDIA_EMPTY":               "这条消息里没有可以下载的文件",
	"FROZEN_METHOD_INVALID":     "这个 Telegram 账号被冻结了，暂时不能使用",
	"AUTH_RESTART":              "登录出错了，请重新开始",
	"CONNECTION_API_ID_INVALID": "API ID 无效",
}

// friendly 把错误转成给用户看的中文说明（保留原始错误以便判断类型）。
func friendly(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	if errors.Is(err, ErrNotLoggedIn) || errors.Is(err, ErrNoAPI) || errors.Is(err, ErrSessionExpired) {
		return err
	}
	var fe *friendlyError
	if errors.As(err, &fe) {
		return err
	}
	if errors.Is(err, auth.ErrPasswordAuthNeeded) {
		return &friendlyError{msg: rpcMessages["SESSION_PASSWORD_NEEDED"], err: err}
	}
	var su *auth.SignUpRequired
	if errors.As(err, &su) {
		return &friendlyError{msg: rpcMessages["PHONE_NUMBER_UNOCCUPIED"], err: err}
	}
	if d, ok := tgerr.AsFloodWait(err); ok {
		return &friendlyError{msg: "操作太频繁，Telegram 要求等" + humanWait(d) + "后再试", err: err}
	}
	if rpc, ok := tgerr.As(err); ok {
		if msg, ok := rpcMessages[rpc.Type]; ok {
			return &friendlyError{msg: msg, err: err}
		}
		if strings.HasPrefix(rpc.Type, "AUTH_KEY_DROP") {
			return &friendlyError{msg: rpcMessages["AUTH_KEY_UNREGISTERED"], err: err}
		}
		return &friendlyError{msg: fmt.Sprintf("Telegram 返回错误：%s（%d）", rpc.Type, rpc.Code), err: err}
	}
	if telegram.IsAuthLost(err) {
		return &friendlyError{msg: rpcMessages["AUTH_KEY_UNREGISTERED"], err: err}
	}
	if errors.Is(err, context.DeadlineExceeded) || isNetErr(err) {
		return &friendlyError{msg: "连不上 Telegram，请检查网络（国内需要代理，可在 设置 → 网络 里填写）", err: err}
	}
	return err
}

type friendlyError struct {
	msg string
	err error
}

func (e *friendlyError) Error() string { return e.msg }
func (e *friendlyError) Unwrap() error { return e.err }

func isNetErr(err error) bool {
	var ne net.Error
	if errors.As(err, &ne) {
		return true
	}
	var oe *net.OpError
	return errors.As(err, &oe)
}

func humanWait(d time.Duration) string {
	s := int(d.Seconds() + 0.5)
	switch {
	case s >= 3600:
		return fmt.Sprintf(" %d 小时 %d 分钟", s/3600, s%3600/60)
	case s >= 60:
		return fmt.Sprintf(" %d 分钟", (s+59)/60)
	default:
		return fmt.Sprintf(" %d 秒", max(s, 1))
	}
}
