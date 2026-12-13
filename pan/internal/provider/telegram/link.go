package telegram

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Link 是识别出来的一个 Telegram 链接。
//
// 支持的形式：
//
//	https://t.me/<用户名>                 公开频道 / 群组
//	https://t.me/<用户名>/<消息号>        公开频道里的一条消息（t.me/s/… 、?single 等写法也认）
//	https://t.me/c/<频道ID>/<消息号>      私有频道里的一条消息（「复制消息链接」得到的，要已经加入）
//	https://t.me/+<邀请码>、t.me/joinchat/<邀请码>   邀请链接
//	tg://resolve?domain=…&post=…、tg://privatepost?channel=…&post=…、tg://join?invite=…
//
// telegram.me、telegram.dog 和 t.me 一样。
type Link struct {
	URL      string `json:"url"`                // 规范化后的链接
	Username string `json:"username,omitempty"` // 公开频道的用户名
	Channel  int64  `json:"channel,omitempty"`  // t.me/c/ 链接里的频道 ID（不带 -100 前缀）
	Invite   string `json:"invite,omitempty"`   // 邀请码
	Post     int    `json:"post,omitempty"`     // 消息号，0 表示整个频道
}

// Key 是同一个频道的标识（解析页里同一个频道只显示一张卡片）。
func (l Link) Key() string {
	switch {
	case l.Username != "":
		return "u:" + strings.ToLower(l.Username)
	case l.Channel != 0:
		return "c:" + strconv.FormatInt(l.Channel, 10)
	default:
		return "i:" + l.Invite
	}
}

