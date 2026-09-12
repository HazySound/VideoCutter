"""Non-destructive edit timeline.

The timeline is an ordered list of clips, each referencing an in/out range of
one of the project's sources (videos). Editing (split/delete/reorder) only
rewrites these numbers, so it is instant and never touches pixels. A clip's
position on the timeline is *derived* from the durations of the clips before
it, so deleting or reordering ripples the rest automatically. Encoding happens
only at export.

Sources: the first video opened is the *primary* source (the project lives in
its data folder); more videos can be added and their clips mixed in. A clip
whose source_id is "" belongs to the primary source (legacy files have no
source ids at all). Source-time queries (subtitles, extract list) are per
source: they default to the primary one.
"""
import uuid
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple


def _frame_from_ms(ms: int, fps: float) -> int:
    return int(round(ms * fps / 1000.0))


@dataclass
class Source:
    id: str
    path: str
    video_id: str = ""
    duration_ms: int = 0
    fps: float = 0.0
    width: int = 0
    height: int = 0
    has_audio: Optional[bool] = None  # None = not probed yet

    def to_dict(self) -> dict:
        return {"id": self.id, "path": self.path, "video_id": self.video_id,
                "duration_ms": self.duration_ms, "fps": self.fps,
                "width": self.width, "height": self.height, "has_audio": self.has_audio}

    @classmethod
    def from_dict(cls, d: dict) -> "Source":
        return cls(
            id=str(d.get("id") or uuid.uuid4().hex),
            path=str(d.get("path") or ""),
            video_id=str(d.get("video_id") or ""),
            duration_ms=int(d.get("duration_ms") or 0),
            fps=float(d.get("fps") or 0.0),
            width=int(d.get("width") or 0),
            height=int(d.get("height") or 0),
            has_audio=d.get("has_audio"),
        )


@dataclass
class Canvas:
    """Output format every clip is conformed to (resolution + frame rate)."""
    width: int
    height: int
    fps: float

    def to_dict(self) -> dict:
        return {"width": self.width, "height": self.height, "fps": self.fps}

    @classmethod
    def from_dict(cls, d: Optional[dict]) -> Optional["Canvas"]:
        if not d:
            return None
        try:
            c = cls(int(d["width"]), int(d["height"]), float(d["fps"]))
        except (KeyError, TypeError, ValueError):
            return None
        return c if c.width > 0 and c.height > 0 and c.fps > 0 else None


@dataclass
class Clip:
    id: str
    src_in_ms: int
    src_out_ms: int
    src_in_frame: int
    src_out_frame: int
    source_id: str = ""  # "" = the timeline's primary source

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
            "source_id": self.source_id,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "Clip":
        return cls(
            id=str(d.get("id") or uuid.uuid4().hex),
            src_in_ms=int(d["src_in_ms"]),
            src_out_ms=int(d["src_out_ms"]),
            src_in_frame=int(d.get("src_in_frame", 0)),
            src_out_frame=int(d.get("src_out_frame", 0)),
            source_id=str(d.get("source_id") or ""),
        )


