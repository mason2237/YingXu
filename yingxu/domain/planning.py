"""Pure target planning. Occupancy is supplied by the caller, never read here."""
import os
from pathlib import Path
from .matching import (EpisodeCandidates, strip_language_tag, is_same_path, check_cancelled,
                       similarity, MATCH_THRESHOLD, AUTO_APPLY_THRESHOLD)
from .match_assessment import AssessmentIndex


def destination_for(video: Path, subtitle: Path, reserved: set[str], move_to_video: bool = False, *, exists) -> Path:
    _, language = strip_language_tag(subtitle.stem)
    destination_dir = video.parent if move_to_video else subtitle.parent
    desired = destination_dir / f"{video.stem}{language}{subtitle.suffix}"
    if is_same_path(desired, subtitle):
        return desired

    candidate = desired
    index = 1
    while os.path.normcase(os.path.abspath(candidate)) in reserved or (exists(candidate) and not is_same_path(candidate, subtitle)):
        candidate = destination_dir / f"{video.stem}_{index}{language}{subtitle.suffix}"
        index += 1
    return candidate


def primary_matches(videos, subtitles, assessment, should_stop=None, progress=None):
    """Select sources only. Multi-language review allocates targets once, after seeding."""
    candidates = EpisodeCandidates(subtitles, should_stop)
    used = set()

    def has_exact(indices):
        return any(index not in used for index in indices)

    for position, video in enumerate(videos):
        check_cancelled(should_stop)
        if progress:
            progress(position, len(videos))
        best_index = None
        best_score = MATCH_THRESHOLD
        for index in candidates.best_candidates(video, has_exact, should_stop):
            check_cancelled(should_stop)
            if index in used:
                continue
            score = similarity(video, subtitles[index])
            if score > best_score:
                best_score = score
                best_index = index
                if best_score == 1.0:
                    break
        if best_index is None:
            yield video, None, 0.0, False
        else:
            subtitle = subtitles[best_index]
            used.add(best_index)
            yield video, subtitle, best_score, not assessment.assess(video, subtitle).auto_eligible
    check_cancelled(should_stop)
    if progress:
        progress(len(videos), len(videos))


def build_plan(videos: list[Path], subtitles: list[Path], move_to_video: bool = False,
               *, exists, should_stop=None, progress=None, assessment=None) -> list[dict]:
    plan: list[dict] = []
    reserved_destinations: set[str] = set()
    assessment = assessment or AssessmentIndex(videos, subtitles, should_stop)
    for video, subtitle, best_score, needs_review in primary_matches(
            videos, subtitles, assessment, should_stop, progress):
        if subtitle is None:
            plan.append({
                "video": video,
                "subtitle": None,
                "target": None,
                "score": 0.0,
                "status": "未匹配",
                "error": "",
            })
            continue

        target = destination_for(video, subtitle, reserved_destinations, move_to_video, exists=exists)
        reserved_destinations.add(os.path.normcase(os.path.abspath(target)))
        status = "需确认" if needs_review else "已符合" if is_same_path(subtitle, target) else "待整理"
        plan.append({
            "video": video,
            "subtitle": subtitle,
            "target": target,
            "score": best_score,
            "needs_review": needs_review,
            "status": status,
            "error": "",
        })
    return plan
