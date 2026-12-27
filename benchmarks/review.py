"""Time the pure review constructor, recording the actual choices for comparison."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import platform
import statistics
import sys
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT, help='Checkout to measure')
    parser.add_argument('--size', type=int, default=240)
    parser.add_argument('--repeats', type=int, default=5)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if not 1 <= args.size <= 8000 or not 1 <= args.repeats <= 30:
        parser.error('size must be 1..8000 and repeats 1..30')
    sys.path.insert(0, str(args.root.resolve()))
    from yingxu.domain.review import ReviewPlan

    stems = [f'Harbor.S{i // 100 + 1:02}E{i % 100 + 1:03}' for i in range(args.size)]
    videos = [Path('Media', stem + '.1080p.WEB-DL.mkv') for stem in stems]
    subs = [Path('Media', stem + '.' + lang + '.srt') for stem in stems for lang in ('chs', 'en')]
    times = []
    for trial in range(args.repeats + 1):
        start = perf_counter()
        plan = ReviewPlan(videos, subs, exists=lambda _: False)
        elapsed = (perf_counter() - start) * 1000
        if trial:
            times.append(round(elapsed, 3))
    records = [[row.video.name, plan.state(i), [[m.source.name, m.target.name, m.score, m.needs_review]
                                                for m in row.matches]] for i, row in enumerate(plan.rows)]
    report = dict(python=platform.python_version(), os=platform.system(), videos=len(videos), subtitles=len(subs),
                  assigned=sum(len(row.matches) for row in plan.rows), timesMs=times,
                  medianMs=statistics.median(times), choicesSha256=sha256(json.dumps(records).encode()).hexdigest())
    if args.output:
        args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf8')
    print(json.dumps(report))


if __name__ == '__main__':
    main()