class Timeline:
    def __init__(self, fps: float, clips: Optional[List[Clip]] = None,
                 sources: Optional[List[Source]] = None,
                 canvas: Optional[Canvas] = None,
                 primary_id: str = ""):
        self.fps = fps if fps and fps > 0 else 30.0
        self.clips: List[Clip] = clips if clips is not None else []
        self.sources: Dict[str, Source] = {}
        self.primary_id = primary_id
        self.canvas = canvas
        for s in (sources or []):
            self.add_source(s)

    # --- sources ---

    def add_source(self, src: Source) -> str:
        """Register (or replace) a source. The first one becomes primary."""
        self.sources[src.id] = src
        if not self.primary_id:
            self.primary_id = src.id
        return src.id

    def source_key(self, source_id: Optional[str]) -> str:
        """Normalize a clip/cue source id: ""/None mean the primary source."""
        return source_id or self.primary_id

    def source_of(self, clip: Clip) -> Optional[Source]:
        return self.sources.get(self.source_key(clip.source_id))

    def primary_source(self) -> Optional[Source]:
        return self.sources.get(self.primary_id) if self.primary_id else None

    def ensure_primary_source(self, src: Source) -> None:
        """Make `src` the primary source (registering it on first use, refreshing
        its path/metadata after that) and pin legacy clips to it. Called on
        every load so files written before sources existed keep working."""
        if not self.primary_id:
            self.add_source(src)
        elif self.primary_id == src.id:
            self.sources[src.id] = src
        for c in self.clips:
            if not c.source_id:
                c.source_id = self.primary_id

    def effective_canvas(self) -> Optional[Canvas]:
        """Explicit canvas, else the primary source's own format."""
        if self.canvas is not None:
            return self.canvas
        p = self.primary_source()
        if p is not None and p.width > 0 and p.height > 0:
            return Canvas(p.width, p.height, p.fps if p.fps > 0 else self.fps)
        return None

    def _fps_for(self, source_id: str) -> float:
        s = self.sources.get(self.source_key(source_id))
        return s.fps if (s is not None and s.fps > 0) else self.fps

    # --- construction ---

    @classmethod
    def whole(cls, duration_ms: int, fps: float) -> "Timeline":
        """A fresh timeline holding the entire (primary) source as one clip."""
        duration_ms = max(0, int(duration_ms))
        clip = Clip(
            id=uuid.uuid4().hex,
            src_in_ms=0,
            src_out_ms=duration_ms,
            src_in_frame=0,
            src_out_frame=_frame_from_ms(duration_ms, fps),
        )
        return cls(fps, [clip])

    @classmethod
    def for_source(cls, src: Source) -> "Timeline":
        """A fresh timeline whose primary source is `src`, shown whole."""
        tl = cls.whole(src.duration_ms, src.fps)
        tl.ensure_primary_source(src)
        return tl

    def _new_clip(self, src_in_ms: int, src_out_ms: int, source_id: str = "") -> Clip:
        fps = self._fps_for(source_id)
        return Clip(
            id=uuid.uuid4().hex,
            src_in_ms=int(src_in_ms),
            src_out_ms=int(src_out_ms),
            src_in_frame=_frame_from_ms(src_in_ms, fps),
            src_out_frame=_frame_from_ms(src_out_ms, fps),
            source_id=source_id,
        )

    def insert_clip(self, index: int, source_id: str, src_in_ms: int, src_out_ms: int) -> Optional[Clip]:
        """Insert a clip of `source_id` (must be registered) at `index`."""
        if source_id not in self.sources or src_out_ms - src_in_ms < 1:
            return None
        c = self._new_clip(src_in_ms, src_out_ms, source_id)
        index = min(max(int(index), 0), len(self.clips))
        self.clips.insert(index, c)
        return c

    def append_clip(self, source_id: str, src_in_ms: int, src_out_ms: int) -> Optional[Clip]:
        return self.insert_clip(len(self.clips), source_id, src_in_ms, src_out_ms)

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

    def locate_source(self, timeline_ms: int) -> Optional[Tuple[str, int]]:
        """Map a timeline position to (source_key, source_ms). None if empty."""
        loc = self.locate(timeline_ms)
        if loc is None:
            return None
        return self.source_key(self.clips[loc[0]].source_id), loc[1]

    def source_to_timeline(self, index: int, source_ms: int) -> int:
        """Map a source position inside clip `index` to a timeline position."""
        c = self.clips[index]
        offset = min(max(source_ms, c.src_in_ms), c.src_out_ms) - c.src_in_ms
        return self.clip_start_ms(index) + offset

    def _pieces(self, start_ms: int, end_ms: int, source_id: Optional[str]):
        """(tl_s, tl_e, src_s, src_e) for every clip of `source_id` (None =
        primary) overlapping the source range, in timeline order."""
        key = self.source_key(source_id)
        s, e = (start_ms, end_ms) if start_ms <= end_ms else (end_ms, start_ms)
        raw = []
        acc = 0
        for c in self.clips:
            if self.source_key(c.source_id) == key:
                lo = max(s, c.src_in_ms)
                hi = min(e, c.src_out_ms)
                if hi > lo:
                    raw.append((acc + (lo - c.src_in_ms), acc + (hi - c.src_in_ms), lo, hi))
            acc += c.duration_ms
        return raw

    def source_range_to_timeline(self, start_ms: int, end_ms: int,
                                 source_id: Optional[str] = None) -> List[Tuple[int, int]]:
        """Map a source-time range to the timeline-time piece(s) it covers, in
        timeline (playback) order. Returns a list of (tl_start, tl_end):
          - whole/unedited timeline → exactly one piece equal to the input range
          - an edited timeline → one piece per clip the range overlaps, with
            contiguous pieces merged
          - empty list if the range was edited out entirely
        """
        return [(m[0], m[1]) for m in self.source_range_spans(start_ms, end_ms, source_id)]

    def source_range_spans(self, start_ms: int, end_ms: int,
                           source_id: Optional[str] = None):
        """Like source_range_to_timeline, but each merged piece also carries the
        source span it covers: list of (tl_start, tl_end, src_start, src_end).
        Lets a list row delete exactly the part of a cue it represents."""
        merged = []
        for tls, tle, ss, se in self._pieces(start_ms, end_ms, source_id):
            if merged and tls <= merged[-1][1] + 1:
                m = merged[-1]
                merged[-1] = [m[0], max(m[1], tle), min(m[2], ss), max(m[3], se)]
            else:
                merged.append([tls, tle, ss, se])
        return [(m[0], m[1], m[2], m[3]) for m in merged]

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
        left = self._new_clip(c.src_in_ms, src_ms, c.source_id)
        right = self._new_clip(src_ms, c.src_out_ms, c.source_id)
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
        self.clips[i] = self._new_clip(new_in, new_out, c.source_id)
        self.clips[i].id = c.id  # keep identity stable across a trim
        return True

    # --- serialization ---

    def to_dict(self) -> dict:
        d = {"fps": self.fps, "clips": [c.to_dict() for c in self.clips]}
        if self.sources:
            d["sources"] = [s.to_dict() for s in self.sources.values()]
            d["primary"] = self.primary_id
        if self.canvas is not None:
            d["canvas"] = self.canvas.to_dict()
        return d

    @classmethod
    def from_dict(cls, data: Optional[dict],
                  fallback_duration_ms: int, fps: float) -> "Timeline":
        """Load a saved timeline, or build a whole-video one if absent/empty.
        Files without `sources` (pre-multi-source) load with no sources; the
        caller pins the primary via ensure_primary_source()."""
        if not data or not data.get("clips"):
            return cls.whole(fallback_duration_ms, fps)
        saved_fps = data.get("fps") or fps
        clips = [Clip.from_dict(d) for d in data["clips"]]
        sources = [Source.from_dict(s) for s in (data.get("sources") or [])
                   if isinstance(s, dict)]
        tl = cls(saved_fps, clips, sources, Canvas.from_dict(data.get("canvas")))
        primary = data.get("primary")
        if primary and primary in tl.sources:
            tl.primary_id = primary
        return tl