var (
	// 文字里的 Telegram 链接（不带 https:// 的 t.me/xxx 也认）。链接本身只有 ASCII 字符：
	// 紧跟在后面的中文、全角括号（如「t.me/xxx（51万订阅）」）不算链接的一部分
	linkRe = regexp.MustCompile(`(?i)(?:https?://)?(?:www\.)?(?:t|telegram)\.(?:me|dog)/[A-Za-z0-9_+\-/?=&%.~#]+|tg://[a-z]+\?[A-Za-z0-9_\-=&%.]+`)
	// 用户名：5~32 位字母数字下划线，字母开头（老的短用户名和 fragment 用户名最少 4 位）
	usernameRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{2,31}$`)
	inviteRe   = regexp.MustCompile(`^[A-Za-z0-9_-]{8,}$`)
)

// t.me 下面不是频道的路径（贴纸、分享、代理、登录……）
var reservedPaths = map[string]bool{
	"addstickers": true, "addemoji": true, "addtheme": true, "addlist": true, "share": true, "proxy": true,
	"socks": true, "login": true, "iv": true, "setlanguage": true, "bg": true, "confirmphone": true,
	"invoice": true, "m": true, "boost": true, "giftcode": true, "contact": true, "nft": true, "auth": true,
	"web": true, "k": true, "a": true, "z": true, "dl": true, "apps": true, "blog": true, "faq": true,
	"privacy": true, "tos": true, "api": true, "addstickerset": true, "stickers": true, "emoji": true,
}

// HasLink 判断文字里有没有 Telegram 链接（快速判断，不保证都能用）。
func HasLink(text string) bool {
	for _, m := range linkRe.FindAllString(text, -1) {
		if _, ok := ParseLink(m); ok {
			return true
		}
	}
	return false
}

// FindLinks 找出文字里所有能用的 Telegram 链接（同一个频道的同一条消息只留一个）。
func FindLinks(text string) []Link {
	var out []Link
	seen := map[string]bool{}
	for _, m := range linkRe.FindAllString(text, -1) {
		l, ok := ParseLink(m)
		if !ok {
			continue
		}
		k := l.Key() + "/" + strconv.Itoa(l.Post)
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, l)
	}
	return out
}

// ParseLink 解析一个 Telegram 链接。
func ParseLink(raw string) (Link, bool) {
	s := strings.TrimSpace(raw)
	s = strings.TrimRight(s, ".,;:!?)]}>'\"")
	if s == "" {
		return Link{}, false
	}
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, "tg://") {
		return parseTg(s)
	}
	if !strings.Contains(lower, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil {
		return Link{}, false
	}
	host := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
	if host != "t.me" && host != "telegram.me" && host != "telegram.dog" {
		return Link{}, false
	}
	parts := splitPath(u.Path)
	if len(parts) == 0 {
		return Link{}, false
	}
	// t.me/s/<用户名>/<消息号>：网页预览的写法
	if strings.EqualFold(parts[0], "s") && len(parts) >= 2 {
		parts = parts[1:]
	}
	first := parts[0]
	switch {
	case strings.HasPrefix(first, "+") || strings.HasPrefix(first, " "):
		return inviteLink(strings.TrimLeft(first, "+ "))
	case strings.EqualFold(first, "joinchat") && len(parts) >= 2:
		return inviteLink(parts[1])
	case strings.EqualFold(first, "c") && len(parts) >= 2:
		id, err := strconv.ParseInt(parts[1], 10, 64)
		if err != nil || id <= 0 {
			return Link{}, false
		}
		l := Link{Channel: id}
		// t.me/c/<频道>/<消息>，话题里的消息是 t.me/c/<频道>/<话题>/<消息>
		if len(parts) >= 3 {
			l.Post = lastNumber(parts[2:])
		}
		l.URL = canonical(l)
		return l, true
	}
	if reservedPaths[strings.ToLower(first)] || !usernameRe.MatchString(first) {
		return Link{}, false
	}
	l := Link{Username: first}
	if len(parts) >= 2 {
		l.Post = lastNumber(parts[1:])
	}
	if l.Post == 0 {
		if p, err := strconv.Atoi(u.Query().Get("post")); err == nil && p > 0 {
			l.Post = p
		}
	}
	l.URL = canonical(l)
	return l, true
}

func parseTg(s string) (Link, bool) {
	u, err := url.Parse(s)
	if err != nil {
		return Link{}, false
	}
	q := u.Query()
	post, _ := strconv.Atoi(q.Get("post"))
	if post < 0 {
		post = 0
	}
	switch strings.ToLower(u.Host) {
	case "resolve":
		d := q.Get("domain")
		if !usernameRe.MatchString(d) || reservedPaths[strings.ToLower(d)] {
			return Link{}, false
		}
		l := Link{Username: d, Post: post}
		l.URL = canonical(l)
		return l, true
	case "privatepost":
		id, err := strconv.ParseInt(q.Get("channel"), 10, 64)
		if err != nil || id <= 0 {
			return Link{}, false
		}
		l := Link{Channel: id, Post: post}
		l.URL = canonical(l)
		return l, true
	case "join":
		return inviteLink(q.Get("invite"))
	}
	return Link{}, false
}

func inviteLink(hash string) (Link, bool) {
	hash = strings.TrimSpace(hash)
	if !inviteRe.MatchString(hash) {
		return Link{}, false
	}
	l := Link{Invite: hash}
	l.URL = canonical(l)
	return l, true
}

func canonical(l Link) string {
	switch {
	case l.Invite != "":
		return "https://t.me/+" + l.Invite
	case l.Channel != 0:
		u := "https://t.me/c/" + strconv.FormatInt(l.Channel, 10)
		if l.Post > 0 {
			u += "/" + strconv.Itoa(l.Post)
		}
		return u
	default:
		u := "https://t.me/" + l.Username
		if l.Post > 0 {
			u += "/" + strconv.Itoa(l.Post)
		}
		return u
	}
}

func splitPath(p string) []string {
	var out []string
	for _, s := range strings.Split(p, "/") {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

// lastNumber 返回路径里最后一个数字（消息号）；没有时返回 0。
func lastNumber(parts []string) int {
	for i := len(parts) - 1; i >= 0; i-- {
		if n, err := strconv.Atoi(parts[i]); err == nil && n > 0 {
			return n
		}
	}
	return 0
}
