"""Display DTOs over the existing ReviewPlan; no filesystem mutation here."""
from collections import Counter
from copy import copy, deepcopy
from pathlib import Path
import re
from uuid import uuid4

from ..domain.matching import episode_conflict, episode_identity, extract_episode, is_same_path
from ..domain.review import ReviewPlan, language_of, path_key
from ..domain.errors import ProtocolError
from ..domain.subtitle_variants import variant_of
from ..domain.match_assessment import POLICY_VERSION
from ..domain.releases import parse_release
from .recognition import Recognition


def episode(path):
    key = episode_identity(path.stem)
    if key is None:
        return "未识别集数"
    if not key.complete:
        return "季集范围需核对"
    numbers = sorted(key.episodes)
    return (f"S{key.season:02d}" + "".join(f"E{number:02d}" for number in numbers)
            if key.season is not None else "第 " + "、".join(map(str, numbers)) + " 集")


def natural(value):
    return tuple((1, int(part)) if part.isdecimal() else (0, part.casefold())
                 for part in re.split(r"(\d+)", value))


class ReviewData:
    def __init__(self, review: ReviewPlan, register, *, scan_id=None, revision=1, warnings=(), recognition=None):
        self.review, self.register = review, register
        self.exists = review._exists
        self.scan_id, self.revision = scan_id or uuid4().hex, revision
        self.scan_warnings = list(warnings)
        self.warning_count = len(self.scan_warnings)
        self.subtitle_ids = {register(path): path for path in review.subtitles}
        self._query_cache = self._candidate_page = None
        self.recognition = recognition or Recognition()
        self.rebuild()

    def rebuild(self, indices=None):
        self._candidate_page = None
        imported_counts = Counter(item["rowIndex"] for item in self.review.imported.values())
        rows = list(self.rows) if indices is not None else [None] * len(self.review.rows)
        for index in (indices if indices is not None else range(len(self.review.rows))):
            row = self.review.rows[index]
            subtitles, warnings = [], []
            for match in row.matches:
                variant = variant_of(match.source)
                target = match.target
                if target and not is_same_path(match.source, target) and self.exists(target):
                    warnings.append({"code":"TARGET_EXISTS", "message":f"目标名称已被占用：{target.name}。请重新扫描。"})
                subtitles.append({"subtitleId":self.register(match.source), "name":match.source.name,
                    "displayPath":str(match.source), "targetName":target.name if target else "",
                    "targetPath":str(target) if target else "", "language":language_of(match.source),
                    "variantKey":variant.key, "variantLabel":variant.label,
                    "score":match.score, "manual":match.manual, "confirmed":match.confirmed,
                    "imported":path_key(match.source) in self.review.imported})
                upgrade=self.review.upgrades.get(path_key(match.source))
                if upgrade:
                    subtitles[-1]['preservedOriginal']=Path(upgrade['original']).name
            imported_count = imported_counts[index] + sum(
                path_key(path) not in self.review.imported for path in self.review.inbox.get(index, ()))
            # Populate the initial page immediately. Large scans need only
            # display summaries until the user inspects another row.
            basis = self._basis(row, imported_count) if index < 20 else None
            rows[index] = {"rowId":f"video-{index+1}", "video":{"fileId":self.register(row.video),
                "name":row.video.name, "displayPath":str(row.video), "extension":row.video.suffix.casefold()},
                "state":self.review.state(index), "matchCount":len(subtitles), "subtitles":subtitles,
                "warnings":warnings, "episode":episode(row.video), "basis":basis,
                "embedded": {**row.embedded, "active": row.uses_embedded, "ignored": row.embedded_ignored},
                "embeddedSatisfied": row.uses_embedded,
                "importedCandidateCount":imported_count}
            if len(self.review.folders) > 1:
                number = self.review.scope(row.video)
                rows[index]['video']['folderLabel'] = f'{number + 1:02} · {self.review.folder_captions[number]}'
            rows[index]['matchPolicy']=POLICY_VERSION
        self.rows = rows
        self.by_id = {row["rowId"]:index for index, row in enumerate(rows)}
        self.counts = dict(Counter(self.state(row) for row in rows)); self.counts["all"] = len(rows)
        self.subtitle_count = sum(len(row["subtitles"]) for row in rows)
        self.embedded_count = sum(row.uses_embedded and not row.skipped for row in self.review.rows)
        self.search_text = {row["rowId"]:" ".join([row["video"]["name"], row["video"].get("folderLabel", ""),
            *[sub[key] for sub in row["subtitles"] for key in ("name","targetName")]]).casefold() for row in rows}
        self._query_cache = None

    @staticmethod
    def state(row):
        return "已跳过" if row["state"] == "已跳过" else "存在冲突" if row["warnings"] else row["state"]

    def index(self, row_id):
        if row_id not in self.by_id:
            raise ProtocolError("NOT_FOUND", "视频不属于当前扫描结果。")
        return self.by_id[row_id]

    def _basis(self, row, imported_count):
        basis = [f"已识别 · {episode(row.video)}"] if extract_episode(row.video.stem) else []
        basis.extend(self.recognition.lines(row.video.name))
        if identity:=self.review.identities.get(path_key(row.video)):
            basis.append(f"当前作品人工标识 · {identity['kind']} · IMDb {identity['id']}，不会传播给相邻文件")
        for match in row.matches:
            assessment=self.review.assessment.assess(row.video,match.source)
            basis.extend(f'{match.source.name} · {text}' for text in (*assessment.evidence,*assessment.why_review))
        for rank,path in enumerate(self.review.assessment.leaders(row.video),1):
            assessment=self.review.assessment.assess(row.video,path)
            margins=' / '.join(f'{label} {value*100:+.1f} 分' for label,value in
                (('视频侧差距',assessment.video_margin),('字幕侧差距',assessment.subtitle_margin)) if value is not None)
            basis.append(f'同版分组候选 {rank} · {path.name} · 匹配分 {assessment.score*100:.1f}'+(f' · {margins}' if margins else ''))
        if any(match.needs_review and not match.confirmed for match in row.matches):
            basis.append('识别模型已升级，原关联已保留；请重新核对并确认')
        if not row.uses_embedded:
            basis.append("评分来自原有文件名相似度算法，不代表准确概率")
        if row.embedded:
            basis.append("已手动选择继续处理外挂字幕，当前不按内嵌字幕通过。" if row.embedded_ignored else row.embedded["reason"])
            if row.uses_embedded:
                basis.append("语言依据字幕轨标签或标题；只读取信息，不导出字幕或改动视频")
        if any(match.manual for match in row.matches):
            basis.append("人工指定保留原评分，核对后确认")
        for match in row.matches:
            if upgrade:=self.review.upgrades.get(path_key(match.source)):
                basis.append(f"升级候选待审阅 · 保留原字幕 {Path(upgrade['original']).name}；新文件单独命名，不覆盖，仍需最终预览确认")
        if imported_count:
            basis.append(f"暂存中有 {imported_count} 份候选，请核对片源和时间轴")
            basis.append("导入字幕确认整理后放入视频目录，原始下载包保留在暂存区")
        return basis

    def detail_entries(self, index, section):
        row = self.rows[index]
        if section == 'tracks':
            return row['embedded'].get('tracks', [])
        if section == 'basis' and row[section] is None:
            row[section] = self._basis(self.review.rows[index], row['importedCandidateCount'])
        if section in {'subtitles', 'warnings', 'basis'}:
            return row[section]
        raise ProtocolError('INVALID_REQUEST', '不支持的详情部分。')

    def detail_header(self, index):
        row = self.rows[index]
        # Collections use version-bound pages, so a multilingual container
        # cannot make its entire row unsendable.
        return {**row, 'subtitles': [], 'warnings': [], 'basis': [],
                'embedded': {**row['embedded'], 'tracks': []},
                'detailCounts': {section: len(self.detail_entries(index, section))
                                 for section in ('tracks', 'subtitles', 'warnings', 'basis')}}

    def detail_page(self, index, section, offset=0, limit=20):
        entries = self.detail_entries(index, section)
        return {'entries': entries[offset:offset+limit], 'total': len(entries),
                'offset': offset, 'section': section, 'rowId': self.rows[index]['rowId']}

    def query(self, params):
        keys = ("search", "status", "fileType", "sortKey", "sortDir")
        cache_key = tuple(params.get(key) for key in keys)
        if not self._query_cache or self._query_cache[0] != cache_key:
            terms = params.get("search", "").strip().casefold().split()
            rows = [row for row in self.rows if
                (params.get("status", "all") == "all" or self.state(row) == params["status"]) and
                (not params.get("fileType") or row["video"]["extension"] == params["fileType"]) and
                all(term in self.search_text[row["rowId"]] for term in terms)]
            key = params.get("sortKey", "name")
            rows.sort(key=lambda row: -(row["subtitles"][0]["score"] if row["subtitles"] else 0)
                      if key == "score" else natural(self.state(row) if key == "state" else row["video"]["name"]),
                      reverse=params.get("sortDir", "asc") == "desc")
            self._query_cache = (cache_key, rows)
        rows = self._query_cache[1]; offset, limit = params.get("offset", 0), params.get("limit", 100)
        result = {"rows":rows[offset:offset+limit], "total":len(rows), "counts":self.counts, "revision":self.revision}
        if params.get("includeIds", True):
            result["ids"] = [row["rowId"] for row in rows]
        return result

    def candidates(self, index, offset=0, limit=50, artifact_id=None, *, inbox=None):
        row = self.review.rows[index]
        rows = []
        inbox = inbox or {}
        def source(path):
            return self.review.imported.get(path_key(path)) or inbox.get(path)
        # Keep one ordering, not an N x N matrix. Rebuild on any review mutation.
        cache_key = (self.revision, index, artifact_id, tuple(inbox))
        if not self._candidate_page or self._candidate_page[0] != cache_key:
            candidates = self.review.candidates(index, inbox)
            if artifact_id is not None:
                candidates = [item for item in candidates
                              if (info := source(item[0]))
                              and info.get('artifactId') == artifact_id and info.get('rowIndex') == index]
            if self.review.imported or inbox:
                candidates.sort(key=lambda item: (0, -item[1], item[0].name.casefold())
                    if (source(item[0]) or {}).get("rowIndex") == index else (1, 0, ""))
            self._candidate_page = (cache_key, candidates)
        candidates = self._candidate_page[1]
        for rank, (path, score, owner, language) in enumerate(candidates[offset:offset+limit], offset):
            variant = variant_of(path)
            assessment = self.review.assessment.assess(row.video,path)
            conflict = bool(assessment.conflicts)
            current = any(match.source == path for match in row.matches)
            other = owner is not None and owner != index
            reason = "已关联其他视频，请先移除原关联" if other else "当前已关联" if current else '；'.join(assessment.why_review) or "名称与已知版本信息符合，请核对字幕内容"
            imported = source(path)
            same_episode = bool(imported and imported.get('operation') == 'episode')
            if imported and not other and not current:
                reason = "在线导入 · " + ("搜索此视频时下载；" if imported["rowIndex"] == index else "来自其他视频搜索；") + "请核对实际文件、集数和片源"
                if imported.get('operation')=='transfer':
                    reason = '下载中心 · 请核对剧集、版本与时间轴'
                if same_episode:
                    video_source = parse_release(row.video.name).source
                    subtitle_source = parse_release(path.name).source
                    reason = ('视频与字幕的片源不同，使用前请核对时间轴。' if video_source and subtitle_source and video_source != subtitle_source
                              else '剧名、季号和集号一致，请核对字幕时间轴。')
            rows.append({"subtitleId":self.register(path), "name":path.name, "displayPath":str(path),
                "variantKey":variant.key, "variantLabel":variant.label,
                "assessment":assessment.dto(),
                "language":language, "score":score, "episode":episode(path), "conflict":conflict,
                "reason":reason, "disabled":other or current, "recommended":rank == 0 and assessment.auto_eligible, "rank":rank,
                "imported":bool(imported), "sameEpisode":same_episode})
        return {"rows":rows,"total":len(candidates),"offset":offset,"limit":limit}

    def mutate(self, action, params, *, affected=None):
        index = self.index(params["rowId"])
        def subtitle(key):
            value = params.get(key)
            if value is None: return None
            if value not in self.subtitle_ids: raise ProtocolError("NOT_FOUND", "字幕不属于当前扫描结果。")
            return self.subtitle_ids[value]
        if action == "review.assign": self.review.assign(index,subtitle("subtitleId"),subtitle("replaceId"))
        elif action == "review.remove":
            source = subtitle("subtitleId")
            if not any(match.source == source for match in self.review.rows[index].matches):
                raise ProtocolError("NOT_FOUND", "字幕不属于当前视频关联。")
            self.review.remove(index,source)
        elif action == "review.confirm": self.review.confirm(index)
        elif action == "review.skip": self.review.skip(index,params["skipped"])
        elif action == "review.embedded": self.review.use_embedded(index,params["use"])
        self.revision += 1; self.rebuild(affected)
        return self

    def updated(self, action, params, *, cached=None):
        # A failed replan must not partially mutate the version still on screen.
        index = self.index(params["rowId"])
        local = action in {"review.skip", "review.confirm"}
        updated = copy(self)
        updated.review = self.review.fork(index if local else None)
        if cached:
            updated.review.add_imports([cached], suggest=False)
            updated.subtitle_ids = {**self.subtitle_ids, self.register(cached[0]): cached[0]}
        return updated.mutate(action, params, affected=[index] if local else None)
