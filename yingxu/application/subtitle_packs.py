"""Read-only episode suggestions from the private inbox. Never scan arbitrary paths."""
from collections import defaultdict
from dataclasses import asdict
from pathlib import Path

from ..domain.episode_packs import episode_key, is_season_pack
from ..domain.errors import ProtocolError
from ..domain.matching import check_cancelled
from ..domain.review import path_key


def member_info(identifier, position, index):
    return {'rowIndex': index, 'artifactId': identifier, 'fileIndex': position, 'operation': 'episode'}


def inbox_choices(review, artifacts, stop, *, only=None, restoring=False):
    """Keep suggestions outside the draft and don't pin anything until selected."""
    choices = defaultdict(dict)
    if not review.videos or (only is not None and not episode_key(review.videos[only].name)):
        return choices
    try:
        records = artifacts.list()
    except (OSError, ValueError, KeyError, TypeError):
        # An unavailable cache must not disable local scans.
        return choices
    for record in records:
        check_cancelled(stop)
        if record['status'] != 'ready':
            continue
        association = record['association']
        origin = None if association.get('provider') == 'transfer' else Path(association['video'])
        pack = origin and is_season_pack(record)
        for position, item in enumerate(record['prepared']):
            check_cancelled(stop)
            index = review.episodes.target(item['name'], origin)
            if index is None and not (restoring and pack and review.imported):
                continue
            if only is not None and only != index:
                continue
            if origin and not pack and review.videos[index] != origin:
                continue
            path = artifacts.available_member(record, position)
            if path is None:
                continue
            key = path_key(path)
            previous = review.imported.get(key)
            if previous is not None:
                # 1.2.1 linked the entire archive to one row. Rehome unused
                # members only. Never change a manual or already staged match.
                if (restoring and pack and previous.get('artifactId') == record['id']
                        and not previous.get('operation') and review.owner(path) is None):
                    review.imported[key] = member_info(record['id'], position, index)
            elif index is not None:
                choices[index][path] = member_info(record['id'], position, index)
    return choices


def check_video(ws, video):
    if ws.drafts and ws.fs.fingerprint(video) != ws.drafts.fingerprint(video):
        raise ProtocolError('STALE_REVIEW', '视频文件已变化，请重新扫描。')


def checked_choice(ws, data, index, subtitle_id, stop):
    """Resolve an opaque selection again rather than accepting a renderer path."""
    artifacts = ws.discovery.downloads.artifacts
    path = ws.registered_path(subtitle_id)
    info = inbox_choices(data.review, artifacts, stop, only=index).get(index, {}).get(path)
    if info is None:
        raise ProtocolError('NOT_FOUND', '该集的暂存字幕已变化，请重新选择。')
    record = artifacts.get(info['artifactId'])
    video = data.review.videos[index]
    check_video(ws, video)
    if (str(video) == record['association']['video']
            and asdict(ws.fs.file_mark(video)) != record['association'].get('mark')):
        raise ProtocolError('STALE_REVIEW', '原视频已变化，请重新扫描。')
    if artifacts.available_member(record, info['fileIndex'], verify=True) != path:
        raise ProtocolError('FILE_CHANGED', '暂存字幕已变化，未关联。请重新选择。')
    return path, info


def verify_episodes(ws, review, stop):
    """Before freezing a preview, recheck just the selected download members."""
    if not review.imported:
        return
    records = {}
    for index, row in enumerate(review.rows):
        if row.skipped:
            continue
        for match in row.matches:
            info = review.imported.get(path_key(match.source))
            if not info or info.get('operation') != 'episode':
                continue
            check_cancelled(stop)
            check_video(ws, row.video)
            artifacts = ws.discovery.downloads.artifacts
            identifier = info['artifactId']
            if identifier not in records:
                records[identifier] = artifacts.get(identifier)
            if (info['rowIndex'] != index or
                    artifacts.available_member(records[identifier], info['fileIndex'], verify=True) != match.source):
                raise ProtocolError('FILE_CHANGED', '暂存字幕已变化，未关联。请重新选择。')


def pack_members(review, record, artifacts, stop=None, *, verify=False):
    """Resolve available season members independently, even after an earlier move."""
    origin = Path(record['association']['video'])
    rows = defaultdict(list)
    for position, item in enumerate(record['prepared']):
        check_cancelled(stop)
        index = review.episodes.target(item['name'], origin)
        if index is None:
            continue
        path = artifacts.available_member(record, position, verify=verify)
        if path is not None:
            rows[index].append((path, member_info(record['id'], position, index)))
    return dict(rows)


def season_entries(ws, review, record, members):
    """Cross-root matching is scoped to the verified file's own episode."""
    entries = []
    for index, pairs in members.items():
        video = review.videos[index]
        check_video(ws, video)
        if (str(video) == record['association']['video']
                and asdict(ws.fs.file_mark(video)) != record['association'].get('mark')):
            raise ProtocolError('STALE_REVIEW', '原视频已变化，请重新扫描。')
        for path, info in pairs:
            previous = review.imported.get(path_key(path))
            if previous is None:
                entries.append((path, info))
            elif previous['artifactId'] != record['id'] or previous['rowIndex'] != index:
                raise ProtocolError('STALE_REVIEW', '暂存字幕的关联已变化，请重新扫描。')
    return entries
