"""In-memory review plan. Scanning and review never mutate media files."""
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
import os

from .matching import (AUTO_APPLY_THRESHOLD, MATCH_THRESHOLD, EpisodeCandidates, check_cancelled,
                       is_same_path, similarity)
from .planning import primary_matches, destination_for
from .subtitle_variants import VERSION as REVIEW_MODEL, variant_of
from .match_assessment import AssessmentIndex
from .episode_packs import EpisodeIndex


MAX_FOLDERS = 128


def folder_captions(roots):
    """Distinguish identical season folder names without showing long absolute paths."""
    names = [root.name or str(root) for root in roots]
    counts = Counter(name.casefold() for name in names)
    return tuple(f'{root.parent.name} / {name}' if counts[name.casefold()] > 1 and root.parent.name else name
                 for root, name in zip(roots, names))


def language_of(path: Path) -> str:
    return variant_of(path).language_label


def path_key(path: Path) -> str:
    return os.path.normcase(os.path.abspath(path)).casefold()


@dataclass(slots=True)
class ReviewMatch:
    source: Path
    target: Path | None = None
    score: float = 0.0
    manual: bool = False
    confirmed: bool = False
    needs_review: bool = False


@dataclass(slots=True)
class ReviewRow:
    video: Path
    matches: list[ReviewMatch] = field(default_factory=list)
    skipped: bool = False
    embedded: dict = field(default_factory=dict)
    embedded_ignored: bool = False

    @property
    def uses_embedded(self):
        return bool(self.embedded.get("satisfied") and not self.embedded_ignored and not self.matches)


