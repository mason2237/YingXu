"""Bounded MediaInfo reads and a small identity-keyed metadata cache."""
from collections import OrderedDict
import json
import sys

from ..domain.matching import check_cancelled
from ..domain.media import assess
from ..domain.review import path_key
from .mediainfo import ProbeSession


class LocalMediaInspector:
    # One compact, option-independent record per path. Only successful
    # probes are reusable, and the filesystem identity must match on each hit.
    MAX_ENTRIES = 12000
    MAX_BYTES = 12 * 1024 * 1024

    def __init__(self):
        self.cache = OrderedDict()
        self.cache_bytes = 0

    def _lookup(self, key, mark):
        item = self.cache.get(key)
        if item is None:
            return None
        cached_mark, payload, weight = item
        if cached_mark != mark:
            del self.cache[key]
            self.cache_bytes -= weight
            return None
        self.cache.move_to_end(key)
        return json.loads(payload)

    def _remember(self, key, mark, info):
        payload = json.dumps(info, separators=(',', ':')).encode('ascii')
        # Include a conservative allowance for the mark, index and tuple.
        weight = sys.getsizeof(payload) + sys.getsizeof(key) + 512
        if weight > self.MAX_BYTES:
            return
        if key in self.cache:
            self.cache_bytes -= self.cache.pop(key)[2]
        self.cache[key] = mark, payload, weight
        self.cache_bytes += weight
        while len(self.cache) > self.MAX_ENTRIES or self.cache_bytes > self.MAX_BYTES:
            self.cache_bytes -= self.cache.popitem(last=False)[1][2]

    def inspect(self, videos, options, filesystem, stop, report):
        result = {}
        with ProbeSession(stop.is_set) as reader:
            for index, video in enumerate(videos):
                check_cancelled(stop.is_set)
                info = {'status': 'disabled', 'tracks': []}
                if options['enabled']:
                    report(index, len(videos), f'检查内嵌字幕 · {index+1} / {len(videos)}', 'embedded')
                    try:
                        mark = filesystem.file_mark(video)
                        key = path_key(video)
                        info = self._lookup(key, mark)
                        if info is None:
                            info = reader.probe(video)
                            if filesystem.file_mark(video) != mark:
                                raise ValueError('读取时视频发生变化，请重新扫描。')
                            if info['status'] == 'ok':
                                self._remember(key, mark, info)
                    except (OSError, ValueError) as error:
                        info = {'status': 'error', 'tracks': [], 'error': str(error)}
                result[path_key(video)] = assess(info, options)
        return result
