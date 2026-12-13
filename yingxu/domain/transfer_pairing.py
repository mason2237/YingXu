"""Narrow automatic policy for downloaded videos. Websites remain interactive."""
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
import re
import unicodedata

from .releases import parse_release
from .subtitle_variants import split_variant

LANGUAGES = ('bilingual', 'zh-Hans', 'zh-Hant', 'en')
TEXT_FORMATS = frozenset({'.srt', '.vtt', '.ass', '.ssa'})
SUBTITLE_FORMATS = TEXT_FORMATS | {'.idx', '.sub', '.sup'}
MAX_CANDIDATES = 12
UNLABELLED = '语言待核对'


def canonical(text):
    return ''.join(c for c in unicodedata.normalize('NFKC', text or '').casefold() if c.isalnum())


@dataclass(frozen=True)
class Identity:
    title: str
    year: int | None
    season: int | None
    episodes: tuple
    special: str
    date: str
    source: str
    edition: tuple
    group: str
    resolution: str
    remux: bool
    complete: bool
    stem: str

    @property
    def key(self):
        return canonical(self.title), self.season, self.episodes, self.date, self.special

    def summary(self):
        parts = [self.title or '片名待核对']
        if self.year:
            parts.append(str(self.year))
        if self.episodes:
            season = f'S{self.season:02d}' if self.season is not None else ''
            parts.append(season + ' · '.join(f'E{e:02d}' for e in self.episodes[:4]))
        version = ' · '.join(filter(None, (self.source, self.resolution, '/'.join(self.edition),
                                           'REMUX' if self.remux else '', self.group)))
        return {'identity': ' · '.join(filter(None, (*parts, self.date, self.special))),
                'title': self.title, 'year': self.year, 'season': self.season,
                'episodes': list(self.episodes[:20]), 'version': version}


@lru_cache(maxsize=8192)
def identify(name):
    name = Path(name).name
    stem = Path(name).stem
    if Path(name).suffix.lower() in SUBTITLE_FORMATS:
        stem = split_variant(stem)[0]
    parsed = parse_release(name)
    resolution = re.search(r'(?i)(?<![a-z0-9])(\d{3,4}[pi]|[48]k)(?![a-z0-9])', stem)
    return Identity(parsed.title or '', parsed.year, parsed.season, tuple(parsed.episodes),
                    parsed.special or '', parsed.air_date or '', parsed.source or '', parsed.edition,
                    parsed.release_group or '', resolution[1].lower() if resolution else '',
                    parsed.remux, parsed.complete, canonical(stem))


def conflict(video, candidate):
    """An explicit episode/season or film-year conflict is never a manual override."""
    return bool((video.season is not None and candidate.season is not None and video.season != candidate.season)
                or (video.episodes and candidate.episodes and video.episodes != candidate.episodes)
                or (video.year and candidate.year and video.year != candidate.year)
                or (video.date and candidate.date and video.date != candidate.date)
                or (video.special or candidate.special) and video.special != candidate.special)


def evidence(video, candidate):
    if conflict(video, candidate):
        return '季集、年份或特别篇不一致'
    if not video.complete or not candidate.complete or len(video.episodes) > 1 or len(candidate.episodes) > 1:
        return '多集或不完整的编号需要核对'
    if not canonical(video.title) or canonical(video.title) != canonical(candidate.title):
        return '片名需要核对'
    if video.episodes:
        if candidate.episodes != video.episodes or video.season is None or candidate.season is None:
            return '季集标记不完整'
    elif video.date:
        if not candidate.date or candidate.episodes:
            return '播出日期需要核对'
    elif not video.year or video.year != candidate.year or candidate.episodes:
        return '缺少可核对的年份或季集'
    if video.year != candidate.year:
        return '年份标记不完整'
    if (video.edition, video.remux) != (candidate.edition, candidate.remux):
        return '剪辑版本不同'
    for a, b in ((video.source, candidate.source), (video.group, candidate.group),
                 (video.resolution, candidate.resolution)):
        if a and b and a.casefold() != b.casefold():
            return '片源或版本不同'
    if video.source and not candidate.source or video.group and not candidate.group:
        return '片源版本需要核对'
    return ''


def language_score(tag, language):
    langs = set(tag.languages)
    if tag.ambiguous or tag.commentary or tag.forced or tag.sdh:
        return 0
    if not langs:
        return 1  # Actual dialogue is checked before making any file.
    if language == 'bilingual':
        return 5 if langs == {'zh', 'en'} else 3 if langs == {'zh'} else 0
    if language == 'en':
        return 5 if langs == {'en'} else 3 if langs == {'zh', 'en'} else 0
    if 'zh' not in langs:
        return 0
    return 5 if tag.script == language[3:] else 2 if not tag.script else 0


