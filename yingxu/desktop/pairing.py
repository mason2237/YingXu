"""Private desktop worker for downloaded video sidecars. No network or shell access.

Only the main process prepares this input. UI values are opaque row/choice IDs.
A versioned receipt is flushed before a non-replacing rename, so a lost reply
can be reconciled without guessing ownership from a matching filename.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from uuid import uuid4

from ..adapters.subtitle_artifacts import LocalSubtitleArtifacts
from ..adapters.subtitle_reader import LocalSubtitleReader, read_handle
from ..domain.errors import ProtocolError
from ..domain.subtitle_quality import analyze
from ..domain.transfer_pairing import (MAX_CANDIDATES, SUBTITLE_FORMATS, TEXT_FORMATS, canonical, conflict,
                                        dialogue_language, evidence, identify, rank)
from ..domain.subtitle_variants import split_variant

VIDEO = {'.mkv', '.avi', '.mp4', '.ts', '.mov', '.m4v', '.wmv', '.webm', '.flv'}


def ensure(ok, message):
    if not ok:
        raise ValueError(message)


def contained(root, name):
    root = Path(root)
    p = root / name
    ensure(root.is_absolute() and p.is_relative_to(root) and '..' not in p.parts
           and p.resolve() == p and root.resolve() == root, '目录已变化，未访问重定向路径')
    return p


def video_path(root, item):
    p = contained(root, item['file'])
    ensure(p.suffix.lower() in VIDEO and p.name == item['name'], '视频身份不一致')
    return p


def stamp(stream):
    stat = os.fstat(stream.fileno())
    ensure(stat.st_size > 0, '视频为空')
    return f'{stat.st_dev:x}:{stat.st_ino:x}:{stat.st_size}:{stat.st_mtime_ns}'


def existing(path, directory=None):
    """Never silently add a second variant over an existing user's choice."""
    if directory is None:
        directory = [p.name for p in path.parent.iterdir() if p.suffix.lower() in SUBTITLE_FORMATS]
    base = canonical(path.stem)
    ident = identify(path.name)
    result = []
    for name in directory:
        stem = Path(name).stem
        plain = canonical(split_variant(stem)[0])
        other = identify(name)
        if (base == plain or stem.casefold().startswith(path.stem.casefold()+'.')
                or ident.key == other.key and not conflict(ident, other)):
            result.append(name)
    return sorted(result)[:10]


def inbox_sources(cache):
    if not cache.is_dir():
        return []
    library = LocalSubtitleArtifacts(cache, recover=False)
    values = []
    for folder in cache.iterdir():
        if not re.fullmatch('[0-9a-f]{32}', folder.name):
            continue
        try:
            record = library.get(folder.name)
            if record.get('status') != 'ready':
                continue
            for index, file in enumerate(record['prepared']):
                if file['name'] and Path(file['name']).suffix.lower() in TEXT_FORMATS:
                    values.append({'kind':'cache', 'name':Path(file['name']).name,
                                   'associated':record.get('association',{}).get('video'),
                                   'key':f"cache:{folder.name}:{index}", 'folder':'已验证暂存'})
                if len(values) >= 5000:
                    return values
        except (ValueError, KeyError, TypeError, OSError, ProtocolError):
            continue
    return values


def save_receipt(receipt, value):
    receipt.parent.mkdir(parents=True, exist_ok=True)
    temporary = receipt.with_name(uuid4().hex+'.tmp')
    with temporary.open('x', encoding='utf8') as stream:
        json.dump(value, stream, ensure_ascii=False)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, receipt)


def receipt_path(req, item):
    key = item['key']
    ensure(re.fullmatch('[0-9a-f]{32}', key), '视频标识无效')
    return contained(req['receipts'], key+'.json')


def owned(req, item, video, *, remove=False):
    from ..adapters.windows_files import WindowsFile
    receipt = receipt_path(req, item)
    if not receipt.is_file():
        return None
    with read_handle(receipt) as f:
        ensure(os.fstat(f.fileno()).st_size < 8192, '配对记录异常')
        record = json.loads(f.read().decode('utf8'))
    name = record['name']
    ensure(Path(name).name == name and name.startswith(video.stem+'.') and
           Path(name).suffix.lower() in TEXT_FORMATS and record['video'] == item['file'],
           '配对记录不属于当前视频')
    target = video.with_name(name)
    if not target.exists():
        return None
    with WindowsFile(target, delete=remove) as f:
        try:
            f.expect(record['version'])
        except ProtocolError:
            if remove:
                raise ValueError('配对后字幕已被修改，已保留该文件')
            return None
        if remove:
            f.remove()
            receipt.unlink(missing_ok=True)
        return {'name':name, 'cues':record['cues'], 'digest':record['version']['digest'], 'created':True}


