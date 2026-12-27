"""On-demand duplicate reports for local scan members only. Never modify a file."""
from collections import defaultdict
from uuid import uuid4

from ..domain.errors import ProtocolError
from ..domain.matching import check_cancelled
from ..domain.review import path_key


class DuplicateReport:
    def __init__(self, workspace):
        self.workspace = workspace
        self.clear()

    def clear(self):
        self.snapshot = None
        self.rows = ()

    def dispatch(self, action, params):
        owner = self.workspace
        data = owner.require_review(params)
        if action == 'duplicates.page':
            if self.snapshot != (data.scan_id, data.revision, params['reportId']):
                raise ProtocolError('STALE_REVIEW', '文件清单有变化，请重新查重。')
            offset = params.get('offset', 0)
            return {'rows': list(self.rows[offset:offset+params.get('limit', 20)]),
                    'offset': offset, 'total': len(self.rows)}
        roots = tuple(owner.folders)
        def complete(result):
            rows, stats = result
            if owner.data is not data:
                raise ProtocolError('STALE_REVIEW', '文件清单有变化，请重新查重。')
            identifier = uuid4().hex
            self.snapshot = (data.scan_id, data.revision, identifier)
            self.rows = rows
            return {**stats, 'reportId': identifier, 'total': len(rows)}
        return owner.launch('duplicates', lambda worker: self.check(
            data.review, roots, params['includeVideos'], worker), complete, '正在查找重复文件…')

    def check(self, review, roots, include_videos, worker):
        fs = self.workspace.fs
        stop = worker.stop.is_set
        sizes = defaultdict(list)
        ignored = checked = 0
        files = [('subtitle', p) for p in review.subtitles
                 if not review.imported or path_key(p) not in review.imported]
        if include_videos:
            files.extend(('video', p) for p in review.videos)
        def check_roots():
            for root, expected in roots:
                check_cancelled(stop)
                if fs.directory_mark(root) != expected:
                    raise ProtocolError('STALE_REVIEW', '目录已变化，请重新扫描。')
        check_roots()
        for i, (kind, p) in enumerate(files):
            check_cancelled(stop)
            if i % 64 == 0:
                worker.report(i, len(files), f'核对文件大小 · {i} / {len(files)}', 'sizes')
            try:
                scope = review.scope(p)
                if type(scope) is not int or not 0 <= scope < len(roots):
                    ignored += 1
                    continue
                mark = fs.file_mark(p)
                if not mark.size:
                    ignored += 1
                    continue
                root = roots[scope][0]
                sizes[kind, mark.size].append((p, root, mark))
            except (OSError, ValueError, RuntimeError):
                ignored += 1
        # Only read non-empty files of the same media kind and size. Large files
        # with different first/last blocks never require full sequential reads.
        candidates = [(key, group) for key, group in sizes.items() if len(group) > 1]
        total = sum(len(group) for _, group in candidates)
        groups = []
        done = 0
        def verify(group, sample):
            nonlocal ignored, checked, done
            matches = defaultdict(list)
            for path, root, mark in group:
                check_cancelled(stop)
                worker.report(done, total, f'核对内容 · {done} / {total} · {path.name}', 'digest')
                try:
                    signature = fs.content_digest(path, root, mark, sample=sample, should_stop=stop)
                except (OSError, ValueError, RuntimeError):
                    ignored += 1
                    done += 1
                    continue
                matches[signature].append((path, root, mark))
                if not sample:
                    done += 1
                    checked += 1
            return matches.values()

        for (kind, size), group in candidates:
            check_cancelled(stop)
            if size > 1024 * 1024:
                portions = verify(group, True)
            else:
                portions = [group]
            for portion in portions:
                if len(portion) < 2:
                    done += len(portion)
                    continue
                for matched in verify(portion, False):
                    if len(matched) > 1:
                        groups.append((kind, size, matched))
        check_roots()
        rows = []
        published = 0
        for kind, size, group in sorted(groups, key=lambda g: -g[1]):
            current = []
            for p, root, mark in group:
                check_cancelled(stop)
                try:
                    if fs.file_mark(p) != mark or not fs.inside(p, root):
                        ignored += 1
                        continue
                except (OSError, ValueError, RuntimeError):
                    ignored += 1
                    continue
                current.append(p)
            if len(current) < 2:
                continue
            published += 1
            for p in current:
                rows.append({'group': published, 'copies': len(current), 'size': size,
                             'name': p.name, 'displayPath': str(p), 'kind': kind,
                             'fileId': self.workspace.register(p)})
        worker.report(total, total, '查重完成', 'digest')
        return tuple(rows), {'groups': published, 'ignored': ignored, 'examined': len(files),
                             'verified': checked, 'includeVideos': include_videos}
