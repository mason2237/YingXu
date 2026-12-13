"""Associate checked download copies with a live scan, never commit file changes."""
import hashlib
from pathlib import Path
from ..domain.errors import ProtocolError
from ..domain.matching import episode_identity, episode_conflict, similarity, check_cancelled
from ..domain.subtitle_variants import variant_of
from .reviewing import ReviewData


def inventory(data, offset, limit):
    entries = []
    for index, row in enumerate(data.review.rows[offset:offset+limit], offset):
        tags = [variant_of(m.source) for m in row.matches]
        languages = {t.script if lang=='zh' and t.script else lang for t in tags if not (t.forced or t.commentary or t.ambiguous)
                     for lang in t.languages}
        for track in row.embedded.get('tracks', []) if not row.embedded_ignored else []:
            if not (track.get('forced') or track.get('commentary') or track.get('ambiguous')):
                for lang in track.get('families', []):
                    languages.add({'simplified':'Hans','traditional':'Hant'}.get(track.get('script'),lang) if lang=='zh' else lang)
        entries.append({'name':row.video.name, 'tags':sorted(languages), 'rowId':data.rows[index]['rowId'],
                        'pathId':hashlib.sha256(row.video.as_posix().lower().encode('utf-8')).hexdigest()[:32],
                        'skip':row.skipped,'covered':bool(row.matches or row.uses_embedded)})
    return {'entries':entries, 'offset':offset, 'total':len(data.review.rows)}


def target(rows, path, preferred=None):
    # No ambiguous packs or conflicting releases are assigned by default.
    ep = episode_identity(path.stem)
    if ep and (not ep.complete or len(ep.episodes) != 1):
        return None
    if preferred is not None:
        if not episode_conflict(rows[preferred].video.stem, path.stem):
            return preferred
        return None
    scored=[]
    for i,row in enumerate(rows):
        if row.skipped or row.uses_embedded:
            continue
        if ep and episode_identity(row.video.stem) != ep:
            continue
        score=similarity(row.video,path)
        if score >= .66:
            scored.append((score,i))
    scored.sort(reverse=True)
    if scored and (len(scored)==1 or scored[0][0]-scored[1][0] >= .08):
        return scored[0][1]
    return None


def receive(downloads, params):
    ws=downloads.workspace
    data=ws.require_review(params)
    if not data.review.rows or not params['acknowledged']:
        raise ProtocolError('CONFIRMATION_REQUIRED','请先扫描本地视频，并确认加入候选。')
    if downloads.busy or downloads.discovery.active:
        raise ProtocolError('BUSY','请先结束当前在线字幕操作。')
    preferred=data.index(params['rowId']) if params.get('rowId') else None
    session=ws.session_id
    def work(worker):
        stop=worker.stop.is_set
        source=downloads.artifacts
        records=source.receive_local(params['transferId'],stop)
        try:
            return prepare(source,records,stop)
        except Exception:
            for record in records:
                source.discard(record['id'],[])
            raise
    def prepare(source,records,stop):
        review=data.review.fork()
        entries=[]
        used={meta.get('transferDigest') for meta in review.imported.values()}
        for record in records:
            for path, output in zip(source.prepared(record['id']), record['prepared']):
                check_cancelled(stop)
                key=(output['digest']+'|'+path.name.casefold())
                if key in used:continue
                used.add(key)
                index=target(review.rows,path,preferred if len(record['prepared'])==1 and len(records)==1 else None)
                if index is not None:
                    video=review.rows[index].video
                    if ws.drafts and ws.fs.fingerprint(video)!=ws.drafts.fingerprint(video):
                        raise ProtocolError('STALE_REVIEW','视频文件已变化，请重新扫描。')
                entries.append((path,{'rowIndex':index,'artifactId':record['id'],
                                     'operation':'transfer','transferDigest':key}))
        if not entries:
            raise ProtocolError('ALREADY_IMPORTED','这些字幕已在当前工作台中。')
        assigned=review.add_imports(entries)
        updated=ReviewData(review,data.register,scan_id=data.scan_id,revision=data.revision+1,
                           warnings=data.scan_warnings,recognition=data.recognition)
        draft=ws.draft_capture(updated,stop)
        retained={entry['artifactId'] for _,entry in entries}
        for record in records:
            if record['id'] not in retained:source.discard(record['id'],[])
        return updated,draft,[r for r in records if r['id'] in retained],len(entries),assigned
    def done(result):
        updated,draft,records,count,assigned=result
        if ws.session_id!=session or ws.data is not data:
            raise ProtocolError('STALE_REVIEW','工作台已变化，请重新导入。')
        ws.draft_publish(draft)
        ws.data,ws.revision=updated,updated.revision
        ws.invalidate_preview()
        ws.invalidate_online()
        for record in records:
            downloads.artifacts.update(record['id'],imported=True,message='来自下载中心，已加入工作台候选。')
        ws.emit('review.changed')
        return {'imported':count,'assigned':assigned}
    return ws.launch('transfer_import',work,done,'正在检查下载的字幕与本地视频…')