def plan(req):
    videos = []
    listings = {}
    for item in req['videos']:
        path = video_path(req['root'], item)
        with read_handle(path) as stream:
            mark = stamp(stream)
            size = os.fstat(stream.fileno()).st_size
            ensure(item['size'] > 0 and size == item['size'], '视频尚未完整落盘，已停止配对')
            if item.get('mark'):
                ensure(item['mark'] == mark, '视频在下载后已变化，未继续配对')
            if path.parent not in listings:
                listings[path.parent] = [f.name for f in path.parent.iterdir() if f.suffix.lower() in SUBTITLE_FORMATS]
            saved = owned(req, item, path)
            videos.append({'name':path.name, 'key':item['key'], 'file':item['file'], 'size':size,
                           'mark':mark, 'existing':existing(path, listings[path.parent]), 'owned':saved})
    cached = inbox_sources(Path(req['cache']))
    by_video = {}
    candidates = list(req['sources'])
    for entry in cached:
        original = entry.get('associated')
        if original:
            if conflict(identify(Path(original).name), identify(entry['name'])):
                continue
            by_video.setdefault(Path(original), []).append(entry)
        candidates.append(entry)
    plans = rank(videos, candidates, req['language'])
    for video, result in zip(videos, plans):
        # A file like "subtitle.srt" has no release identity. An exact online
        # association makes it available for explicit review, never auto-writes it.
        path = Path(req['root']) / video['file']
        known = {o['key'] for o in result['options']}
        for entry in by_video.get(path, []):
            if entry['key'] in known or len(result['options']) >= MAX_CANDIDATES:
                continue
            why = '来自此视频的在线查找，请核对文件名与版本'
            result['options'].append({k:entry[k] for k in ('kind','key','name','folder')} |
                                     {'why':why,'language':'语言待核对','rank':0})
            if not result['total'] and not video['existing']:
                result['why'] = why
            result['total'] += 1
    return [{**v, **p} for v, p in zip(videos, plans)]


def read_source(req, source):
    expected = None
    if source['kind'] == 'cache':
        _, code, idx = source['key'].split(':')
        library = LocalSubtitleArtifacts(req['cache'], recover=False)
        path, expected = library.prepared_for_quality(code, int(idx))
        ensure(Path(library.get(code)['prepared'][int(idx)]['name']).name == source['name'], '暂存名称已变化')
    elif source['kind'] == 'manual':
        path = Path(source['file'])
        ensure(path.name == source['name'] and path.is_absolute() and path.resolve() == path, '请选择普通本地字幕')
    else:
        root = req['root'] if source['kind'] == 'included' else req['staging']
        path = contained(root, source['file'])
        ensure(path.name == source['name'] and path.stat().st_size == source['size'], '字幕未完整下载')
    ensure(path.suffix.lower() in TEXT_FORMATS, '自动配对支持 SRT、ASS、SSA 和 VTT')
    read = LocalSubtitleReader().read(path)
    ensure(not expected or read.digest == expected, '已验证暂存的内容发生变化')
    return path, read


def verify(req, item, source, manual):
    video = video_path(req['root'], item)
    with read_handle(video) as handle:
        ensure(stamp(handle) == item['mark'], '视频已变化，请重新核对')
        first, second = identify(video.name), identify(source['name'])
        ensure(not conflict(first, second), '季集或年份冲突，不能配给这个视频')
        ensure(second.complete and len(second.episodes) <= 1, '字幕包含多集或不完整编号，需在工作台检查')
        if not manual:
            why = evidence(first, second)
            ensure(not why, why)
        path, read = read_source(req, source)
        ensure(read.text and '\0' not in read.text and
               not re.search(r'(?i)<(?:!doctype|html|body|script|iframe|form)\b', read.text),
               '没有有效字幕正文，可能是网页或编码异常')
        tag, cues = dialogue_language(analyze(read), source['name'], req['language'], manual)
        return {'tag':tag, 'cues':cues, 'digest':read.digest, 'size':read.bytes_read, 'ext':path.suffix.lower()}


