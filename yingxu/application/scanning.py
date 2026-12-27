"""Read inventory and metadata through ports, then build the existing review rules."""
from ..domain.matching import check_cancelled
from ..domain.review import ReviewPlan
from ..ports.workspace import Filesystem, MediaInspector
from .reviewing import ReviewData


def scan(folder, mark, options, embedded_options, revision, register,
         filesystem: Filesystem, inspector: MediaInspector, worker, recognition=None, *, folders=(), inbox=None):
    warnings = []
    warning_count = 0

    def warning(error):
        nonlocal warning_count
        warning_count += 1
        if len(warnings) < 50:
            warnings.append(str(error))

    folders = folders or ((folder, mark),)
    roots = tuple(root for root, _ in folders)
    separate = {'separate_roots': frozenset(roots)} if len(roots) > 1 and options['recursive'] else {}
    videos, subtitles = [], []
    visited = 0

    def inside(paths, root):
        accepted = []
        for path in paths:
            check_cancelled(worker.stop.is_set)
            try:
                if filesystem.inside(path, root):
                    accepted.append(path)
                else:
                    warning(f'跳过链接或目录外文件：{path.name}')
            except OSError as error:
                warning(error)
        return accepted

    for number, root in enumerate(roots, 1):
        check_cancelled(worker.stop.is_set)
        prefix = f'文件夹 {number}/{len(roots)} · ' if len(roots) > 1 else ''
        count = 0

        def report(done, movies, subs):
            nonlocal count
            count = done
            worker.report(visited + done, None,
                          f'{prefix}已读取 {visited + done} 项 · {len(videos) + movies} 个视频 · {len(subtitles) + subs} 份字幕',
                          'collect')

        found, tracks = filesystem.collect(root, options['recursive'], should_stop=worker.stop.is_set,
                                           on_error=warning, progress=report, **separate)
        visited += count
        videos.extend(inside(found, root))
        subtitles.extend(inside(tracks, root))

    embedded = inspector.inspect(videos, embedded_options, filesystem, worker.stop, worker.report)
    if any(filesystem.directory_mark(root) != expected for root, expected in folders):
        raise ValueError('扫描时目录已变化，请重新选择。')
    review = ReviewPlan(
        videos, subtitles, options['move'], exists=filesystem.exists, folders=roots,
        should_stop=worker.stop.is_set, embedded=embedded,
        progress=lambda done, total, phase: worker.report(done, total, f'计算匹配 · {done} / {total}', phase),
    )
    check_cancelled(worker.stop.is_set)
    if inbox:
        review.inbox = inbox(review, worker.stop.is_set)
    data = ReviewData(review, register, revision=revision, warnings=warnings, recognition=recognition)
    data.warning_count = warning_count
    return data
