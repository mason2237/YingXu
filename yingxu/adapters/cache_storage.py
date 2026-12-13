"""Local, single-use cleanup plans. Paths and file identities stay in the backend."""
import os
import re
from uuid import uuid4

from .subtitle_artifacts import cache_stamp
from .subtitle_imports import private_path
from ..domain.errors import ProtocolError
from ..domain.matching import check_cancelled


def summary():
    return {'total': 0, 'available': 0, 'files': 0}


def key(path):
    return os.path.normcase(os.path.abspath(path))


class CacheStorage:
    def __init__(self, artifacts, speech):
        self.artifacts = artifacts
        self.speech = speech
        self.plan = None

    def inspect(self, protected, stop):
        self.plan = None
        ticket = uuid4().hex
        subtitles, speech = {}, {}
        pinned = {key(path) for path in protected}
        sub, audio = summary(), summary()
        for record in self.artifacts.list():
            check_cancelled(stop)
            identifier = record['id']
            ready = record['imported'] and record['status'] in {'ready', 'compacted'}
            for path, expected in self.artifacts.payloads(record):
                if not path.is_file():
                    continue
                private_path(path, self.artifacts.directory(identifier))
                stamp = cache_stamp(path)
                sub['total'] += stamp[2]
                if ready and expected and key(path) not in pinned and stamp[4] == 1:
                    subtitles.setdefault(identifier, {})[path] = stamp
                    sub['available'] += stamp[2]
                    sub['files'] += 1
        root = private_path(self.speech.root, self.speech.root)
        for path in root.iterdir():
            check_cancelled(stop)
            if not re.fullmatch(r'[a-f0-9]{64}\.(npy|json|tmp|part)', path.name) or not path.is_file():
                continue
            private_path(path, root)
            stamp = cache_stamp(path)
            audio['total'] += stamp[2]
            if stamp[4] == 1:
                speech[path] = stamp
                audio['available'] += stamp[2]
                audio['files'] += 1
        self.plan = ticket, subtitles, speech
        return {'ticket': ticket, 'subtitles': sub, 'speech': audio}

    def clear(self, params, protected, stop):
        if not params['acknowledged'] or not (params['subtitles'] or params['speech']):
            raise ProtocolError('CONFIRMATION_REQUIRED', '请确认所选清理项目。')
        if not self.plan or params['ticket'] != self.plan[0]:
            raise ProtocolError('STALE_CACHE', '缓存清单已失效，请刷新。')
        _, subtitles, speech = self.plan
        self.plan = None
        released = skipped = 0
        if params['speech']:
            for path, stamp in speech.items():
                check_cancelled(stop)
                try:
                    private_path(path, self.speech.root)
                    if os.name == 'nt':
                        from .windows_files import WindowsFile
                        with WindowsFile(path, delete=True) as handle:
                            if cache_stamp(path) != stamp:
                                skipped += 1
                                continue
                            handle.remove()
                    elif cache_stamp(path) == stamp:
                        path.unlink()
                    else:
                        skipped += 1
                        continue
                    released += stamp[2]
                except (OSError, ValueError, ProtocolError):
                    skipped += 1
        if params['subtitles']:
            for identifier, approved in subtitles.items():
                check_cancelled(stop)
                try:
                    result = self.artifacts.compact(identifier, protected, stop, approved=approved)
                    released += result['releasedBytes']
                except (OSError, ProtocolError, ValueError):
                    # Other receipts can still be processed if one file is locked.
                    pass
                skipped += sum(path.exists() for path in approved)
        return {'released': released, 'skipped': skipped}
