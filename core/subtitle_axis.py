"""Subtitle time-axis conversion.

Cues are stored in ORIGINAL source time so they stay glued to their footage
across cut/join/reorder. The playhead, preview, list rows and the burned output
all live in timeline (edited) time. Every conversion between the two axes goes
through this module; nothing else may do the arithmetic.
"""
import copy
from typing import List, Optional, Tuple

from core.edit_project import Timeline
from core.subtitle import SubtitleCue, SubtitleTrack

MIN_CUE_MS = 100  # a cue never gets shorter than this when its times are edited


def tl_to_src(timeline: Optional[Timeline], tl_ms: int) -> int:
    """Timeline position -> original source ms (the frame being viewed)."""
    if timeline is None:
        return tl_ms
    loc = timeline.locate(tl_ms)
    return loc[1] if loc else tl_ms


def src_to_tl(timeline: Optional[Timeline], src_ms: int) -> int:
    """Original source ms -> first timeline position that shows it (0 if cut away)."""
    if timeline is None:
        return src_ms
    pieces = timeline.source_range_to_timeline(src_ms, src_ms + 1)
    return pieces[0][0] if pieces else 0


def source_at(timeline: Optional[Timeline], tl_ms: int) -> Optional[str]:
    """Source key of the clip under a timeline position (for a new cue)."""
    if timeline is None:
        return None
    loc = timeline.locate_source(tl_ms)
    return loc[0] if loc else None


def cue_display_range(timeline: Optional[Timeline], cue: SubtitleCue) -> Optional[Tuple[int, int]]:
    """A cue's span in the edited timeline (first piece start .. last piece end)
    for display/editing, or None if its footage was cut away."""
    if timeline is None:
        return (cue.start_ms, cue.end_ms)
    pieces = timeline.source_range_to_timeline(cue.start_ms, cue.end_ms, cue.source_id)
    if not pieces:
        return None
    return (pieces[0][0], pieces[-1][1])


def overlay_cues(track: SubtitleTrack, timeline: Optional[Timeline]) -> List[dict]:
    """Fan cues out to timeline-time pieces for the live preview overlay. A cue
    split by an edit becomes several entries sharing the cue id; a cue whose
    footage was cut away yields nothing."""
    out = []
    for c in track.cues:
        pieces = (timeline.source_range_to_timeline(c.start_ms, c.end_ms, c.source_id)
                  if timeline else [(c.start_ms, c.end_ms)])
        for ts, te in pieces:
            out.append({"id": c.id, "start": ts, "end": te, "text": c.text,
                        "x": c.x, "y": c.y, "runs": c.runs(), "base": track.base_for(c)})
    return out


def cue_rows(track: SubtitleTrack, timeline: Optional[Timeline]) -> List[dict]:
    """List rows sorted by timeline position: one row per timeline piece. A cue
    scattered to several places (by reordering) shows as several rows with an
    "i/n" tag; a cut-away cue falls back to source time at the bottom."""
    rows = []
    for c in track.cues:
        spans = (timeline.source_range_spans(c.start_ms, c.end_ms, c.source_id)
                 if timeline else [(c.start_ms, c.end_ms, c.start_ms, c.end_ms)])
        if not spans:
            rows.append((float("inf"), {
                "id": c.id, "row_key": f"{c.id}#x", "seek_ms": None,
                "start_ms": c.start_ms, "end_ms": c.end_ms,
                "src_start": c.start_ms, "src_end": c.end_ms,
                "text": c.text, "individual": c.spans is not None, "part": None}))
            continue
        multi = len(spans) > 1
        for i, (ts, te, ss, se) in enumerate(spans):
            rows.append((ts, {
                "id": c.id, "row_key": f"{c.id}#{i}", "seek_ms": ts,
                "start_ms": ts, "end_ms": te, "src_start": ss, "src_end": se,
                "text": c.text, "individual": c.spans is not None,
                "part": (f"{i + 1}/{len(spans)}" if multi else None)}))
    rows.sort(key=lambda x: x[0])
    return [d for _, d in rows]


def track_to_timeline(track: SubtitleTrack, timeline: Timeline) -> SubtitleTrack:
    """Map a source-time track onto `timeline` (edited) time, for burn/extract.
    A cue split across clips becomes several cues; a cue whose footage was
    deleted maps to nothing."""
    cues = []
    for c in track.cues:
        for ts, te in timeline.source_range_to_timeline(c.start_ms, c.end_ms, c.source_id):
            nc = copy.deepcopy(c)
            nc.start_ms = ts
            nc.end_ms = te
            cues.append(nc)
    return SubtitleTrack(cues=cues, style=track.style)


def migrate_to_source_axis(track: SubtitleTrack, timeline: Optional[Timeline]) -> None:
    """One-time upgrade of a legacy track whose cues were saved in timeline time."""
    for c in track.cues:
        c.start_ms = tl_to_src(timeline, c.start_ms)
        c.end_ms = tl_to_src(timeline, c.end_ms)
        if c.end_ms <= c.start_ms:
            c.end_ms = c.start_ms + MIN_CUE_MS


def delete_cue_span(track: SubtitleTrack, cue_id: str,
                    src_start: Optional[int] = None,
                    src_end: Optional[int] = None) -> Optional[str]:
    """Delete a cue, or only the part of it inside [src_start, src_end) (source
    time) — used by a scattered cue's list row, which represents one span.
    Returns "removed", "trimmed", "split", or None if nothing changed."""
    c = track.get(cue_id)
    if c is None:
        return None
    whole = (src_start is None or src_end is None
             or (src_start <= c.start_ms and src_end >= c.end_ms))
    if whole:
        return "removed" if track.remove(cue_id) else None
    ds = max(int(src_start), c.start_ms)
    de = min(int(src_end), c.end_ms)
    if de <= ds:
        return None  # nothing of this cue in that span
    if ds <= c.start_ms:            # front piece: trim the start forward
        c.start_ms = de
        return "trimmed"
    if de >= c.end_ms:              # back piece: trim the end back
        c.end_ms = ds
        return "trimmed"
    orig_end = c.end_ms             # middle piece: split into two cues
    c.end_ms = ds
    nc = track.add(de, orig_end, c.text)
    nc.spans = copy.deepcopy(c.spans)
    nc.box_style = copy.deepcopy(c.box_style)
    nc.x, nc.y = c.x, c.y
    return "split"


def apply_cue_times(cue: SubtitleCue, start_ms: Optional[int], end_ms: Optional[int],
                    min_len_ms: int = MIN_CUE_MS) -> None:
    """Set either/both ends (source time). If that would make the cue shorter
    than min_len_ms, the end that moved is pulled back to keep the minimum."""
    ns = cue.start_ms if start_ms is None else max(0, int(start_ms))
    ne = cue.end_ms if end_ms is None else max(0, int(end_ms))
    if ne <= ns:
        if end_ms is None:
            ns = max(0, ne - min_len_ms)
        else:
            ne = ns + min_len_ms
    cue.start_ms, cue.end_ms = ns, ne
