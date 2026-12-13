package telegram

import (
	"encoding/base64"
	"fmt"
	"mime"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gotd/td/telegram/thumbnail"
	"github.com/gotd/td/tg"

	"pandl/internal/fsutil"
)

// 媒体类型（也是扫描时的分类）
const (
	KindVideo = "video" // 视频
	KindAudio = "audio" // 音频文件（音乐）
	KindVoice = "voice" // 语音消息
	KindRound = "round" // 圆形视频消息
	KindFile  = "file"  // 以文件形式发送的（mkv、zip……）
)

// Kinds 是扫描分类的顺序（界面按这个顺序显示）。
var Kinds = []string{KindVideo, KindAudio, KindVoice, KindRound, KindFile}

var kindFilters = map[string]tg.MessagesFilterClass{
	KindVideo: &tg.InputMessagesFilterVideo{},
	KindAudio: &tg.InputMessagesFilterMusic{},
	KindVoice: &tg.InputMessagesFilterVoice{},
	KindRound: &tg.InputMessagesFilterRoundVideo{},
	KindFile:  &tg.InputMessagesFilterDocument{},
}

// Item 是频道里一个可以下载的文件（一条消息里的视频 / 音频 / 文件）。
type Item struct {
	ID        string `json:"id"`    // 消息号（字符串，界面里当作行的 ID）
	MsgID     int    `json:"msgId"` // 消息号
	Kind      string `json:"kind"`
	Name      string `json:"name"`    // 保存时的文件名
	Title     string `json:"title"`   // 界面里显示的标题（说明文字的第一行，没有就用文件名）
	Caption   string `json:"caption"` // 说明文字（最多 1000 字）
	Size      int64  `json:"size"`
	Duration  int    `json:"duration,omitempty"` // 秒
	Width     int    `json:"width,omitempty"`
	Height    int    `json:"height,omitempty"`
	Mime      string `json:"mime,omitempty"`
	Date      int64  `json:"date"`              // 发布时间（Unix 秒）
	Grouped   string `json:"grouped,omitempty"` // 相册 ID（同一条帖子里的几个文件相同）
	Thumb     string `json:"thumb,omitempty"`   // 缩略图（模糊的小图，JPEG data URI）
	Performer string `json:"performer,omitempty"`
	Song      string `json:"song,omitempty"`
	Views     int    `json:"views,omitempty"`

	doc     *tg.Document
	fileArg string // 文档里的文件名
}

// itemFromMessage 从一条消息里取出可以下载的文件；没有（或是贴纸、图片之类）时返回 nil。
func itemFromMessage(mc tg.MessageClass) *Item {
	msg, ok := mc.(*tg.Message)
	if !ok {
		return nil
	}
	md, ok := msg.Media.(*tg.MessageMediaDocument)
	if !ok {
		return nil
	}
	doc, ok := md.Document.(*tg.Document)
	if !ok {
		return nil
	}
	it := &Item{
		ID:      strconv.Itoa(msg.ID),
		MsgID:   msg.ID,
		Size:    doc.Size,
		Mime:    doc.MimeType,
		Date:    int64(msg.Date),
		Caption: limitRunes(strings.TrimSpace(msg.Message), 1000),
		doc:     doc,
	}
	if g, ok := msg.GetGroupedID(); ok {
		it.Grouped = strconv.FormatInt(g, 10)
	}
	if v, ok := msg.GetViews(); ok {
		it.Views = v
	}
	var isVideo, isRound, isAudio, isVoice, isSticker, isGif bool
	for _, a := range doc.Attributes {
		switch v := a.(type) {
		case *tg.DocumentAttributeFilename:
			it.fileArg = v.FileName
		case *tg.DocumentAttributeVideo:
			isVideo, isRound = true, v.RoundMessage
			it.Duration, it.Width, it.Height = int(v.Duration+0.5), v.W, v.H
		case *tg.DocumentAttributeAudio:
			isAudio, isVoice = true, v.Voice
			if it.Duration == 0 {
				it.Duration = v.Duration
			}
			it.Performer, it.Song = strings.TrimSpace(v.Performer), strings.TrimSpace(v.Title)
		case *tg.DocumentAttributeSticker, *tg.DocumentAttributeCustomEmoji:
			isSticker = true
		case *tg.DocumentAttributeAnimated:
			isGif = true
		}
	}
	if isSticker || isGif {
		return nil // 贴纸、GIF 动图不算
	}
	switch {
	case isRound:
		it.Kind = KindRound
	case isVoice:
		it.Kind = KindVoice
	case isVideo && md.Video:
		it.Kind = KindVideo
	case isAudio && !isVideo:
		it.Kind = KindAudio
	case isVideo && strings.HasPrefix(doc.MimeType, "video/") && it.fileArg == "":
		it.Kind = KindVideo
	default:
		it.Kind = KindFile
	}
	for _, t := range doc.Thumbs {
		if s, ok := t.(*tg.PhotoStrippedSize); ok {
			if jpg, err := thumbnail.Expand(s.Bytes); err == nil {
				it.Thumb = "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(jpg)
			}
			break
		}
	}
	it.Title = displayTitle(it)
	return it
}