def destination(video, proof, manual):
    existing_names = existing(video)
    if existing_names and not manual:
        raise ValueError('已有外置字幕，原文件已保留')
    base = video.stem
    for n in range(1, 100):
        label = '' if n == 1 else f'.alt{n}'
        candidate = video.with_name(f"{base}{label}.{proof['tag']}{proof['ext']}")
        if not candidate.exists() and not candidate.is_symlink():
            return candidate
        if not manual:
            break
    raise ValueError('目标已存在，未覆盖任何文件')


def commit(req, item, source, proof, manual):
    from ..adapters.windows_files import WindowsFile
    video = video_path(req['root'], item)
    with read_handle(video) as handle:
        ensure(stamp(handle) == item['mark'], '视频已变化，未写入字幕')
        previous = owned(req, item, video)
        if previous:
            return previous
        path, read = read_source(req, source)
        ensure(read.digest == proof['digest'] and read.bytes_read == proof['size']
               and path.suffix.lower() == proof['ext'], '字幕文件在检查后发生变化')
        ensure(re.fullmatch(r'(?:zh(?:-Hans|-Hant)?(?:\.en)?|en|und)', proof['tag']), '无效的字幕语言')
        if path.parent == video.parent and path.name in existing(video):
            return {'name':path.name,'cues':proof['cues'],'digest':read.digest,'created':False}
        target = destination(video, proof, manual)
        temp = target.with_name('.yx-'+uuid4().hex+'.tmp')
        receipt = receipt_path(req, item)
        with WindowsFile(path) as reader:
            expected = reader.version()
            ensure(expected['digest'] == proof['digest'], '字幕内容与校验结果不符')
            with WindowsFile(temp, create=True) as writer:
                published = False
                try:
                    version = writer.copy_from(reader, expected)
                    ensure(stamp(handle) == item['mark'], '视频在写入前发生变化')
                    save_receipt(receipt, {'video':item['file'], 'name':target.name,
                                           'version':version, 'cues':proof['cues']})
                    if not manual:
                        ensure(not existing(video), '已有字幕，未替换现有文件')
                    writer.rename(target)
                    published = True
                finally:
                    if not published and temp.exists():
                        writer.remove()
        return {'name':target.name, 'cues':proof['cues'], 'digest':proof['digest'], 'created':True}


def process(req):
    if req['action'] == 'plan':
        return plan(req)
    results = []
    for job in req['jobs']:
        row = job['row']
        try:
            if req['action'] == 'undo':
                video = video_path(req['root'], row)
                with read_handle(video) as handle:
                    ensure(stamp(handle) == row['mark'], '视频发生变化，已保留配对字幕')
                    value = owned(req, row, video, remove=True)
                    ensure(value, '生成的字幕已移动，未修改其他文件')
            elif req['action'] == 'verify':
                value = verify(req, row, job['source'], job['manual'])
            elif req['action'] == 'commit':
                value = commit(req, row, job['source'], job['proof'], job['manual'])
            else:
                raise ValueError('无法识别的配对动作')
            results.append({'key':row['key'], 'data':value})
        except (OSError, ProtocolError, ValueError, TypeError, KeyError) as exc:
            results.append({'key':row['key'], **failure(exc)})
    return results


def failure(exc):
    if isinstance(exc, FileExistsError):
        return {'error':'目标已存在，未覆盖任何文件'}
    if isinstance(exc, OSError) or getattr(exc, 'code', '') == 'FILE_IN_USE':
        return {'error':'文件暂时不可用，请检查占用和目录权限', 'transient':True}
    if isinstance(exc, (ProtocolError, ValueError)):
        return {'error':str(exc)[:140]}
    return {'error':'无法核对配对记录，请检查文件'}


def main():
    try:
        raw = sys.stdin.buffer.read(32*1024*1024+1)
        ensure(len(raw) <= 32*1024*1024, '本次字幕候选过多，请分批处理')
        request = json.loads(raw.decode('utf8'))
        result = {'result':process(request)}
    except (OSError, ValueError, ProtocolError, KeyError, TypeError) as exc:
        result = failure(exc)
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode('utf8'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