class ReviewPlan:
    def __init__(self, videos: list[Path], subtitles: list[Path], move: bool = False,
                 *, exists, should_stop=None, progress=None, embedded=None, folders=()):
        self._exists = exists
        self.folders = tuple(folders)
        self.folder_captions = folder_captions(self.folders)
        self.videos = tuple(videos)
        self.subtitles = tuple(subtitles)
        self.move = move
        # Only explicitly imported cache files use the video directory when move=False.
        self.imported = {}
        # Opportunistic suggestions are not part of the draft or a file operation.
        self.inbox = {}
        self._episodes = None
        # Suggestions stage a new association, while the original file stays untouched.
        self.upgrades = {}
        self.identities = {}
        self.rows = [ReviewRow(video, embedded=(embedded or {}).get(path_key(video), {})) for video in videos]
        self.reindex(should_stop)
        self._seed(should_stop, progress)
        self._replan(should_stop)

    def reindex(self, should_stop=None):
        """Independent roots never compete, even for identical releases or languages."""
        self.scopes = {}
        self._local = defaultdict(list)
        if len(self.folders) > 1:
            roots = {path: i for i, path in enumerate(self.folders)}
            for path in (*self.videos, *self.subtitles):
                check_cancelled(should_stop)
                info = self.imported.get(path_key(path))
                if info is not None:
                    index = info.get('rowIndex')
                    if index is not None and (type(index) is not int or not 0 <= index < len(self.videos)):
                        raise ValueError("导入字幕的来源视频已失效。")
                    # A loose import is offered manually only, outside automatic matching.
                    self.scopes[path] = self.scopes[self.videos[index]] if index is not None else None
                    continue
                scope = next((roots[parent] for parent in path.parents if parent in roots), None)
                if scope is None:
                    raise ValueError("文件不属于已选文件夹。")
                self.scopes[path] = scope
            for sub in self.subtitles:
                self._local[self.scope(sub)].append(sub)
        self.assessment = AssessmentIndex([row.video for row in self.rows if not row.uses_embedded],
                                          self.subtitles, should_stop, scopes=self.scopes)

    def scope(self, path):
        return self.scopes.get(path, 0)

    @property
    def episodes(self):
        if self._episodes is None:
            self._episodes = EpisodeIndex(self.videos)
        return self._episodes

    def candidate_for(self, index, path):
        info = self.imported.get(path_key(path))
        return not info or info.get('operation') != 'episode' or info['rowIndex'] == index

    def subtitles_for(self, video, *, manual=False):
        if not self.scopes:
            return self.subtitles
        local = self._local.get(self.scope(video), ())
        if manual and None in self._local:
            return (*local, *self._local[None])
        return local

    def _seed(self, should_stop=None, progress=None):
        groups = defaultdict(list)
        for row in self.rows:
            if not row.uses_embedded:
                groups[self.scope(row.video)].append(row)
        total = sum(map(len, groups.values()))
        offset = 0
        for rows in groups.values():
            check_cancelled(should_stop)
            report = (lambda done, _size: progress(offset + done, total, "matching")) if progress else None
            selected = primary_matches([row.video for row in rows], self.subtitles_for(rows[0].video),
                                       self.assessment, should_stop, report)
            for row, (_, subtitle, score, pending) in zip(rows, selected, strict=True):
                if subtitle:
                    row.matches.append(ReviewMatch(subtitle, score=score, needs_review=pending))
            offset += len(rows)
        # Add distinct, explicitly tagged languages only when the episode and
        # similarity checks pass. Unmarked/duplicate-language files stay candidates.
        used = {path_key(match.source) for row in self.rows for match in row.matches}
        # Index only unassigned subtitles with a distinct language/purpose.
        # This avoids re-sorting the entire collection for each episode.
        extras = defaultdict(list)
        for sub in self.subtitles:
            check_cancelled(should_stop)
            key = path_key(sub)
            if key in used:
                continue
            variant = variant_of(sub)
            if variant.languages and not variant.ambiguous:
                extras[self.scope(sub)].append((sub, key, variant.key))
        indexes = {scope: EpisodeCandidates((sub for sub, _, _ in values), should_stop)
                   for scope, values in extras.items()}
        variant_sets = {scope: {variant for _, _, variant in values} for scope, values in extras.items()}
        for index, row in enumerate(self.rows):
            check_cancelled(should_stop)
            if progress:
                progress(index, len(self.rows), "languages")
            if not row.matches:
                continue
            scope = self.scope(row.video)
            if scope not in indexes:
                continue
            variants = {variant_of(match.source).key for match in row.matches}
            options = []
            missing = variant_sets[scope] - variants
            if not missing:
                continue

            def all_exact(positions):
                available = {extras[scope][pos][2] for pos in positions if extras[scope][pos][1] not in used}
                return missing <= available

            for pos in indexes[scope].best_candidates(row.video, all_exact, should_stop):
                check_cancelled(should_stop)
                sub, key, variant = extras[scope][pos]
                if variant in variants or key in used:
                    continue
                score = similarity(row.video, sub)
                if score > MATCH_THRESHOLD:
                    options.append((sub, key, variant, score))
            options.sort(key=lambda entry: (-entry[3], str(entry[0]).casefold()))
            for sub, key, variant, score in options:
                check_cancelled(should_stop)
                if variant in variants or key in used:
                    continue
                row.matches.append(ReviewMatch(sub, score=score, needs_review=not self.assessment.assess(row.video, sub).auto_eligible))
                variants.add(variant)
                used.add(key)

        if progress:
            progress(len(self.rows), len(self.rows), "languages")

    def _replan(self, should_stop=None):
        reserved: set[str] = set()
        self._owners: dict[str, int] = {}
        for index, row in enumerate(self.rows):
            check_cancelled(should_stop)
            for match in row.matches:
                key = path_key(match.source)
                self._owners[key] = index
                match.target = destination_for(row.video, match.source, reserved,
                                               self.move or key in self.imported or key in self.upgrades, exists=self._exists)
                reserved.add(path_key(match.target))

    def owner(self, subtitle: Path) -> int | None:
        return self._owners.get(path_key(subtitle))

    def add_imports(self, entries, *, suggest=True):
        """Register prepared files; only an unambiguous empty row gets a pending match."""
        grouped = {}
        new_paths = []
        known = {path_key(sub) for sub in self.subtitles}
        for path, metadata in entries:
            if path_key(path) in known:
                raise ValueError("这份字幕已经导入。")
            known.add(path_key(path))
            self.imported[path_key(path)] = metadata
            new_paths.append(path)
            if metadata["rowIndex"] is not None:
                grouped.setdefault(metadata["rowIndex"], []).append(path)
        self.subtitles += tuple(new_paths)
        self.reindex()
        assigned = 0
        for index, paths in grouped.items():
            row = self.rows[index]
            if suggest and len(paths) == 1 and not row.matches and not row.skipped and not row.uses_embedded:
                row.matches.append(ReviewMatch(paths[0], score=similarity(row.video, paths[0]), manual=True))
                assigned += 1
        self._replan()
        return assigned

    def candidates(self, index: int, extra=()):
        row = self.rows[index]
        choices = [sub for sub in self.subtitles_for(row.video, manual=True)
                   if not self.imported or self.candidate_for(index, sub)]
        choices.extend(extra)
        return sorted(((sub, similarity(row.video, sub), self.owner(sub), language_of(sub))
                       for sub in choices), key=lambda item: (-item[1], str(item[0]).casefold()))

    def assign(self, index: int, subtitle: Path, replace: Path | None = None):
        if (index < 0 or index >= len(self.rows) or not self.candidate_for(index, subtitle)
                or subtitle not in self.subtitles_for(self.rows[index].video, manual=True)):
            raise ValueError("字幕不属于当前扫描结果")
        owner = self.owner(subtitle)
        if owner is not None and owner != index:
            raise ValueError("这份字幕已经分配给另一个视频")
        row = self.rows[index]
        if replace is not None and not any(match.source == replace for match in row.matches):
            raise ValueError("要替换的字幕不属于当前视频")
        if owner == index and subtitle != replace:
            raise ValueError("这份字幕已在当前视频的匹配列表中")
        variant = variant_of(subtitle)
        if any(variant_of(match.source).key == variant.key and match.source != replace for match in row.matches):
            raise ValueError("同一种语言和用途已经关联字幕，请先更换或移除原字幕")
        if replace is not None:
            row.matches = [match for match in row.matches if match.source != replace]
            self.upgrades.pop(path_key(replace),None)
        row.matches.append(ReviewMatch(subtitle, score=similarity(row.video, subtitle), manual=True))
        if row.embedded.get("satisfied"):
            row.embedded_ignored = True
        row.skipped = False
        self._replan()

    def remove(self, index: int, subtitle: Path):
        row = self.rows[index]
        row.matches = [match for match in row.matches if match.source != subtitle]
        self.upgrades.pop(path_key(subtitle),None)
        self._replan()

    def confirm(self, index: int):
        row = self.rows[index]
        if not row.matches:
            raise ValueError("请先为视频选择字幕")
        row.skipped = False
        for match in row.matches:
            match.confirmed = True

    def skip(self, index: int, value: bool = True):
        self.rows[index].skipped = value

    def use_embedded(self, index: int, use: bool):
        row = self.rows[index]
        if not row.embedded.get("satisfied"):
            raise ValueError("当前内嵌字幕语言尚未符合要求，请先核对语言设置并重新扫描。")
        row.embedded_ignored = not use
        if use:
            row.matches.clear()
        row.skipped = False
        self._replan()

    def state(self, index: int) -> str:
        row = self.rows[index]
        if row.skipped:
            return "已跳过"
        if row.uses_embedded:
            return "已符合"
        if not row.matches:
            return "未匹配"
        if any(not match.confirmed and (match.manual or match.needs_review or variant_of(match.source).ambiguous or match.score < AUTO_APPLY_THRESHOLD)
               for match in row.matches):
            return "需确认"
        if all(is_same_path(match.source, match.target) for match in row.matches):
            return "已符合"
        return "待整理"

    def fork(self, index_only=None):
        """Copy writable rows, retaining immutable paths and readonly metadata."""
        from copy import copy
        result = copy(self)
        result.rows = list(self.rows)
        for index, row in enumerate(self.rows):
            if index_only is None or index == index_only:
                cloned = copy(row)
                cloned.matches = [copy(match) for match in row.matches]
                result.rows[index] = cloned
        result.imported = dict(self.imported)
        result.upgrades = dict(self.upgrades)
        result.identities = dict(self.identities)
        result._owners = dict(self._owners)
        return result
