"""Planning for per-segment extraction against an edited timeline."""
import uuid
from typing import List, Sequence, Tuple

from core.edit_project import Clip, Timeline

REASON_DELETED = "편집으로 삭제된 구간"
REASON_SPLIT = "편집으로 나뉜 구간(이어붙이기 미지원)"


def covers_whole_source(timeline: Timeline, duration_ms: int, tol_ms: int = 1) -> bool:
    """True when the timeline is the whole primary source uncut (edited == original)."""
    if timeline is None or len(timeline.clips) != 1:
        return False
    c = timeline.clips[0]
    if timeline.source_key(c.source_id) != timeline.primary_id:
        return False
    return c.src_in_ms <= 0 and c.src_out_ms >= int(duration_ms) - tol_ms


def mini_timeline_for(timeline: Timeline, start_ms: int, end_ms: int,
                      source_id: str = None) -> Timeline:
    """A timeline covering just [start_ms, end_ms) of a source (None = primary)
    as it appears in the edit — the clip pieces it overlaps, in timeline order —
    so a per-segment encode matches the full edit exactly (a deleted middle
    stays deleted). Keeps the sources/canvas so it exports the same way."""
    key = timeline.source_key(source_id)
    clips = []
    for c in timeline.clips:
        if timeline.source_key(c.source_id) != key:
            continue
        lo = max(int(start_ms), c.src_in_ms)
        hi = min(int(end_ms), c.src_out_ms)
        if hi > lo:
            clips.append(Clip(id=uuid.uuid4().hex, src_in_ms=lo, src_out_ms=hi,
                              src_in_frame=0, src_out_frame=0, source_id=c.source_id))
    return Timeline(timeline.fps, clips, list(timeline.sources.values()),
                    timeline.canvas, timeline.primary_id)


def plan_extract(timeline: Timeline, segments: Sequence) -> Tuple[List[tuple], List[Tuple[str, str]]]:
    """Map each extract segment (has .title/.start_ms/.end_ms) onto the timeline.
    Returns (jobs, skipped): jobs = [(segment, tl_start, tl_end)] for segments
    that land in exactly one piece; skipped = [(title, reason)] for the rest."""
    jobs = []
    skipped = []
    for s in segments:
        pcs = timeline.source_range_to_timeline(s.start_ms, s.end_ms)
        if not pcs:
            skipped.append((s.title, REASON_DELETED))
        elif len(pcs) > 1:
            skipped.append((s.title, REASON_SPLIT))
        else:
            jobs.append((s, pcs[0][0], pcs[0][1]))
    return jobs, skipped
