package telegram

import (
	"context"
	"errors"
	"net"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
)

func TestParseLink(t *testing.T) {
	cases := []struct {
		in   string
		ok   bool
		want Link
	}{
		{"https://t.me/zsygr222", true, Link{Username: "zsygr222", URL: "https://t.me/zsygr222"}},
		{"https://t.me/zsygr222/3894", true, Link{Username: "zsygr222", Post: 3894, URL: "https://t.me/zsygr222/3894"}},
		{"t.me/s/durov/123", true, Link{Username: "durov", Post: 123, URL: "https://t.me/durov/123"}},
		{"https://telegram.me/durov?single", true, Link{Username: "durov", URL: "https://t.me/durov"}},
		{"https://t.me/durov/123?comment=5", true, Link{Username: "durov", Post: 123, URL: "https://t.me/durov/123"}},
		{"https://t.me/c/1234567890/55", true, Link{Channel: 1234567890, Post: 55, URL: "https://t.me/c/1234567890/55"}},
		{"https://t.me/c/1234567890/7/55", true, Link{Channel: 1234567890, Post: 55, URL: "https://t.me/c/1234567890/55"}},
		{"https://t.me/+AbCdEfGhIjKl", true, Link{Invite: "AbCdEfGhIjKl", URL: "https://t.me/+AbCdEfGhIjKl"}},
		{"https://t.me/joinchat/AbCdEfGhIjKl", true, Link{Invite: "AbCdEfGhIjKl", URL: "https://t.me/+AbCdEfGhIjKl"}},
		{"tg://resolve?domain=durov&post=9", true, Link{Username: "durov", Post: 9, URL: "https://t.me/durov/9"}},
		{"tg://privatepost?channel=42&post=3", true, Link{Channel: 42, Post: 3, URL: "https://t.me/c/42/3"}},
		{"https://t.me/addstickers/abc", false, Link{}},
		{"https://t.me/share/url?url=x", false, Link{}},
		{"https://t.me/", false, Link{}},
		{"https://example.com/t.me/durov", false, Link{}},
	}
	for _, c := range cases {
		got, ok := ParseLink(c.in)
		if ok != c.ok || (ok && got != c.want) {
			t.Errorf("ParseLink(%q) = %+v, %v; want %+v, %v", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestFindLinks(t *testing.T) {
	text := "看这个频道：https://t.me/zsygr222（51w订阅），还有 t.me/zsygr222/3894，重复 https://t.me/zsygr222 不算"
	links := FindLinks(text)
	if len(links) != 2 || links[0].Post != 0 || links[1].Post != 3894 {
		t.Fatalf("FindLinks = %+v", links)
	}
	if HasLink("https://www.youtube.com/watch?v=x") {
		t.Fatal("YouTube 链接不应该算 Telegram 链接")
	}
}

func TestPartLimit(t *testing.T) {
	for _, pos := range []int64{0, 4096, 12288, 65536, 524288, 1<<20 - 4096, 1<<20 + 12288, 37 << 20} {
		l := int64(partLimit(pos))
		if l%partAlign != 0 || partMax%l != 0 || l > partMax {
			t.Fatalf("pos %d: limit %d 不合规", pos, l)
		}
		if pos/partMax != (pos+l-1)/partMax {
			t.Fatalf("pos %d: limit %d 跨过了 1MB 边界", pos, l)
		}
	}
	if partLimit(0) != partMax || partLimit(5<<20) != partMax {
		t.Fatal("对齐的位置应该一次读 1MB")
	}
}

func TestItemAndFileName(t *testing.T) {
	doc := &tg.Document{ID: 1, AccessHash: 2, MimeType: "video/mp4", Size: 1000, DCID: 5,
		Attributes: []tg.DocumentAttributeClass{&tg.DocumentAttributeVideo{Duration: 61.4, W: 1280, H: 720}}}
	msg := &tg.Message{ID: 3894, Date: 1700000000, Message: "第 12 期：周末合集 https://t.me/x\n#标签",
		Media: &tg.MessageMediaDocument{Document: doc, Video: true}}
	it := itemFromMessage(msg)
	if it == nil || it.Kind != KindVideo || it.Duration != 61 || it.Width != 1280 {
		t.Fatalf("item = %+v", it)
	}
	if it.Title != "第 12 期：周末合集" {
		t.Fatalf("title = %q", it.Title)
	}
	if name := fileName(it, "", "频道"); name != "第 12 期：周末合集 [3894].mp4" {
		t.Fatalf("name = %q", name)
	}
	// 相册里没有说明文字的那个文件用相册的说明文字
	it2 := itemFromMessage(&tg.Message{ID: 3895, Media: &tg.MessageMediaDocument{Document: doc, Video: true}})
	if name := fileName(it2, "相册标题", "频道"); name != "相册标题 [3895].mp4" {
		t.Fatalf("album name = %q", name)
	}
	// 什么都没有时用频道名
	if name := fileName(it2, "", "某频道"); name != "某频道 [3895].mp4" {
		t.Fatalf("fallback name = %q", name)
	}
	// 音乐用歌手 - 歌名
	audio := &tg.Document{ID: 3, MimeType: "audio/mpeg", Attributes: []tg.DocumentAttributeClass{
		&tg.DocumentAttributeAudio{Duration: 200, Performer: "歌手", Title: "歌名"}}}
	ia := itemFromMessage(&tg.Message{ID: 7, Media: &tg.MessageMediaDocument{Document: audio}})
	if ia.Kind != KindAudio || fileName(ia, "", "c") != "歌手 - 歌名 [7].mp3" {
		t.Fatalf("audio = %+v %q", ia, fileName(ia, "", "c"))
	}
	// 贴纸不算
	st := &tg.Document{Attributes: []tg.DocumentAttributeClass{&tg.DocumentAttributeSticker{}}}
	if itemFromMessage(&tg.Message{ID: 8, Media: &tg.MessageMediaDocument{Document: st}}) != nil {
		t.Fatal("贴纸不应该算文件")
	}
	// 以文件形式发的 mkv
	mkv := &tg.Document{MimeType: "video/x-matroska", Attributes: []tg.DocumentAttributeClass{
		&tg.DocumentAttributeFilename{FileName: "Movie.2024.1080p.mkv"}}}
	im := itemFromMessage(&tg.Message{ID: 9, Media: &tg.MessageMediaDocument{Document: mkv}})
	if im.Kind != KindFile || fileName(im, "", "c") != "Movie.2024.1080p [9].mkv" {
		t.Fatalf("mkv = %+v %q", im, fileName(im, "", "c"))
	}
}

func TestMaskAndNormalizePhone(t *testing.T) {
	if got := maskPhone("8613812345678"); got != "+86138****5678" {
		t.Fatalf("mask = %q", got)
	}
	if got := normalizePhone("138 1234 5678"); got != "+8613812345678" {
		t.Fatalf("normalize = %q", got)
	}
	if got := normalizePhone("+1 (415) 555-0100"); got != "+14155550100" {
		t.Fatalf("normalize = %q", got)
	}
	if got := normalizePhone("0044 20 1234 5678"); !strings.HasPrefix(got, "+44") {
		t.Fatalf("normalize = %q", got)
	}
}

func TestDialerFor(t *testing.T) {
	for _, p := range []string{"", "127.0.0.1:7890", "http://127.0.0.1:7890", "socks5://127.0.0.1:1080", "socks5://u:p@h:1"} {
		if _, err := dialerFor(p); err != nil {
			t.Fatalf("dialerFor(%q): %v", p, err)
		}
	}
	if _, err := dialerFor("ftp://x:1"); err == nil {
		t.Fatal("ftp 代理应该报错")
	}
}

func TestIPv4Only(t *testing.T) {
	var got []string
	d := ipv4Only(func(_ context.Context, network, addr string) (net.Conn, error) {
		got = append(got, network+" "+addr)
		return nil, errors.New("测试")
	})
	if _, err := d(context.Background(), "tcp", "[2001:b28:f23d:f001::a]:443"); !errors.Is(err, errNoIPv6) {
		t.Fatalf("IPv6 地址应该直接跳过，得到 %v", err)
	}
	_, _ = d(context.Background(), "tcp", "149.154.167.50:443")
	if len(got) != 1 || got[0] != "tcp4 149.154.167.50:443" {
		t.Fatalf("IPv4 地址应该照常连接（tcp4），得到 %v", got)
	}
}
