"""Large rescans, cache bounds, progressive details and cancellation."""
from pathlib import Path
from threading import Event
from unittest import TestCase
from unittest.mock import Mock, patch
import tempfile

from yingxu.adapters.local_filesystem import LocalFilesystem
from yingxu.adapters.media_inspector import LocalMediaInspector
from yingxu.application.reviewing import ReviewData
from yingxu.domain.matching import ScanCancelled
from yingxu.domain.review import ReviewPlan, path_key


class LargeScanTests(TestCase):
    @patch('yingxu.adapters.media_inspector.ProbeSession')
    def test_rescan_over_512_reuses_valid_probes_but_reapplies_rules(self, session):
        videos = [Path(f'Series.S01E{i:03}.mkv') for i in range(800)]
        fs = Mock()
        marks = dict.fromkeys(videos, 1)
        fs.file_mark.side_effect = marks.get
        reader = session.return_value.__enter__.return_value
        reader.probe.return_value = {'status': 'ok', 'tracks': [
            {'trackId': 'T1', 'families': ['en'], 'ambiguous': False,
             'forced': False, 'commentary': False}]}
        inspector = LocalMediaInspector()

        def scan(language):
            return inspector.inspect(videos, {'enabled': True, 'language': language}, fs, Event(), Mock())

        original = scan('english')
        key = path_key(videos[-1])
        self.assertTrue(original[key]['satisfied'])
        original[key]['tracks'].clear()
        new = scan('chinese')
        self.assertFalse(new[key]['satisfied'])
        self.assertTrue(new[key]['tracks'])
        self.assertEqual(reader.probe.call_count, len(videos))
        marks[videos[1]] += 1
        scan('english')
        self.assertEqual(reader.probe.call_count, len(videos) + 1)
        self.assertEqual(len(inspector.cache), len(videos))

    def test_cache_bounds_and_eviction(self):
        item = LocalMediaInspector()
        item.MAX_ENTRIES = 2
        for name in ('a', 'b'):
            item._remember(name, 1, {'status': 'ok'})
        self.assertIsNotNone(item._lookup('a', 1))
        item._remember('c', 1, {'status': 'ok'})
        self.assertEqual(list(item.cache), ['a', 'c'])
        item.MAX_BYTES = 800
        item._remember('d', 1, {'status': 'ok'})
        self.assertLessEqual(item.cache_bytes, item.MAX_BYTES)
        item._remember('e', 1, {'oversize': 'x' * 1000})
        self.assertIsNone(item._lookup('e', 1))
        self.assertIsNone(item._lookup('d', 2))
        self.assertEqual(item.cache_bytes, 0)

    def test_detail_beyond_initial_page_keeps_evidence(self):
        videos = [Path(f'Series.S01E{i:03}.mkv') for i in range(1, 47)]
        subtitles = [p.with_suffix('.en.srt') for p in videos]
        plan = ReviewPlan(videos, subtitles, exists=lambda _: False)
        data = ReviewData(plan, str)
        details = data.detail_header(45)
        evidence = data.detail_entries(45, 'basis')
        self.assertTrue(any('S01E46' in line for line in evidence))
        self.assertEqual(details['detailCounts']['basis'], len(evidence))
        self.assertEqual(data.detail_page(45, 'basis')['entries'], evidence[:20])

    def test_duplicate_stream_cancellation_and_stale_mark(self):
        fs = LocalFilesystem()
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            film = root / 'film.mkv'
            film.write_bytes(b'f' * 2100000)
            mark = fs.file_mark(film)
            with self.assertRaises(ScanCancelled):
                fs.content_digest(film, root, mark, sample=False,
                                  should_stop=Mock(side_effect=[False, False, True]))
            film.write_bytes(b'x')
            with self.assertRaises(ValueError):
                fs.content_digest(film, root, mark, sample=False, should_stop=lambda: False)