var (
	urlRe   = regexp.MustCompile(`https?://\S+`)
	spaceRe = regexp.MustCompile(`\s+`)
	// 没有意义的文件名（手机拍的、Telegram 自动起的）：不用它当标题
	genericNameRe = regexp.MustCompile(`(?i)^(video|audio|voice|file|document|movie|img|vid|mvimg|pxl|dsc|telegram|tg|v|a)[-_ ]?[0-9a-f_\- ]*\.[a-z0-9]{2,5}$`)
)

// captionTitle 取说明文字的第一行有内容的话（去掉链接和多余空格），最多 60 个字。
func captionTitle(caption string) string {
	for _, line := range strings.Split(caption, "\n") {
		line = urlRe.ReplaceAllString(line, "")
		line = strings.TrimSpace(spaceRe.ReplaceAllString(line, " "))
		line = strings.Trim(line, "#@|·-—_=*~ ")
		if utf8.RuneCountInString(line) >= 2 {
			return limitRunes(line, 60)
		}
	}
	return ""
}

func displayTitle(it *Item) string {
	switch it.Kind {
	case KindAudio:
		if it.Song != "" {
			if it.Performer != "" {
				return it.Performer + " - " + it.Song
			}
			return it.Song
		}
	case KindFile:
		if it.fileArg != "" {
			return it.fileArg
		}
	}
	if t := captionTitle(it.Caption); t != "" {
		return t
	}
	if it.fileArg != "" {
		return it.fileArg
	}
	switch it.Kind {
	case KindVoice:
		return "语音 " + time.Unix(it.Date, 0).Format("2006-01-02 15:04")
	case KindRound:
		return "视频消息 " + time.Unix(it.Date, 0).Format("2006-01-02 15:04")
	}
	return "消息 " + it.ID
}

// fileName 算出保存时的文件名：「标题 [消息号].扩展名」。
// 同一个文件每次算出来都一样（界面靠它判断是不是已经下载过）；消息号保证同一频道里不会重名。
// albumCaption 是相册的说明文字（相册里只有一个文件带说明文字时，其它文件也用它当标题）。
func fileName(it *Item, albumCaption, channelTitle string) string {
	ext := extFor(it)
	base := ""
	switch it.Kind {
	case KindAudio:
		if it.fileArg != "" && !genericNameRe.MatchString(it.fileArg) {
			base = strings.TrimSuffix(it.fileArg, filepath.Ext(it.fileArg))
		} else if it.Song != "" {
			base = it.Song
			if it.Performer != "" {
				base = it.Performer + " - " + it.Song
			}
		}
	case KindFile:
		if it.fileArg != "" {
			base = strings.TrimSuffix(it.fileArg, filepath.Ext(it.fileArg))
		}
	}
	if base == "" {
		base = captionTitle(it.Caption)
	}
	if base == "" && albumCaption != "" {
		base = captionTitle(albumCaption)
	}
	if base == "" && it.fileArg != "" && !genericNameRe.MatchString(it.fileArg) {
		base = strings.TrimSuffix(it.fileArg, filepath.Ext(it.fileArg))
	}
	if base == "" {
		base = channelTitle
	}
	base = limitRunes(strings.TrimSpace(base), 80)
	name := fmt.Sprintf("%s [%d]%s", base, it.MsgID, ext)
	return fsutil.SanitizeName(name)
}

// extFor 返回扩展名：优先用文档自己的文件名，否则按 MIME 类型。
func extFor(it *Item) string {
	if e := strings.ToLower(filepath.Ext(it.fileArg)); e != "" && len(e) <= 8 {
		return e
	}
	switch strings.ToLower(it.Mime) {
	case "video/mp4":
		return ".mp4"
	case "video/quicktime":
		return ".mov"
	case "video/x-matroska":
		return ".mkv"
	case "video/webm":
		return ".webm"
	case "audio/mpeg", "audio/mp3":
		return ".mp3"
	case "audio/ogg":
		return ".ogg"
	case "audio/mp4", "audio/m4a", "audio/x-m4a":
		return ".m4a"
	case "audio/flac", "audio/x-flac":
		return ".flac"
	case "audio/wav", "audio/x-wav":
		return ".wav"
	}
	if exts, _ := mime.ExtensionsByType(it.Mime); len(exts) > 0 {
		return exts[0]
	}
	switch it.Kind {
	case KindVideo, KindRound:
		return ".mp4"
	case KindVoice:
		return ".ogg"
	case KindAudio:
		return ".mp3"
	}
	return ""
}

func limitRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:n])) + "…"
}
