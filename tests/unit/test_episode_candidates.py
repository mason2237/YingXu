"""The fast path must preserve all candidates that could change a pairing."""
from pathlib import Path
import unittest

from yingxu.domain.matching import EpisodeCandidates, MATCH_THRESHOLD, ScanCancelled, similarity
from yingxu.domain.review import ReviewPlan


class EpisodeCandidateTests(unittest.TestCase):
    markers = ('S01E01', '1x01', 'S02E01', 'E01', '第1集', 'Episode 2', '1x01x02', 'S01E01-E02',
               'S01E02-E01', 'S01E01.S02E02', 'S00E00', 'S01E003', 'Ｓ０１Ｅ０１', '2024.07.15', 'Part 2', '')

    def test_order_and_positive_candidates_are_preserved(self):
        subs = [Path('Harbor.' + name + suffix) for name in self.markers
                for suffix in ('.en.sdh.srt', '.chs.ass', '.srt')]
        index = EpisodeCandidates(subs)
        for name in self.markers:
            video = Path('Harbor.' + name + '.1080p.mkv')
            with self.subTest(name=name):
                eligible = list(index.for_video(video))
                self.assertEqual(eligible, sorted(set(eligible)))
                expected = [i for i, sub in enumerate(subs) if similarity(video, sub) > MATCH_THRESHOLD]
                self.assertEqual([i for i in eligible if similarity(video, subs[i]) > MATCH_THRESHOLD], expected)

    def test_untagged_and_ambiguous_variants_stay_available_for_review(self):
        video = Path('Harbor.S01E01.1080p.mkv')
        subs = [Path(name) for name in ('Harbor.S01E02.chs.srt', 'Harbor.S01E01.chs.srt',
                                        'Harbor.S01E01.en.srt', 'Harbor.srt', 'Harbor.S01E01.en.sdh.srt')]
        plan = ReviewPlan([video], subs, exists=lambda _: False)
        self.assertEqual({m.source for m in plan.rows[0].matches}, {subs[1], subs[2], subs[4]})
        self.assertEqual({sub for sub, *_ in plan.candidates(0)}, set(subs))

    def test_build_can_be_cancelled(self):
        with self.assertRaises(ScanCancelled):
            EpisodeCandidates([Path('movie.srt')], should_stop=lambda: True)

    def test_unnumbered_movie_shortlist_preserves_first_perfect_tie(self):
        import random
        import string
        rng = random.Random(5678)
        for width in [7, 11, 12, 13, 24, 25, 26, 35, 75, 164]:
            title = ''.join(rng.choices(string.ascii_lowercase, k=width))
            video = Path('Movie', title + '.mkv')
            subs = []
            for _ in range(90):
                variant = title
                for _ in range(rng.randint(1, max(2, width // 12 + 1))):
                    i = rng.randrange(len(variant))
                    char = rng.choice(string.ascii_lowercase)
                    variant = rng.choice([variant[:i]+variant[i+1:], variant[:i]+char+variant[i:],
                                          variant[:i]+char+variant[i+1:]])
                subs.append(Path(rng.choice(['Movie', 'Elsewhere']), variant + '.chs.srt'))
            subs.append(Path('Elsewhere', title + '.en.srt'))
            index = EpisodeCandidates(subs)
            shortlist = list(index.best_candidates(video, lambda _: True))
            perfect = [idx for idx, sub in enumerate(subs) if similarity(video, sub) == 1]
            self.assertTrue(set(perfect) <= set(shortlist), (width, perfect, shortlist))
            self.assertEqual(shortlist, sorted(set(shortlist)))
            self.assertEqual(list(index.best_candidates(video, lambda _: False)), list(index.for_video(video)))

    def test_bulk_untagged_and_second_language_match_exhaustive(self):
        from unittest.mock import patch
        import string
        import random
        rng = random.Random(56789)
        stems = [''.join(rng.choices(string.ascii_lowercase, k=rng.randint(14, 40))) for _ in range(72)]
        videos = [Path('Media', name + '.mkv') for name in stems]
        subs = [Path('Media', name + '.' + tag + '.srt') for name in reversed(stems) for tag in ('chs', 'en')]
        # Extra video must fall back after the only exact match was taken.
        videos.append(Path('Another', stems[0] + '.mkv'))
        subs.insert(0, Path('Media', stems[2] + 'X.chs.srt'))
        subs.append(Path('Media', stems[0] + 'ALT.en.srt'))

        def result():
            plan = ReviewPlan(videos, subs, exists=lambda _: False)
            return [[(m.source, m.target, m.score, m.needs_review) for m in row.matches] for row in plan.rows]

        fast = result()
        with patch.object(EpisodeCandidates, 'best_candidates',
                          lambda obj, video, *args: obj.for_video(video)):
            self.assertEqual(result(), fast)