def rank(videos, candidates, language):
    """An exact title index bounds large packs. A tie stays undecided."""
    if language not in LANGUAGES:
        raise ValueError('字幕语言无效')
    by_title = defaultdict(list)
    adjacent = {c['key']: Path(c['file']).parent for c in candidates
                if c['kind'] == 'included' and c.get('file')}
    for c in candidates:
        if Path(c['name']).suffix.lower() not in TEXT_FORMATS:
            continue
        ident = identify(c['name'])
        tag = split_variant(Path(c['name']).stem)[1]
        by_title[canonical(ident.title)].append((c, ident, tag))
    identities = [identify(v['name']) for v in videos]
    counts = Counter(i.key for i in identities)
    result = []
    for info, source in zip(identities, videos):
        options = []
        for c, sub, tag in by_title.get(canonical(info.title), ()):
            if conflict(info, sub) or (not info.episodes and sub.episodes):
                continue
            warning = evidence(info, sub)
            lang = language_score(tag, language)
            if not warning and not lang:
                warning = '类型或语言需要核对'
            if not warning and counts[info.key] > 1:
                warning = '本批有多个同名视频'
            # The same entry is never promoted through an arbitrary ordering.
            options.append({'key': c['key'], 'name': c['name'], 'kind': c['kind'],
                            'folder': c.get('folder', '')[-96:], 'language': tag.label if tag.languages else UNLABELLED,
                            'why': warning, 'rank': 0 if warning else lang})
        options.sort(key=lambda o: -o['rank'])
        winner = None
        already_selected = (options and source.get('existing') == [options[0]['name']]
                            and source.get('file') and adjacent.get(options[0]['key']) == Path(source['file']).parent)
        if source.get('existing') and not already_selected:
            why = '已有外置字幕，原文件已保留'
        elif not options:
            why = '同一分享和已验证暂存中没有匹配字幕'
        elif not options[0]['rank']:
            why = options[0]['why']
        elif len(options) > 1 and options[0]['rank'] == options[1]['rank']:
            why = '同名候选不止一份，请选择版本'
        else:
            winner, why = options[0]['key'], ''
        result.append({**info.summary(), 'options': options[:MAX_CANDIDATES], 'total': len(options),
                       'winner': winner, 'why': why})
    return result


def dialogue_language(report, filename, preference, manual):
    """Check text, timestamps and language evidence, independently of filenames."""
    summary = report.summary()
    if (not summary['complete'] or summary['errors'] or not summary['cueCount']
            or report.replacements or any(i.code in {'SUSPECT_ENCODING', 'MISSING_SEPARATOR', 'ZERO_DURATION'}
                                           for i in report.document.issues)):
        raise ValueError('字幕语法、编码或时间轴异常，未写入')
    tag = split_variant(Path(filename).stem)[1]
    zh = latin = total = 0
    for cue in report.document.cues:
        if cue.kind == 'comment':
            continue
        text = re.sub(r'\{[^}]*\}|<[^>]*>', '', cue.text).replace(r'\N', ' ').replace(r'\n', ' ')
        if not text.strip():
            continue
        total += 1
        zh += bool(re.search(r'[\u3400-\u9fff]', text))
        latin += bool(re.search(r'(?i)[a-z]{2,}\W+[a-z]{1,}', text))
    if not total:
        raise ValueError('没有有效字幕正文')
    chinese, english = zh/total >= .3, latin/total >= .3
    bilingual = chinese and english
    if not manual:
        if total < 2:
            raise ValueError('有效对白过少，需要核对')
        if not language_score(tag, preference):
            raise ValueError('字幕语言或用途需要核对')
        if 'zh' in tag.languages and not chinese or 'en' in tag.languages and not english:
            raise ValueError('文件名的语言标注和正文不一致')
        if preference == 'en' and (not english or 'en' not in tag.languages):
            raise ValueError('没有可靠的英语标注与正文')
        if preference.startswith('zh-') and (not chinese or tag.script != preference[3:]):
            raise ValueError('简繁体信息不够明确')
        if preference == 'bilingual' and not chinese:
            raise ValueError('没有检测到足够的中文对白')
    zh_tag = 'zh-' + tag.script if tag.script and chinese else 'zh'
    suffix = (zh_tag+'.en' if bilingual else zh_tag if chinese else 'en' if english and 'en' in tag.languages else 'und')
    return suffix, summary['cueCount']
