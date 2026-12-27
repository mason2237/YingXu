"""Subtitle download/import orchestration. No browser, network or file API here."""
from dataclasses import asdict
from pathlib import Path

from ..domain.errors import ProtocolError
from ..domain.episode_packs import is_season_pack
from ..domain.matching import episode_conflict
from ..domain.review import path_key
from ..domain.releases import parse_release
from ..domain.models import SubtitlePhase, WorkflowError
from ..ports.subtitle_artifacts import SubtitleArtifacts
from .reviewing import ReviewData, episode
from .subtitle_packs import pack_members, season_entries


class Downloads:
    def __init__(self, workspace, discovery, artifacts: SubtitleArtifacts, send):
        self.workspace, self.discovery, self.artifacts, self.send = workspace, discovery, artifacts, send
        self.quality_jobs = {}
        self.queue = []
        self.armed = None
        self.receiving = None
        self.current = None
        self.paused = []
        self.maintenance_checked = False

    @property
    def busy(self):
        return bool(self.queue or self.armed or self.current or self.receiving)

    def protected(self):
        values=self.workspace.execution.journal.referenced_paths()
        if self.workspace.data: values+=list(self.workspace.data.review.subtitles)
        if self.workspace.drafts:
            saved=self.workspace.drafts.store.load('workspace')
            if saved:values += [item['path'] for item in saved['files']]
        return values

    def maintain_idle(self):
        if self.maintenance_checked or self.workspace.busy or self.queue or self.armed or self.current or self.receiving:return
        self.maintenance_checked=True
        if self.artifacts.maintenance_due():
            protected=self.protected()
            self.workspace.launch('cache_cleanup',lambda worker:self.artifacts.maintain(protected,worker.stop.is_set),
                lambda result:result,'正在释放超过 30 天且无引用的导入缓存…')

    def invalidate(self):
        self.queue.clear()
        self.paused.clear()
        self.armed = None
        self.send({'type': 'browser.disarm'})
        if self.receiving:
            self.artifacts.update(self.receiving, status='interrupted', message='页面已关闭或变化；暂存内容未导入。')
            self.receiving = None
        if self.current and self.workspace.worker:
            self.workspace.worker.stop.set()

    def confirm(self, params):
        self.workspace.require_idle()
        if params['acknowledged'] is not True:
            raise ProtocolError('CONFIRMATION_REQUIRED', '请先确认候选再下载。')
        if self.busy or self.discovery.active:
            raise ProtocolError('BUSY', '请先完成或取消当前下载队列。')
        ids = params.get('taskIds') or [params['taskId']]
        if len(set(ids)) != len(ids) or not 1 <= len(ids) <= 20:
            raise ProtocolError('INVALID_REQUEST', '每批最多确认 20 份不同字幕。')
        tasks = [self.discovery.get(identifier)[0] for identifier in ids]
        if any(self.discovery.entries[t.task_id]['provider'] in self.discovery.disabled for t in tasks):
            raise ProtocolError('PROVIDER_STOPPED','来源已暂停，请先恢复来源或取消本次任务。')
        candidate_id = params.get('candidateId')
        if candidate_id:
            task, = tasks
            if task.phase == SubtitlePhase.CANCELLED and candidate_id == task.data.get('selected_candidate_id'):
                self.discovery.command(task, 'resume_download', {'acknowledged': True})
                self.queue.append(task.task_id)
                self.advance()
                return {'queued': 1}
            task = self.discovery.command(task, 'select', {'candidate_id': candidate_id})
            tasks = [task]
        if any(task.phase != SubtitlePhase.SELECTED for task in tasks):
            raise ProtocolError('INVALID_TRANSITION', '请为每个视频明确选择候选；未选择项不会下载。')
        for task in tasks:
            self.discovery.command(task, 'confirm_download', {'acknowledged': True})
            self.queue.append(task.task_id)
        self.advance()
        return {'queued': len(ids)}

    def advance(self):
        if self.armed or self.receiving or self.current or self.workspace.busy: return
        while self.queue:
            identifier = self.queue.pop(0)
            try:
                task, entry = self.discovery.get(identifier)
                if entry['provider'] in self.discovery.disabled:
                    if task.phase==SubtitlePhase.DOWNLOADING:self.discovery.command(task,'interrupt',{'reason':'来源已暂停，下载等待明确继续。'},internal=True)
                    self.paused.append(identifier);continue
                if task.phase != SubtitlePhase.DOWNLOADING:
                    continue
                candidate_id = task.data['selected_candidate_id']
                retained = next((record for record in self.artifacts.list()
                    if record['association']['taskId'] == identifier
                    and record['association'].get('candidateId') == candidate_id
                    and not record['imported'] and record['status'] == 'ready'), None)
                if retained:
                    self.start(retained['id'], task, ready=True)
                    return
                row = next(row for row in entry['candidates'] if row['candidateId'] == candidate_id)
                self.armed = (identifier, task.active_effect_id, self.discovery.generation)
                self.discovery.persist()
                self.send({'type': 'browser.arm', 'taskId': identifier, 'effectId': task.active_effect_id,
                           'generation': self.discovery.generation, 'url': self.discovery.provider.url(row, entry['provider']),
                           'hosts': self.discovery.provider.plan(entry['query'], entry['provider'])['hosts'],
                           'downloadScript':self.discovery.provider.download(row,entry['provider'])})
                return
            except (ProtocolError, StopIteration):
                continue
        self.armed = None
        self.discovery.persist()

    def cancel(self, identifier):
        self.queue = [value for value in self.queue if value != identifier]
        self.paused = [value for value in self.paused if value != identifier]
        if self.armed and self.armed[0] == identifier:
            self.armed = None
            self.send({'type': 'browser.disarm'})
            if self.receiving:
                self.artifacts.update(self.receiving, status='interrupted', message='下载已取消；没有导入。')
                self.receiving = None
            self.advance()
        if self.current and self.current[1] == identifier and self.workspace.worker:
            self.workspace.worker.stop.set()

    def browser_failed(self, frame):
        if self.armed != (frame['taskId'], frame['effectId'], frame['generation']):
            return False
        task = self.discovery.workflow.get_task(frame['taskId'])
        self.discovery.command(task, 'interrupt', {'reason': frame['message'][:200]}, internal=True)
        self.armed = None
        if self.receiving:
            self.artifacts.update(self.receiving, status='interrupted', message=frame['message'][:200])
            self.receiving = None
        self.advance()
        self.workspace.emit('online.changed')
        return True

    def offer(self, frame):
        ticket = (frame['taskId'], frame['effectId'], frame['generation'])
        if ticket != self.armed or self.receiving or self.current:
            return False
        self.workspace.require_idle()
        task, entry = self.discovery.get(frame['taskId'])
        if task.phase != SubtitlePhase.DOWNLOADING or task.active_effect_id != frame['effectId']:
            return False
        data = self.workspace.data
        video = data.review.rows[data.index(entry['rowId'])].video
        association = {'taskId': task.task_id, 'candidateId': task.data['selected_candidate_id'],
                       'provider': entry['provider'], 'video': str(video),
                       'mark': asdict(self.workspace.fs.file_mark(video)), 'language': self.discovery.language}
        record = self.artifacts.reserve(frame, association)
        if record.get('browserTransfer', record['blob']):
            self.receiving = record['id']
            self.send({'type': 'browser.accept', 'offerId': frame['offerId'], 'artifactId': record['id'],
                       'path': str(self.artifacts.path(record['id']))})
        else:
            self.armed = None
            self.start(record['id'], task, headers=frame.get('headers'))
        self.workspace.emit('online.changed')
        return True

    def browser_result(self, frame):
        identifier = frame['artifactId']
        if identifier != self.receiving or not self.armed:
            return False
        task = self.discovery.workflow.get_task(self.armed[0])
        if task.active_effect_id != self.armed[1] or task.phase != SubtitlePhase.DOWNLOADING:
            return False
        self.receiving, self.armed = None, None
        if frame['status'] != 'completed':
            self.artifacts.update(identifier, status='interrupted', message='网站下载未完成，请重新下载。')
            self.discovery.command(task, 'interrupt', {'reason': '网站下载未完成，请重新下载。'}, internal=True)
            self.advance()
            self.workspace.emit('online.changed')
        else:
            self.start(identifier, task, browser_transfer=True)
        return True

    def start(self, identifier, task, *, headers=None, browser_transfer=False, ready=False, cache_only=False):
        workspace = self.workspace
        self.current = (identifier, task.task_id, task.active_effect_id)
        ticket = self.current
        def work(worker):
            try:
                if ready:
                    return self.artifacts.prepared(identifier),None
                if cache_only:
                    return self.artifacts.recheck(identifier, worker.stop.is_set), None
                if not browser_transfer:
                    self.artifacts.transfer(identifier, worker.stop.is_set, worker.report, headers)
                return self.artifacts.prepare(identifier, worker.stop.is_set), None
            except Exception as error:
                self.artifacts.update(identifier, status='interrupted', message=str(error)[:200])
                return None, str(error)[:200]
        def complete(result):
            self.current = None
            latest = self.discovery.workflow.get_task(task.task_id)
            if latest.phase == SubtitlePhase.DOWNLOADING and latest.active_effect_id == ticket[2]:
                if result[1]:
                    self.discovery.command(latest, 'interrupt', {'reason': result[1]}, internal=True)
                else:
                    for action in ('downloaded', 'verified', 'prepared'):
                        latest = self.discovery.command(latest, action, {'artifact_id': identifier}, internal=True)
                    if cache_only and task.task_id in self.paused:
                        self.paused.remove(task.task_id)
                        self.discovery.persist()
                    self.send({'type':'transfer.subtitleReady', 'taskId':task.task_id, 'artifactId':identifier})
            workspace.emit('online.changed')
            # The next browser navigation is safe while the completed worker unwinds.
            return {'artifactId': identifier, 'ready': not result[1], 'message': result[1] or '已准备好，等待导入审阅。'}
        note = '正在本地重新检查字幕缓存…' if cache_only else '正在下载并检查字幕内容…'
        return workspace.launch('download', work, complete, note, publish_cancelled=True)

    def can_recheck(self, record):
        if (record['status'] != 'interrupted' or record['imported'] or not record.get('digest')
                or record['association'].get('provider') == 'transfer'):
            return False
        association = record['association']
        if not association.get('taskId'):
            return False
        try:
            task = self.discovery.workflow.get_task(association['taskId'])
        except WorkflowError:
            return False
        return (task.phase == SubtitlePhase.INTERRUPTED and bool(association.get('candidateId'))
                and task.data.get('selected_candidate_id') == association['candidateId'])

    def dispatch(self, action, params):
        if action=='online.qualityFiles':
            record=self.artifacts.get(params['artifactId'])
            if record['status']!='ready':raise ProtocolError('NOT_READY','该下载尚未准备好。')
            offset,limit=params.get('offset',0),params.get('limit',10)
            values=record['prepared']
            return {'entries':[{'fileIndex':index,'name':value['name'],'quality':value.get('quality',{'status':'unchecked'}),
                                'available':self.artifacts.available_member(record,index) is not None}
                for index,value in enumerate(values[offset:offset+limit],offset)],'total':len(values),'offset':offset}
        if action=='online.qualityResult':
            context=self.quality_jobs.get(params['jobId'])
            if context!=(params['artifactId'],self.workspace.session_id):
                raise ProtocolError('STALE_REPORT','检查任务已过期。')
            if params['jobId'] in self.workspace.results:
                return {'status':'completed','report':self.workspace.results[params['jobId']]}
            job=self.workspace.job
            if not job or job['jobId']!=params['jobId']:raise ProtocolError('STALE_REPORT','检查结果已过期，请重新检查。')
            return {'status':job['status'],'message':(job.get('error') or {}).get('message') or job['message']}
        if action in {'online.quality','online.qualityPage'}:
            self.workspace.require_idle()
            quality=self.workspace.quality
            if quality is None:raise ProtocolError('UNAVAILABLE','字幕检查组件未配置。')
            identifier=params['artifactId'];file_index=params['fileIndex'];session=self.workspace.session_id
            scope=('online',session,identifier,file_index)
            if action=='online.qualityPage':
                return quality.page(params['reportId'],scope,params.get('qualitySection','issues'),params.get('offset',0),params.get('limit',10))
            record=self.artifacts.get(identifier)
            if record['status']!='ready' or not 0<=file_index<len(record['prepared']):
                raise ProtocolError('NOT_FOUND','字幕不属于当前下载的已验证文件。')
            def work_quality(worker):
                path,expected_digest=self.artifacts.prepared_for_quality(identifier,file_index)
                snapshot=quality.inspect(path,scope,encoding=params.get('encoding','auto'),
                    max_cps=params.get('maxCps',40),should_stop=worker.stop.is_set)
                if snapshot.report.digest!=expected_digest:
                    raise ProtocolError('FILE_CHANGED','字幕内容已变化，请重新下载后检查。')
                return snapshot
            def complete_quality(snapshot):
                if self.workspace.session_id!=session:raise ProtocolError('STALE_REPORT','页面已变化，检查结果未采用。')
                return quality.accept(snapshot)
            job=self.workspace.launch('quality',work_quality,complete_quality,'正在只读检查下载字幕…')
            self.quality_jobs[job['jobId']]=(identifier,session)
            while len(self.quality_jobs)>8:self.quality_jobs.pop(next(iter(self.quality_jobs)))
            return job
        if action == 'online.download':
            return self.confirm(params)
        if action == 'online.resumeQueue':
            if params['acknowledged'] is not True:
                raise ProtocolError('CONFIRMATION_REQUIRED','继续队列需要重新确认。')
            ids = list(self.paused)
            if not ids: raise ProtocolError('NOT_FOUND','没有等待继续的下载队列。')
            if self.queue or self.armed or self.current or self.receiving:
                raise ProtocolError('BUSY','已有下载任务。')
            self.workspace.require_idle()
            for identifier in ids:
                task,_entry = self.discovery.get(identifier)
                if task.phase in {SubtitlePhase.INTERRUPTED,SubtitlePhase.FAILED,SubtitlePhase.CANCELLED}:
                    self.discovery.command(task,'resume_download',{'acknowledged':True})
                    self.queue.append(identifier)
                elif task.phase == SubtitlePhase.DOWNLOADING:
                    self.queue.append(identifier)
            self.paused.clear();self.discovery.persist();self.advance()
            return {'queued':len(self.queue)+(1 if self.armed else 0)}
        if action == 'online.downloads':
            rows = self.artifacts.list()
            data = self.workspace.data
            offset, limit = params.get('offset', 0), params.get('limit', 10)
            targets = {str(row.video): i for i,row in enumerate(data.review.rows)} if data else {}
            values = [self.download_info(row, data, targets, params.get('rowId')) for row in rows[offset:offset+limit]]
            return {'rows': values, 'total': len(rows), 'offset': offset}
        self.workspace.require_idle()
        if params.get('acknowledged') is not True:
            raise ProtocolError('CONFIRMATION_REQUIRED', '此操作需要明确确认。')
        if action == 'online.retryDownload':
            if self.busy or self.discovery.active:
                raise ProtocolError('BUSY', '已有下载任务。')
            record = self.artifacts.get(params['artifactId'])
            if record['status'] != 'interrupted' or record['imported']:
                raise ProtocolError('INVALID_TRANSITION', '这份下载不需要重试。')
            if params.get('cacheOnly'):
                if not self.can_recheck(record):
                    raise ProtocolError('INVALID_TRANSITION', '没有可重新检查的完整下载，请核对所选字幕。')
                task = self.discovery.workflow.get_task(record['association']['taskId'])
                task = self.discovery.command(task, 'resume_download', {'acknowledged': True})
                return self.start(record['id'], task, cache_only=True)
            if record.get('browserTransfer', record['blob']):
                return self.reject_blob()
            task = self.discovery.workflow.get_task(record['association']['taskId'])
            task = self.discovery.command(task, 'resume_download', {'acknowledged': True})
            return self.start(record['id'], task)
        if action == 'online.discardDownload':
            return self.artifacts.discard(params['artifactId'], self.protected())
        if action == 'online.compactDownload':
            protected=self.protected()
            return self.workspace.launch('cache_cleanup',lambda worker:self.artifacts.compact(params['artifactId'],protected,worker.stop.is_set),
                lambda result:result,'正在释放可回收缓存，保留恢复与撤销所需文件…')
        if action == 'online.import':
            return self.import_ready(params)
        if action == 'online.match':
            return self.match_download(params)
        raise ProtocolError('ACTION_UNAVAILABLE', '此下载操作未开放。')

    def download_info(self, record, data, targets, selected):
        origin = record['association']['video']
        online = record['association'].get('provider') != 'transfer'
        target = targets.get(origin) if online else None
        pack = online and record['status'] == 'ready' and is_season_pack(record)
        members = {}
        if pack and data:
            members = pack_members(data.review, record, self.artifacts)
            requested = data.by_id.get(selected)
            if requested in members:
                target = requested
            elif target not in members:
                target = next(iter(members), None)
        return {'artifactId': record['id'], 'name': record['filename'],
                'videoName': data.review.videos[target].name if target is not None else Path(origin).name,
                'target': {'scanId': data.scan_id, 'revision': data.revision, 'rowId': data.rows[target]['rowId']}
                          if target is not None else None,
                'seasonPack': pack, 'episodeCount': len(members),
                'episodes': sorted(episode(data.review.videos[i]) for i in members)[:5],
                'status': record['status'], 'message': record['message'], 'imported': record['imported'],
                'canRecheck': self.can_recheck(record),
                'canResume': online and not record.get('browserTransfer', record['blob']) and record['status'] == 'interrupted',
                'fileCount': len(record['prepared'])}

    def match_download(self, params):
        """An explicit click selects a pending external subtitle, never a file operation."""
        ws = self.workspace
        data = ws.require_review(params)
        index = data.index(params['rowId'])
        if self.busy or self.discovery.active:
            raise ProtocolError('BUSY', '请先完成或取消正在进行的查找和下载。')
        if 'taskId' in params and self.discovery.get(params['taskId'])[1]['rowId'] != params['rowId']:
            raise ProtocolError('STALE_REVIEW', '当前视频已切换，请重新选择这部影片的字幕。')
        identifier = params['artifactId']
        generation, session = self.discovery.generation, ws.session_id
        video = data.review.rows[index].video

        def original(review, record):
            association = record['association']
            if (association.get('provider') == 'transfer' or str(video) != association['video']
                    or asdict(ws.fs.file_mark(video)) != association.get('mark')):
                raise ProtocolError('STALE_REVIEW', '原视频已变化或不是本次选择的影片，请重新扫描。')
            paths = self.artifacts.prepared(identifier)
            if not paths:
                raise ProtocolError('NOT_READY', '压缩包中没有可用的字幕。')
            row = review.rows[index]
            new_entries = []
            for path in paths:
                previous = review.imported.get(path_key(path))
                if previous is None:
                    new_entries.append((path, {'rowIndex':index, 'artifactId':identifier}))
                elif previous.get('rowIndex') != index or previous.get('artifactId') != identifier:
                    raise ProtocolError('STALE_REVIEW', '暂存记录与当前影片不一致，请重新核对。')
            if new_entries:
                review.add_imports(new_entries, suggest=False)
            # Never overwrite a different association, choose between editions,
            # or silently accept a conflicting episode on the user's behalf.
            if len(paths) == 1 and not row.matches:
                path = paths[0]
                if review.owner(path) is not None:
                    raise ProtocolError('ALREADY_ASSIGNED','这份字幕已关联其他视频，请先核对原关联。')
                left, right = parse_release(video.name), parse_release(path.name)
                if (episode_conflict(video.stem,path.stem) or
                        any(getattr(left,k) and getattr(right,k) and getattr(left,k)!=getattr(right,k)
                            for k in ('year','season','episodes','air_date'))):
                    raise ProtocolError('MISMATCH','字幕的年份或季集与视频冲突，未关联。请核对影片或选择其他字幕。')
                review.assign(index,path)
            assigned = any(match.source in paths for match in row.matches)
            return {'choose': len(paths)>1 or not assigned, 'fileCount': len(paths)}

        def work(worker):
            record = self.artifacts.get(identifier)
            review = data.review.fork()
            if record['association'].get('provider') != 'transfer' and is_season_pack(record):
                members = pack_members(review, record, self.artifacts, worker.stop.is_set, verify=True)
                if index not in members:
                    raise ProtocolError('MISMATCH', '暂存包中没有可核对的本集字幕，请重新选择。')
                entries = season_entries(ws, review, record, members)
                assigned = review.add_imports(entries) if entries else 0
                paths = [p for p,_ in members[index]]
                # A season action never replaces an existing selection or an embedded track.
                current = any(m.source in paths for m in review.rows[index].matches)
                result = {'choose': not current and (not assigned or len(paths) > 1),
                          'episodeCount': len(members), 'assigned': assigned,
                          'fileCount': sum(map(len, members.values()))}
            else:
                result = original(review, record)
            updated = ReviewData(review, data.register, scan_id=data.scan_id, revision=data.revision+1,
                                 warnings=data.scan_warnings, recognition=data.recognition)
            return updated, ws.draft_capture(updated,worker.stop.is_set), result

        def complete(value):
            updated, draft, result = value
            if ws.data is not data or self.discovery.generation != generation or ws.session_id != session:
                raise ProtocolError('STALE_REVIEW','工作台已变化，暂存字幕保留。')
            ws.draft_publish(draft)
            self.artifacts.update(identifier, imported=True, message='已加入工作台，确认整理后才会写入。')
            ws.invalidate_preview()
            ws.data,ws.revision = updated,updated.revision
            self.discovery.invalidate()
            ws.emit('review.changed')
            return {'rowId':params['rowId'], 'artifactId':identifier, 'scanId':updated.scan_id,
                    'revision':updated.revision, **result}
        return ws.launch('match_download',work,complete,'正在核对下载的字幕和原视频…')

    @staticmethod
    def reject_blob():
        raise ProtocolError('MANUAL_REQUIRED', '请返回候选结果重新下载这份字幕。')

    def import_ready(self, params):
        data = self.workspace.data
        if not data:
            raise ProtocolError('STALE_REVIEW', '请先扫描原视频目录，再导入暂存字幕。')
        identifiers = params['artifactIds']
        if not 1 <= len(identifiers) <= 20 or len(set(identifiers)) != len(identifiers):
            raise ProtocolError('INVALID_REQUEST', '每次最多导入 20 份不同下载。')
        generation, session = self.discovery.generation, self.workspace.session_id
        def work(worker):
            entries = []
            for identifier in identifiers:
                record = self.artifacts.get(identifier)
                association = record['association']
                if association.get('provider')=='transfer':
                    raise ProtocolError('ALREADY_IMPORTED','请从下载中心重新选择文件加入工作台。')
                if record['imported']:
                    raise ProtocolError('ALREADY_IMPORTED', '这份下载已导入；如需恢复整理，请使用历史记录。')
                if is_season_pack(record):
                    members = pack_members(data.review, record, self.artifacts, worker.stop.is_set, verify=True)
                    if not members:
                        raise ProtocolError('MISMATCH', '暂存包中没有可核对的本集字幕，请重新选择。')
                    entries.extend(season_entries(self.workspace, data.review, record, members))
                    continue
                indices = [i for i, row in enumerate(data.review.rows) if str(row.video) == association['video']]
                if len(indices) != 1 or asdict(self.workspace.fs.file_mark(Path(association['video']))) != association['mark']:
                    raise ProtocolError('STALE_REVIEW', '原视频不在本次扫描中或身份已变化，未自动关联。')
                index = indices[0]
                if data.review.rows[index].uses_embedded and not self.workspace.needs.has_missing(data,index):
                    raise ProtocolError('ALREADY_SATISFIED', '视频内字幕已满足语言要求，无需导入外挂字幕。')
                for path in self.artifacts.prepared(identifier):
                    entries.append((path, {'rowIndex': index, 'artifactId': identifier}))
            review = data.review.fork()
            assigned = review.add_imports(entries)
            updated = ReviewData(review, data.register, scan_id=data.scan_id, revision=data.revision+1, warnings=data.scan_warnings)
            return updated, assigned, self.workspace.draft_capture(updated,worker.stop.is_set)
        def complete(value):
            if self.workspace.data is not data or generation != self.discovery.generation or session != self.workspace.session_id:
                raise ProtocolError('STALE_REVIEW', '页面或审阅已变化；暂存字幕保留，未关联。')
            self.workspace.draft_publish(value[2])
            for identifier in identifiers:
                self.artifacts.update(identifier, imported=True, message='已导入待审阅；最终整理仍需预览确认。')
            self.workspace.invalidate_preview()
            self.workspace.data, self.workspace.revision = value[0], value[0].revision
            self.discovery.invalidate()
            self.workspace.emit('review.changed')
            return {'imported': len(identifiers), 'assigned': value[1], 'revision': value[0].revision}
        return self.workspace.launch('import', work, complete, '正在核对缓存并导入待审阅候选…')
