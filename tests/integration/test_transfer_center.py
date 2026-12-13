"""Isolated v2 transfer handoff, including restart and user confirmation."""
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4
import zipfile

from tests.integration.test_noqt_host import Client

SRT = '1\n00:00:01,000 --> 00:00:02,000\n本地测试\n\n'.encode()


class TransferTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.profile = self.root / 'profile'
        self.media = self.root / 'media'
        self.media.mkdir()
        self.video = self.media / 'Atlas.S01E01.1080p.mkv'
        self.video.write_bytes(b'fake media')
        for suffix in ('pandl','part','incomplete'):
            folder = self.media / ('partial.' + suffix)
            folder.mkdir()
            (folder / 'Atlas.S01E02.mkv').write_bytes(b'partial')
        self.connect()
        self.client.choose(self.media)
        self.client.call('embedded.configure', {'enabled':False,'language':'chinese'})
        folder_id = self.client.call('app.state')['summary']['folderId']
        self.client.job('scan.start', {'folderId':folder_id,'recursive':True,'move':False})

    def connect(self):
        self.client = Client(self.profile)
        self.addCleanup(self.client.close)

    def context(self):
        summary = self.client.call('app.state')['summary']
        return {name:summary[name] for name in ('scanId','revision')}

    def stage(self, name, data=SRT):
        token = uuid4().hex
        folder = self.profile / 'subtitles' / '.transfers' / token / '0'
        folder.mkdir(parents=True)
        target = folder / name
        if name.endswith('.zip'):
            with zipfile.ZipFile(target,'w') as archive:
                archive.writestr('Atlas.S01E01.en.srt', data)
                archive.writestr('ignore.exe', b'MZ')
        else:
            target.write_bytes(data)
        return {**self.context(),'acknowledged':True,'transferId':token}

    def test_zip_is_staged_only_once_and_survives_restart(self):
        inventory = self.client.call('transfer.inventory', self.context())
        self.assertEqual(inventory['total'],1)
        self.assertFalse(inventory['entries'][0]['covered'])
        result = self.client.job('transfer.import',self.stage('subs.zip'))
        self.assertEqual(result,{'assigned':1,'imported':1})
        self.client.close()
        self.connect()
        details = self.client.details({**self.context(),'rowId':'video-1'})
        self.assertEqual(details['state'],'需确认')
        with self.assertRaisesRegex(RuntimeError,'已在当前工作台|ALREADY_IMPORTED'):
            self.client.job('transfer.import',self.stage('subs.zip'))
        self.assertFalse(list(self.media.glob('*.srt')))
        self.assertEqual(self.video.read_bytes(),b'fake media')

    def test_conflict_cannot_force_another_episode(self):
        result=self.client.job('transfer.import',{**self.stage('Atlas.S01E02.zh-Hans.srt'),'rowId':'video-1'})
        self.assertEqual(result,{'assigned':0,'imported':1})
        details=self.client.details({**self.context(),'rowId':'video-1'})
        self.assertEqual(details['matchCount'],0)
        self.assertEqual(self.client.job('transfer.import',self.stage('Atlas.S01E01.zh-Hans.srt'))['assigned'],1)
        entry=self.client.call('transfer.inventory',self.context())['entries'][0]
        self.assertIn('Hans',entry['tags'])
        self.assertTrue(entry['covered'])
        self.assertFalse(list(self.media.glob('*.srt')))

    def test_cache_preserves_current_review_and_rechecks_speech_files(self):
        self.client.job('transfer.import',self.stage('subs.zip'))
        root = self.profile / 'speech-cache'
        unchanged = root / ('a'*64+'.npy')
        changed = root / ('b'*64+'.json')
        user_file = root / 'personal.npy'
        late = root / ('c'*64+'.npy')
        for path in [unchanged, changed, user_file]:
            path.write_bytes(b'sample')
        report = self.client.job('cache.inspect')
        self.assertEqual(report['speech']['available'], 12)
        self.assertGreater(report['subtitles']['total'], report['subtitles']['available'])
        self.assertGreater(report['subtitles']['available'], 0)
        changed.write_bytes(b'new contents')
        late.write_bytes(b'after inspect')
        params = dict(ticket=report['ticket'], acknowledged=True, subtitles=True, speech=True)
        with self.assertRaises(RuntimeError):
            self.client.job('cache.clear', dict(params, acknowledged=False))
        with self.assertRaises(RuntimeError):
            self.client.call('cache.clear', dict(params, speech=1))
        result = self.client.job('cache.clear', params)
        self.assertEqual(result['released'], report['subtitles']['available']+6)
        self.assertEqual(result['skipped'], 1)
        self.assertFalse(unchanged.exists())
        for path in (late, changed, user_file, self.video):
            self.assertTrue(path.exists())
        with self.assertRaises(RuntimeError):
            self.client.job('cache.clear', params)
        self.client.close()
        self.connect()
        self.assertEqual(self.client.details({**self.context(),'rowId':'video-1'})['state'],'需确认')
        self.assertEqual(self.client.job('cache.inspect')['subtitles']['available'],0)

    def test_invalid_content_and_missing_consent_leave_scan_unchanged(self):
        context=self.context()
        stage=self.stage('Atlas.S01E01.srt',b'<html>login required</html>')
        with self.assertRaises(RuntimeError):
            self.client.call('transfer.import',{**stage,'acknowledged':False})
        with self.assertRaises(RuntimeError):
            self.client.job('transfer.import',stage)
        self.assertEqual(self.context(),context)
        self.assertFalse(list(self.media.glob('*.srt')))
