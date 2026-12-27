"""Generated subtitle archives through the real v2 host; no public site needed."""
import json
from pathlib import Path
import tempfile
import unittest
from uuid import uuid4
import zipfile

from tests.integration.test_noqt_host import Client, ROOT

SRT='1\n00:00:01,000 --> 00:00:02,000\n你好 Hello\n'


class InboxTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='inbox-',dir=ROOT/'work/test-results')
        self.root=Path(self.temp.name);self.media=self.root/'中文视频';self.media.mkdir()
        (self.media/'Atlas.S01E001.mkv').write_bytes(b'video unchanged')
        self.profile=self.root/'profile';self.client=Client(self.profile)
        self.addCleanup(self.temp.cleanup);self.addCleanup(lambda:self.client.close())
        self.scan()
    def scan(self):
        self.client.choose(self.media)
        self.client.call('embedded.configure',{'enabled':False,'language':'chinese'})
        folder=self.client.call('app.state')['summary']['folderId']
        self.client.job('scan.start',{'folderId':folder,'recursive':True,'move':False})
        summary=self.client.call('app.state')['summary'];self.context={'scanId':summary['scanId'],'revision':summary['revision']}
    def arm(self, manual=False, target=None):
        self.client.call('subtitle.open',self.context if target is None else {**self.context,'rowId':target,'external':True})
        task=self.client.call('online.query')['tasks'][0]['taskId']
        provider='zimuku' if manual else 'subhd'
        self.client.call('online.start',{'taskId':task,'query':'Atlas','provider':provider})
        search=next(frame for frame in reversed(self.client.events) if frame.get('type')=='browser.search')
        self.client.feed({'type':'browser.result','taskId':task,'effectId':search['effectId'],'generation':search['generation'],
                          **({'status':'manual','message':'需要人工核对'} if manual else {'status':'results','final':True,'raw':json.dumps({'status':'ready','rows':[
                              {'url':'https://subhd.me/a/TEST123','title':'Atlas','release':'Atlas S01E001','metadata':'中英双语'}]})})})
        if manual:
            self.client.call('online.usePage',{'taskId':task})
            capture=next(frame for frame in reversed(self.client.events) if frame.get('type')=='browser.capture')
            self.client.feed({**capture,'type':'browser.page','url':'https://zimuku.org/detail/1.html','title':'Atlas 字幕'})
            self.client.call('online.query')
        else:
            candidate=self.client.call('online.candidates',{'taskId':task})['rows'][0]
            self.client.call('online.select',{'taskId':task,'candidateId':candidate['candidateId']})
        with self.assertRaisesRegex(RuntimeError,'CONFIRMATION_REQUIRED'):
            self.client.call('online.download',{'taskIds':[task],'acknowledged':False})
        self.client.call('online.download',{'taskIds':[task],'acknowledged':True})
        arm=next(frame for frame in reversed(self.client.events) if frame.get('type')=='browser.arm')
        return arm
    def offer(self,arm,malicious=False,names=()):
        offer=uuid4().hex;origin='https://zimuku.org' if 'zimuku' in arm['url'] else 'https://subhd.me'
        frame={'type':'download.offer','taskId':arm['taskId'],'effectId':arm['effectId'],'generation':arm['generation'],
               'offerId':offer,'url':origin+'/file.zip','page':arm['url'],'name':'中英字幕.zip','mime':'application/zip','total':1000}
        frame['url']='blob:'+origin+'/'+str(uuid4())
        self.client.feed(frame)
        accept=self.client.wait(lambda value:value.get('type')=='browser.accept')
        incoming=self.profile/'subtitles/.incoming';incoming.mkdir(exist_ok=True)
        with zipfile.ZipFile(incoming/(offer+'.part'),'w') as archive:
            for name in names or ['../escape.srt' if malicious else 'Atlas.chs.srt']:
                archive.writestr(name,SRT)
        self.client.feed({'type':'download.result','artifactId':accept['artifactId'],'status':'completed'})
        for _ in range(1000):
            state=self.client.call('app.state')
            if not state['busy']:break
        return accept['artifactId'],frame
    def season(self, *, embedded=False, versions=False):
        from tests.media_fixtures import mkv
        other = self.root/'第二个目录'
        other.mkdir()
        second = other/'Atlas S01E02 Lodging 2160p WEB-DL.mkv'
        tracks = [('eng','English',False)]*4 + [('cmn','Simplified',False), ('cmn','Traditional',False)]
        tracks += [('fra','French',False)]*35 + [('yue','Traditional',False)]
        mkv(second, tracks if embedded else [])
        (other/'Other.S01E02.mkv').write_bytes(b'other series')
        (other/'Atlas.S02E02.mkv').write_bytes(b'other season')
        self.season_scan(other, embedded)
        arm = self.arm(target=self.origin)
        names = ['Atlas.S01E10.Extra.chs.srt', 'Atlas.S01E01.Pilot.chs.srt',
                 'Atlas.S01E02.Lodging.1080p.WEBRip.chs.srt']
        if versions:
            names.append('Atlas.S01E02.Lodging.1080p.WEBRip.cht.srt')
        identifier,_ = self.offer(arm, names=names)
        return other, identifier

    def season_scan(self, other, embedded=False):
        self.client.feed({'type':'folder.drop','paths':[str(other),str(self.media)]})
        self.client.call('embedded.configure',{'enabled':embedded,'language':'chinese'})
        folder=self.client.call('app.state')['summary']['folderId']
        self.client.job('scan.start',{'folderId':folder,'recursive':True,'move':False})
        self.season_context()

    def season_context(self):
        summary=self.client.call('app.state')['summary']
        self.context={'scanId':summary['scanId'],'revision':summary['revision']}
        rows=self.client.call('review.query',self.context)['rows']
        self.origin=next(r['rowId'] for r in rows if 'S01E001' in r['video']['name'])
        self.second=next(r['rowId'] for r in rows if 'Lodging' in r['video']['name'])
        return rows

    def test_season_pack_routes_each_episode_across_folders_with_pending_review(self):
        other,identifier = self.season()
        card = self.client.call('online.downloads')['rows'][0]
        self.assertEqual(card['episodes'], ['S01E01','S01E02'])
        self.assertEqual(card['target']['rowId'], self.origin)
        result = self.client.job('online.match', {**card['target'],'artifactId':identifier,'acknowledged':True})
        self.assertEqual(result['assigned'],2)
        self.assertFalse(result['choose'])
        rows = self.season_context()
        for r in rows:
            context = {**self.context,'rowId':r['rowId']}
            choices = self.client.job('review.candidates',context)['entries']
            if r['rowId'] not in (self.origin,self.second):
                self.assertEqual(choices,[])
                self.assertEqual(r['state'],'未匹配')
                continue
            ep = 'S01E01' if r['rowId']==self.origin else 'S01E02'
            self.assertEqual(r['state'],'需确认')
            self.assertEqual(len(choices),1)
            self.assertIn(ep, choices[0]['name'])
            self.assertIn(ep, r['subtitles'][0]['name'])
            self.assertEqual(Path(self.client.details(context)['subtitles'][0]['targetPath']).parent,
                             self.media if r['rowId']==self.origin else other)
        self.assertFalse(list(other.glob('*.srt'))+list(self.media.glob('*.srt')))
        self.client.job('online.compactDownload',{'artifactId':identifier,'acknowledged':True})
        self.assertEqual(self.client.job('preview.create',self.context)['pendingCount'],2)
        self.assertLessEqual(self.client.max_bytes,8192)
        next((self.profile/'subtitles'/identifier).rglob('*S01E02.*.srt')).write_bytes(b'changed')
        with self.assertRaisesRegex(RuntimeError,'FILE_CHANGED|暂存字幕已变化'):
            self.client.job('preview.create',self.context)
        self.assertFalse(list(other.glob('*.srt'))+list(self.media.glob('*.srt')))

    def test_cached_episode_survives_first_move_and_restart_without_original_video(self):
        other,identifier = self.season(embedded=True)
        first = next((self.profile/'subtitles'/identifier).rglob('*S01E01.*.srt'))
        # Model a 1.2.1 receipt after E01 was moved. The rest are still valid.
        self.client.job('online.import',{'artifactIds':[identifier],'acknowledged':True})
        first.rename(self.media/'Atlas.S01E001.srt')
        self.season_scan(other,True)
        self.client.close()
        self.client=Client(self.profile)
        self.assertTrue(self.client.call('app.state')['draft']['restored'])
        self.season_context()
        ctx={**self.context,'rowId':self.second}
        row=self.client.details(ctx)
        self.assertTrue(row['embeddedSatisfied'])
        self.assertEqual(row['embedded']['acceptedTrackIds'], ['track-5','track-6','track-42'])
        self.assertEqual(row['importedCandidateCount'],1)
        card=self.client.call('online.downloads')['rows'][0]
        self.assertEqual(card['target']['rowId'],self.second)
        self.assertEqual(card['episodes'],['S01E02'])
        candidates=self.client.job('review.candidates',ctx)['entries']
        self.assertEqual(len(candidates),1)
        self.assertTrue(candidates[0]['sameEpisode'])
        self.assertIn('S01E02',candidates[0]['name'])
        self.client.job('review.assign',{**ctx,'subtitleId':candidates[0]['subtitleId']})
        self.season_context()
        row=self.client.details({**self.context,'rowId':self.second})
        self.assertEqual(row['state'],'需确认')
        self.assertTrue(row['embedded']['satisfied'])
        self.assertEqual(len(row['subtitles']),1)
        self.assertFalse(list(other.glob('*.srt')))
        self.client.choose(other)
        folder = self.client.call('app.state')['summary']['folderId']
        self.client.job('scan.start',{'folderId':folder,'recursive':True,'move':False})
        card=self.client.call('online.downloads')['rows'][0]
        self.assertEqual(card['episodes'],['S01E02'])
        result=self.client.job('online.match',{**card['target'],'artifactId':identifier,'acknowledged':True})
        self.assertTrue(result['choose'])
        self.assertEqual(result['assigned'],0)

    def test_new_cache_can_be_selected_directly_and_cannot_be_spoofed(self):
        other,identifier = self.season()
        ctx={**self.context,'rowId':self.second}
        choices=self.client.job('review.candidates',ctx)['entries']
        self.assertEqual([c['episode'] for c in choices],['S01E02'])
        selection={**ctx,'subtitleId':choices[0]['subtitleId']}
        with self.assertRaises(RuntimeError):
            self.client.job('review.assign',{**selection,'rowId':self.origin})
        path=next((self.profile/'subtitles'/identifier).rglob('*S01E02.*.srt'))
        path.write_bytes(b'changed')
        with self.assertRaises(RuntimeError):
            self.client.job('review.assign',selection)
        self.assertFalse(self.client.call('online.downloads')['rows'][0]['imported'])
        self.assertFalse(list(other.glob('*.srt')))
        self.assertEqual(self.client.details(ctx)['matchCount'],0)

    def test_legacy_draft_rechecks_tracks_and_only_reroutes_unassigned_members(self):
        from yingxu.adapters.sqlite_checkpoint import SQLiteCheckpoints
        other,identifier = self.season(embedded=True)
        self.client.job('online.import', {'artifactIds':[identifier],'acknowledged':True})
        self.season_context()
        self.client.job('review.confirm',{**self.context,'rowId':self.origin})
        self.client.close()
        store = SQLiteCheckpoints(self.profile/'workspace.sqlite3')
        try:
            draft = store.load('workspace')
            second = next(r for r in draft['rows'] if 'Lodging' in r['video'])
            info = second['embedded']
            info.update(satisfied=False, acceptedTrackIds=[])
            for t in info['tracks']:
                if 'zh' in t['families']:
                    t.update(families=['other'],language=t['declaredLanguage'],script='')
            original = next(i for i,r in enumerate(draft['rows']) if 'S01E001' in r['video'])
            for entry in draft['imported']:
                entry['metadata']={'artifactId':identifier,'rowIndex':original}
            store.save('workspace',draft)
        finally:
            store.connection.close()
        self.client = Client(self.profile)
        self.season_context()
        self.assertTrue(self.client.call('app.state')['draft']['restored'])
        row=self.client.details({**self.context,'rowId':self.origin})
        self.assertEqual(row['state'],'待整理')
        self.assertTrue(row['subtitles'][0]['confirmed'])
        self.assertIn('S01E01', row['subtitles'][0]['name'])
        ctx={**self.context,'rowId':self.second}
        details=self.client.details(ctx)
        self.assertTrue(details['embeddedSatisfied'])
        self.assertEqual(details['embedded']['acceptedTrackIds'],['track-5','track-6','track-42'])
        self.assertEqual(details['importedCandidateCount'],1)
        self.assertEqual(self.client.job('review.candidates',ctx)['entries'][0]['episode'],'S01E02')
        self.assertFalse(list(other.glob('*.srt')))

    def test_season_pack_does_not_choose_between_editions_or_duplicate_videos(self):
        other,identifier = self.season(versions=True)
        result=self.client.job('online.import',{'artifactIds':[identifier],'acknowledged':True})
        self.assertEqual(result['assigned'],1)
        self.season_context()
        ctx={**self.context,'rowId':self.second}
        self.assertEqual(len(self.client.job('review.candidates',ctx)['entries']),2)
        self.assertEqual(self.client.details(ctx)['matchCount'],0)
        (self.media/'Atlas.S01E02.1080p.mkv').write_bytes(b'other edition')
        self.season_scan(other)
        self.assertEqual(self.client.call('online.downloads')['rows'][0]['episodes'],['S01E01'])
        self.assertEqual(self.client.job('review.candidates',{**self.context,'rowId':self.second})['entries'],[])

    def test_explicit_match_keeps_embedded_and_can_reuse_an_import_after_rescan(self):
        from tests.media_fixtures import mkv
        movie=mkv(self.media/'2026.2160p.AMZN.WEB-DL.DDP5.1.DV.HDR.H.265.mkv',
                  [('zho','简体中文',False)]+[('eng','English '+str(i),False) for i in range(31)])
        before=movie.read_bytes()
        self.client.call('embedded.configure',{'enabled':True,'language':'chinese'})
        folder=self.client.call('app.state')['summary']['folderId']
        def scan():
            self.client.job('scan.start',{'folderId':folder,'recursive':True,'move':False})
            current=self.client.call('app.state')['summary']
            self.context={'scanId':current['scanId'],'revision':current['revision']}
            row=next(row for row in self.client.call('review.query',self.context)['rows'] if row['video']['name']==movie.name)
            self.assertTrue(row['embeddedSatisfied'])
            return row['rowId']
        row_id=scan()
        arm=self.arm(target=row_id)
        identifier,_=self.offer(arm,names=['Clayface.2026.1080p.WEB-DL.chs.srt'])
        target=self.client.call('online.downloads')['rows'][0]['target']
        self.assertEqual(target,{**self.context,'rowId':row_id})
        params={**target,'taskId':arm['taskId'],'artifactId':identifier,'acknowledged':True}
        with self.assertRaisesRegex(RuntimeError,'CONFIRMATION_REQUIRED'):
            self.client.call('online.match',{**params,'acknowledged':False})
        with self.assertRaisesRegex(RuntimeError,'STALE_REVIEW'):
            self.client.call('online.match',{**params,'rowId':'video-2' if row_id=='video-1' else 'video-1'})
        result=self.client.job('online.match',params)
        self.assertFalse(result['choose'])
        with self.assertRaisesRegex(RuntimeError,'STALE_REVIEW'):
            self.client.call('online.match',params)
        for again in (False,True):
            if again:scan()
            active=self.client.call('online.downloads')['rows'][0]
            self.assertTrue(active['imported'])
            result=self.client.job('online.match',{**active['target'],'artifactId':identifier,'acknowledged':True})
            row=self.client.details({**active['target'],'revision':result['revision']})
            self.assertEqual(len(row['embedded']['tracks']),32)
            self.assertEqual(row['state'],'需确认')
            self.assertEqual(len(row['subtitles']),1)
            self.assertEqual(row['importedCandidateCount'],1)
            self.assertFalse(row['embeddedSatisfied'])
        self.assertEqual(movie.read_bytes(),before)
        self.assertFalse(list(self.media.glob('*.srt')))

    def test_match_filtered_by_download_and_protects_existing_review(self):
        arm=self.arm()
        identifier,_=self.offer(arm,names=['Atlas.S01E01.en.srt','Atlas.S01E01.chs.srt'])
        context={**self.context,'rowId':'video-1'}
        result=self.client.job('online.match',{**context,'taskId':arm['taskId'],'artifactId':identifier,'acknowledged':True})
        self.assertTrue(result['choose'])
        context['revision']=result['revision']
        self.assertEqual(self.client.details(context)['matchCount'],0)
        page=self.client.job('review.candidates',{**context,'artifactId':identifier})
        self.assertEqual(len(page['entries']),2)
        other=self.client.job('review.candidates',{**context,'artifactId':uuid4().hex})
        self.assertEqual(other['entries'],[])
        self.client.job('review.assign',{**context,'subtitleId':page['entries'][0]['subtitleId']})
        context['revision']=self.client.call('app.state')['summary']['revision']
        selected=self.client.details(context)['subtitles']
        again=self.client.job('online.match',{**context,'artifactId':identifier,'acknowledged':True})
        self.assertTrue(again['choose'])
        context['revision']=again['revision']
        self.assertEqual(self.client.details(context)['subtitles'],selected)

    def test_match_rejects_cross_episode_and_changed_video(self):
        identifier,_=self.offer(self.arm(),names=['Atlas.S01E02.chs.srt'])
        params={**self.context,'rowId':'video-1','artifactId':identifier,'acknowledged':True}
        with self.assertRaisesRegex(RuntimeError,'MISMATCH'):
            self.client.job('online.match',params)
        (self.media/'Atlas.S01E001.mkv').write_bytes(b'changed')
        with self.assertRaisesRegex(RuntimeError,'STALE_REVIEW'):
            self.client.job('online.match',params)
        self.assertFalse(self.client.call('online.downloads')['rows'][0]['imported'])

    def test_download_extract_restart_import_confirm_execute_undo(self):
        identifier,frame=self.offer(self.arm(manual=True))
        records=self.client.call('online.downloads')['rows'];self.assertEqual(records[0]['status'],'ready')
        self.assertEqual(list(self.media.iterdir()),[self.media/'Atlas.S01E001.mkv'])
        self.client.feed({'type':'download.result','artifactId':identifier,'status':'completed'})
        self.assertEqual(self.client.call('online.downloads')['total'],1)
        self.client.close();self.client=Client(self.profile);self.scan()
        imported=self.client.job('online.import',{'artifactIds':[identifier],'acknowledged':True})
        self.assertEqual(imported['assigned'],1)
        summary=self.client.call('app.state')['summary'];context={'scanId':summary['scanId'],'revision':summary['revision']}
        details=self.client.details({**context,'rowId':'video-1'})
        self.assertEqual(details['state'],'需确认')
        self.assertTrue(details['subtitles'][0]['imported'])
        self.client.job('review.confirm',{**context,'rowId':'video-1'})
        context['revision']=self.client.call('app.state')['summary']['revision']
        preview=self.client.job('preview.create',context)
        result=self.client.job('organize.confirmAndStart',{'scanId':context['scanId'],'reviewRevision':context['revision'],
            'snapshotId':preview['snapshotId'],'confirmationToken':preview['confirmationToken'],'acknowledged':True})
        self.assertEqual(len(list(self.media.glob('*.srt'))),1)
        exported=self.root/'operation.json'
        request=self.client.send('result.export',{'recordId':result['batchId']})
        self.client.wait(lambda value:value.get('type')=='native' and value['requestId']==request)
        self.client.feed({'type':'native.result','requestId':request,'sessionId':self.client.sid,
                          'action':'result.export','path':str(exported)})
        self.client.response(request)
        for _ in range(1000):
            if not self.client.call('app.state')['busy']:break
        record=json.loads(exported.read_text(encoding='utf8'))
        self.assertEqual(record['format'],'yingxu.operations.v1')
        self.assertNotIn('ticket',record['run'])
        with self.assertRaisesRegex(RuntimeError,'CACHE_IN_USE'):
            self.client.call('online.discardDownload',{'artifactId':identifier,'acknowledged':True})
        compact=self.client.job('online.compactDownload',{'artifactId':identifier,'acknowledged':True})
        self.assertGreater(compact['releasedBytes'],0)
        self.assertEqual(self.client.call('online.downloads')['rows'][0]['status'],'compacted')
        undo=self.client.job('operation.undoPreview',{'runId':result['batchId']})
        self.client.job('operation.confirm',{'runId':undo['runId'],'snapshotId':undo['snapshotId'],
            'confirmationToken':undo['confirmationToken'],'acknowledged':True})
        self.assertEqual(len(list(self.media.glob('*.srt'))),0)
        self.assertEqual((self.media/'Atlas.S01E001.mkv').read_bytes(),b'video unchanged')
        self.assertLessEqual(self.client.max_bytes,8192)
    def test_archive_traversal_rejected_and_cache_discard_is_scoped(self):
        identifier,_frame=self.offer(self.arm(),malicious=True)
        self.assertEqual(self.client.call('online.downloads')['rows'][0]['status'],'interrupted')
        self.assertTrue(self.client.call('online.downloads')['rows'][0]['canRecheck'])
        params={'artifactId':identifier,'cacheOnly':True,'acknowledged':True}
        with self.assertRaisesRegex(RuntimeError,'CONFIRMATION_REQUIRED'):
            self.client.call('online.retryDownload',{**params,'acknowledged':False})
        start=len(self.client.events)
        retry=self.client.job('online.retryDownload',params)
        self.assertFalse(retry['ready'])
        self.assertIn('不安全',retry['message'])
        (self.profile/'subtitles'/identifier/'中英字幕.zip').write_bytes(b'changed')
        retry=self.client.job('online.retryDownload',params)
        self.assertFalse(retry['ready'])
        self.assertIn('缓存已变化',retry['message'])
        self.assertFalse(any(e.get('type')=='browser.arm' for e in self.client.events[start:]))
        self.assertFalse((self.profile/'escape.srt').exists())
        self.client.call('online.discardDownload',{'artifactId':identifier,'acknowledged':True})
        self.assertEqual(self.client.call('online.downloads')['total'],0)
        self.assertTrue((self.media/'Atlas.S01E001.mkv').exists())
    def test_cancelled_grant_cannot_accept_late_download(self):
        arm=self.arm();self.client.call('online.cancel',{'taskId':arm['taskId']})
        self.client.feed({'type':'download.offer','taskId':arm['taskId'],'effectId':arm['effectId'],'generation':arm['generation'],
            'offerId':uuid4().hex,'url':'https://subhd.me/file.srt','page':arm['url'],'name':'test.srt','mime':'text/plain','total':10})
        self.client.wait(lambda value:value.get('type')=='browser.reject')
        self.assertEqual(self.client.call('online.downloads')['total'],0)


if __name__=='__main__':unittest.main()
