"""Non-destructive edit timeline.

The timeline is an ordered list of clips, each referencing an in/out range of
the single source video. Editing (split/delete/reorder) only rewrites these
numbers, so it is instant and never touches pixels. A clip's position on the
timeline is *derived* from the durations of the clips before it, so deleting or
reordering ripples the rest automatically. Encoding happens only at export.
"""
import uuid
from dataclasses import dataclass
from typing import List, Optional, Tuple


def _frame_from_ms(ms: int, fps: float) -> int:
    return int(round(ms * fps / 1000.0))


@dataclass
class Clip:
    id: str
    src_in_ms: int
    src_out_ms: int
    src_in_frame: int
    src_out_frame: int

    @property
    def duration_ms(self) -> int:
        return max(0, self.src_out_ms - self.src_in_ms)

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "src_in_ms": self.src_in_ms,
            "src_out_ms": self.src_out_ms,
            "src_in_frame": self.src_in_frame,
            "src_out_frame": self.src_out_frame,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "Clip":
        return cls(
            id=str(d.get("id") or uuid.uuid4().hex),
            src_in_ms=int(d["src_in_ms"]),
            src_out_ms=int(d["src_out_ms"]),
            src_in_frame=int(d.get("src_in_frame", 0)),
            src_out_frame=int(d.get("src_out_frame", 0)),
        )


