"""Exercise folder selection, job boundaries and recovery against a real v2 host."""
from pathlib import Path
import tempfile
import unittest
from uuid import uuid4

from tests.integration.test_noqt_host import Client, ROOT


class MultiFolderTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='multi-folder-', dir=ROOT / 'work/test-results')
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.a = self.base / '甲' / '第一季'
        self.b = self.base / '乙' / '第一季'
        for index, path in enumerate((self.a, self.b)):
            path.mkdir(parents=True)
            (path / 'Atlas.S01E001.1080p.mkv').write_bytes(bytes([index]))
            (path / 'Atlas.S01E001.chs.srt').write_text(f'1\n00:00:01,000 --> 00:00:02,000\n镜头 {index}\n', encoding='utf8')
        self.restart()
        self.client.call('embedded.configure', {'enabled': False, 'language': 'chinese'})

    def restart(self):
        if hasattr(self, 'client'):
            self.client.close()
        self.client = Client(self.base / 'profile')
        self.addCleanup(self.client.close)

    @property
    def summary(self):
        return self.client.call('app.state')['summary']

    def choose(self, *folders, append=None, **reply):
        rid = self.client.send('folder.choose', {'appendTo': append} if append else {})
        native = self.client.wait(lambda frame: frame.get('type') == 'native' and frame['requestId'] == rid)
        self.assertEqual(bool(append), native.get('append', False))
        if folders:
            reply['paths'] = list(map(str, folders))
        self.client.feed({'type': 'native.result', 'requestId': rid, 'sessionId': self.client.sid,
                          'action': native['action'], **reply})
        return self.client.response(rid)

    def scan(self, recursive=True):
        self.client.job('scan.start', {'folderId': self.summary['folderId'], 'recursive': recursive, 'move': True})
        summary = self.summary
        return {'scanId': summary['scanId'], 'revision': summary['revision']}

    def files(self):
        return {p: p.read_bytes() for root in [self.a, self.b] for p in root.rglob('*') if p.is_file()}

    def test_duplicate_reports_are_exact_read_only_and_version_bound(self):
        for folder in (self.a, self.b):
            (folder / 'same.srt').write_bytes(b'Identical across roots')
            (folder / 'empty.srt').write_bytes(b'')
            (folder / 'same.mkv').write_bytes(b'x' * 1048577)
        # Matching endpoints and length are insufficient to publish a match.
        (self.b / 'collision.mkv').write_bytes(b'x' * 524288 + b'z' + b'x' * 524288)
        before = self.files()
        self.choose(self.a, self.b)
        context = self.scan()
        with self.assertRaises(RuntimeError):
            self.client.call('duplicates.start', {**context, 'includeVideos': 'true'})
        first = self.client.job('duplicates.start', {**context, 'includeVideos': False})
        self.assertEqual((first['groups'], first['total'], first['ignored']), (1, 2, 2))
        page = {**context, 'reportId': first['reportId']}
        only = self.client.call('duplicates.page', {**page, 'limit': 1, 'offset': 1})
        self.assertEqual((only['offset'], only['total'], only['rows'][0]['name']), (1, 2, 'same.srt'))
        second = self.client.job('duplicates.start', {**context, 'includeVideos': True})
        self.assertEqual((second['groups'], second['total']), (2, 4))
        with self.assertRaisesRegex(RuntimeError, 'STALE_REVIEW'):
            self.client.call('duplicates.page', page)
        full = {**context, 'reportId': second['reportId']}
        rows = self.client.call('duplicates.page', full)['rows']
        self.assertEqual([r['name'] for r in rows], ['same.mkv'] * 2 + ['same.srt'] * 2)
        self.assertEqual(len({r['fileId'] for r in rows}), 4)
        self.assertEqual(self.files(), before)
        self.scan()
        with self.assertRaises(RuntimeError):
            self.client.call('duplicates.page', full)

    def test_identical_releases_restore_preview_approve_and_undo_both(self):
        before = self.files()
        self.choose(self.a, self.b, self.a)
        context = self.scan()
        self.assertEqual(self.summary['folderCount'], 2)
        rows = self.client.call('review.query', context)['rows']
        self.assertEqual(len({row['video']['folderLabel'] for row in rows}), 2)
        self.assertEqual(self.client.call('review.query', {**context, 'search': '乙'})['total'], 1)
        self.assertIn('甲 / 第一季', self.summary['folderPreview'])
        for i, folder in enumerate((self.a, self.b), 1):
            args = {**context, 'rowId': f'video-{i}'}
            details = self.client.details(args)
            self.assertEqual(details['state'], '待整理')
            self.assertEqual(Path(details['subtitles'][0]['displayPath']).parent, folder)
            self.assertEqual(Path(details['subtitles'][0]['targetPath']).parent, folder)
            self.assertEqual(len(self.client.job('review.candidates', args)['entries']), 1)
            self.assertEqual(self.client.call('sync.references', args)['total'], 1)
        other = details['subtitles'][0]['subtitleId']
        with self.assertRaisesRegex(RuntimeError, 'NOT_FOUND'):
            self.client.call('content.compare', {**context, 'rowId': 'video-1', 'referenceId': other})
        self.restart()
        self.assertTrue(self.client.call('app.state')['draft']['restored'])
        self.assertEqual(self.summary['folderCount'], 2)
        plan = self.client.job('preview.create', context)
        self.assertEqual(plan['changeCount'], 2)
        params = {'scanId': context['scanId'], 'reviewRevision': context['revision'],
                  'snapshotId': plan['snapshotId'], 'confirmationToken': plan['confirmationToken'], 'acknowledged': False}
        with self.assertRaisesRegex(RuntimeError, 'CONFIRMATION_REQUIRED'):
            self.client.call('organize.confirmAndStart', params)
        self.assertEqual(self.files(), before)
        result = self.client.job('organize.confirmAndStart', {**params, 'acknowledged': True})
        self.assertEqual(self.client.call('result.get', {'batchId': result['batchId']})['success'], 2)
        for root in self.a, self.b:
            self.assertEqual(next(root.glob('*.srt')).read_bytes(), before[root / 'Atlas.S01E001.chs.srt'])
        undo = self.client.job('operation.undoPreview', {'runId': result['batchId']})
        self.client.job('operation.confirm', {k: undo[k] for k in ('runId', 'snapshotId', 'confirmationToken')} | {'acknowledged': True})
        self.assertEqual(before, self.files())

    def test_cancellation_duplicate_append_and_invalid_input_preserve_review(self):
        self.client.choose(self.a)
        self.scan()
        previous = self.summary
        key = previous['folderId']
        self.assertTrue(self.choose(cancelled=True)['cancelled'])
        self.assertTrue(self.choose(self.a, append=key)['unchanged'])
        for bad in [self.base / 'gone', next(self.b.glob('*.mkv')), Path('relative')]:
            with self.assertRaises(RuntimeError):
                self.choose(self.b, bad, append=key)
        self.assertEqual(self.summary, previous)
        self.choose(self.b, self.a, append=key)
        self.assertEqual(self.summary['folderCount'], 2)
        with self.assertRaisesRegex(RuntimeError, 'NOT_FOUND'):
            self.client.call('folder.choose', {'appendTo': key})
        current = self.summary['folderId']
        roots = self.client.call('folder.list', {'folderId': current})['entries']
        for ids in [[], [current, current], [str(self.b)], ['not-a-root']]:
            with self.assertRaises(RuntimeError):
                self.client.call('folder.keep', {'folderId': current, 'folderIds': ids})
        kept = self.client.call('folder.keep', {'folderId': current, 'folderIds': [roots[1]['fileId']]})
        self.assertEqual(kept['folderCount'], 1)
        self.assertEqual(Path(kept['displayPath']), self.b)
        self.assertEqual(self.client.call('review.query', self.scan())['total'], 1)

    def test_explicit_nested_roots_scan_once_in_both_modes_and_never_lend_subtitles(self):
        nested = self.a / '另一个版本'
        nested.mkdir()
        (nested / 'Atlas.S01E001.1080p.mkv').write_bytes(b'other')
        (nested / 'bonus').mkdir()
        (nested / 'bonus' / 'Other.S02E01.mkv').write_bytes(b'extra')
        self.client.feed({'type': 'folder.drop', 'paths': list(map(str, [nested, self.a, self.a]))})
        self.assertEqual(self.summary['folderCount'], 2)
        for recursive, expected in [(True, 3), (False, 2)]:
            context = self.scan(recursive)
            self.assertEqual(self.summary['counts']['all'], expected)
            self.assertEqual(self.summary['subtitleCount'], 1)
            self.assertEqual(self.client.job('review.candidates', {**context, 'rowId': 'video-1'})['entries'], [])
            source = self.client.details({**context, 'rowId': f'video-{expected}'})['subtitles'][0]
            with self.assertRaises(RuntimeError):
                self.client.job('review.assign', {**context, 'rowId': 'video-1', 'subtitleId': source['subtitleId']})

    def test_missing_second_folder_blocks_old_draft(self):
        self.choose(self.a, self.b)
        self.scan()
        self.client.close()
        self.b.rename(self.b.with_name('renamed'))
        self.restart()
        self.assertFalse(self.client.call('app.state')['draft']['restored'])
        self.assertIsNone(self.summary['scanId'])

    def test_large_native_selection_atomic_under_wire_limit(self):
        paths = []
        for i in range(128):
            path = self.base / ('目录' * 10 + str(i))
            path.mkdir()
            paths.append(str(path))
        token = uuid4().hex
        self.client.feed({'type': 'folder.part', 'selectionId': token, 'index': 1, 'paths': paths[:15]})
        self.client.feed({'type': 'folder.drop', 'selectionId': token, 'folderCount': 15})
        self.assertEqual(self.summary['folderCount'], 0)
        for i in range(0, len(paths), 16):
            self.client.feed({'type': 'folder.part', 'selectionId': token, 'index': i // 16, 'paths': paths[i:i + 16]})
        self.client.feed({'type': 'folder.drop', 'selectionId': token, 'folderCount': len(paths)})
        root = self.summary['folderId']
        entries = []
        while len(entries) < 128:
            page = self.client.call('folder.list', {'folderId': root, 'offset': len(entries), 'limit': 128})
            self.assertTrue(page['entries'])
            entries.extend(page['entries'])
        self.assertEqual([item['displayPath'] for item in entries], paths)
        with self.assertRaises(RuntimeError):
            self.choose(self.a, append=root)
        self.assertEqual(self.summary['folderCount'], 128)
        self.assertLessEqual(self.client.max_bytes, 8192)