class Timeline:
    def __init__(self, fps: float, clips: Optional[List[Clip]] = None):
        self.fps = fps if fps and fps > 0 else 30.0
        self.clips: List[Clip] = clips if clips is not None else []

    # --- construction ---

    @classmethod
    def whole(cls, duration_ms: int, fps: float) -> "Timeline":
        """A fresh timeline holding the entire source as one clip."""
        duration_ms = max(0, int(duration_ms))
        clip = Clip(
            id=uuid.uuid4().hex,
            src_in_ms=0,
            src_out_ms=duration_ms,
            src_in_frame=0,
            src_out_frame=_frame_from_ms(duration_ms, fps),
        )
        return cls(fps, [clip])

    def _new_clip(self, src_in_ms: int, src_out_ms: int) -> Clip:
        return Clip(
            id=uuid.uuid4().hex,
            src_in_ms=int(src_in_ms),
            src_out_ms=int(src_out_ms),
            src_in_frame=_frame_from_ms(src_in_ms, self.fps),
            src_out_frame=_frame_from_ms(src_out_ms, self.fps),
        )

    # --- queries / mapping ---

    def is_empty(self) -> bool:
        return not self.clips

    def total_duration_ms(self) -> int:
        return sum(c.duration_ms for c in self.clips)

    def clip_index(self, clip_id: str) -> int:
        for i, c in enumerate(self.clips):
            if c.id == clip_id:
                return i
        return -1

    def clip_start_ms(self, index: int) -> int:
        """Timeline position where the clip at `index` begins."""
        return sum(self.clips[i].duration_ms for i in range(index))

    def locate(self, timeline_ms: int) -> Optional[Tuple[int, int]]:
        """Map a timeline position to (clip_index, source_ms). None if empty."""
        if not self.clips:
            return None
        if timeline_ms <= 0:
            return 0, self.clips[0].src_in_ms
        acc = 0
        for i, c in enumerate(self.clips):
            if timeline_ms < acc + c.duration_ms:
                return i, c.src_in_ms + (timeline_ms - acc)
            acc += c.duration_ms
        last = len(self.clips) - 1
        return last, self.clips[last].src_out_ms

    def source_to_timeline(self, index: int, source_ms: int) -> int:
        """Map a source position inside clip `index` to a timeline position."""
        c = self.clips[index]
        offset = min(max(source_ms, c.src_in_ms), c.src_out_ms) - c.src_in_ms
        return self.clip_start_ms(index) + offset

    def source_range_to_timeline(self, start_ms: int, end_ms: int) -> List[Tuple[int, int]]:
        """Map a source-time range to the timeline-time piece(s) it covers, in
        timeline (playback) order. Returns a list of (tl_start, tl_end):
          - whole/unedited timeline → exactly one piece equal to the input range
          - an edited timeline → one piece per clip the range overlaps, with
            contiguous pieces merged
          - empty list if the range was edited out entirely
        """
        s, e = (start_ms, end_ms) if start_ms <= end_ms else (end_ms, start_ms)
        pieces: List[Tuple[int, int]] = []
        acc = 0
        for c in self.clips:
            lo = max(s, c.src_in_ms)
            hi = min(e, c.src_out_ms)
            if hi > lo:
                pieces.append((acc + (lo - c.src_in_ms), acc + (hi - c.src_in_ms)))
            acc += c.duration_ms
        pieces.sort()
        merged: List[List[int]] = []
        for ps, pe in pieces:
            if merged and ps <= merged[-1][1] + 1:
                merged[-1][1] = max(merged[-1][1], pe)
            else:
                merged.append([ps, pe])
        return [(m[0], m[1]) for m in merged]

    def source_range_spans(self, start_ms: int, end_ms: int):
        """Like source_range_to_timeline, but each merged piece also carries the
        source span it covers: list of (tl_start, tl_end, src_start, src_end).
        Lets a list row delete exactly the part of a cue it represents."""
        s, e = (start_ms, end_ms) if start_ms <= end_ms else (end_ms, start_ms)
        raw = []  # (tl_s, tl_e, src_s, src_e)
        acc = 0
        for c in self.clips:
            lo = max(s, c.src_in_ms)
            hi = min(e, c.src_out_ms)
            if hi > lo:
                raw.append((acc + (lo - c.src_in_ms), acc + (hi - c.src_in_ms), lo, hi))
            acc += c.duration_ms
        raw.sort()
        merged2 = []
        for tls, tle, ss, se in raw:
            if merged2 and tls <= merged2[-1][1] + 1:
                m = merged2[-1]
                merged2[-1] = [m[0], max(m[1], tle), min(m[2], ss), max(m[3], se)]
            else:
                merged2.append([tls, tle, ss, se])
        return [(m[0], m[1], m[2], m[3]) for m in merged2]

    # --- edits (instant, metadata only) ---

    def split_at(self, timeline_ms: int) -> bool:
        """Split the clip under the playhead into two. No-op on a boundary."""
        loc = self.locate(timeline_ms)
        if loc is None:
            return False
        index, src_ms = loc
        c = self.clips[index]
        if src_ms <= c.src_in_ms or src_ms >= c.src_out_ms:
            return False  # already a boundary; nothing to split
        left = self._new_clip(c.src_in_ms, src_ms)
        right = self._new_clip(src_ms, c.src_out_ms)
        self.clips[index:index + 1] = [left, right]
        return True

    def delete(self, clip_id: str) -> bool:
        before = len(self.clips)
        self.clips = [c for c in self.clips if c.id != clip_id]
        return len(self.clips) != before

    def move(self, clip_id: str, new_index: int) -> bool:
        i = self.clip_index(clip_id)
        if i < 0:
            return False
        new_index = min(max(new_index, 0), len(self.clips) - 1)
        if new_index == i:
            return False
        c = self.clips.pop(i)
        self.clips.insert(new_index, c)
        return True

    def trim_clip(self, clip_id: str,
                  src_in_ms: Optional[int] = None,
                  src_out_ms: Optional[int] = None) -> bool:
        """Adjust a clip's in/out points (edge trim). Keeps in < out."""
        i = self.clip_index(clip_id)
        if i < 0:
            return False
        c = self.clips[i]
        new_in = c.src_in_ms if src_in_ms is None else int(src_in_ms)
        new_out = c.src_out_ms if src_out_ms is None else int(src_out_ms)
        if new_out - new_in < 1:
            return False
        self.clips[i] = self._new_clip(new_in, new_out)
        self.clips[i].id = c.id  # keep identity stable across a trim
        return True

    # --- serialization ---

    def to_dict(self) -> dict:
        return {"fps": self.fps, "clips": [c.to_dict() for c in self.clips]}

    @classmethod
    def from_dict(cls, data: Optional[dict],
                  fallback_duration_ms: int, fps: float) -> "Timeline":
        """Load a saved timeline, or build a whole-video one if absent/empty."""
        if not data or not data.get("clips"):
            return cls.whole(fallback_duration_ms, fps)
        saved_fps = data.get("fps") or fps
        clips = [Clip.from_dict(d) for d in data["clips"]]
        return cls(saved_fps, clips)
