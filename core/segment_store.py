import json
import os
import uuid
from dataclasses import dataclass, asdict, field, fields
from datetime import datetime, timezone
from typing import Callable, List, Optional

from config import video_json_path


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _from_dict(cls, d: dict, defaults: dict):
    """Build a dataclass from a saved dict, ignoring unknown keys and filling
    missing ones from `defaults` — so newer/older files never crash the load."""
    known = {f.name for f in fields(cls)}
    kw = dict(defaults)
    kw.update({k: v for k, v in (d or {}).items() if k in known})
    return cls(**kw)


def _segment_from_dict(d: dict) -> "Segment":
    start = int(d.get("start_ms", 0))
    end = int(d.get("end_ms", start))
    return _from_dict(Segment, d, {
        "id": str(uuid.uuid4()), "title": "", "is_custom_title": False,
        "start_ms": start, "start_frame": 0, "end_ms": end, "end_frame": 0,
        "duration_ms": max(0, end - start), "thumbnail_path": "", "created_at": "",
    })


def _history_from_dict(d: dict) -> "CutHistoryEntry":
    return _from_dict(CutHistoryEntry, d, {
        "range_key": "", "cut_count": 0, "last_cut_at": "", "output_files": [],
    })


def range_key(start_ms: int, end_ms: int) -> str:
    return f"{int(start_ms)}-{int(end_ms)}"


@dataclass
class VideoMetaDTO:
    original_path: str
    size_bytes: int
    duration_ms: int
    fps: float
    width: int
    height: int


@dataclass
class Segment:
    id: str
    title: str
    is_custom_title: bool
    start_ms: int
    start_frame: int
    end_ms: int
    end_frame: int
    duration_ms: int
    thumbnail_path: str
    created_at: str


@dataclass
class CutHistoryEntry:
    range_key: str
    cut_count: int
    last_cut_at: str
    output_files: List[str] = field(default_factory=list)


class SegmentStore:
    def __init__(self, video_id: str, video_meta: VideoMetaDTO):
        self.video_id = video_id
        self.video_meta = video_meta
        self.segments: List[Segment] = []
        self.cut_history: List[CutHistoryEntry] = []
        self.timeline_data: Optional[dict] = None  # editor (cut & join) state
        self.subtitle_data: Optional[dict] = None  # edit-tab subtitle (cues + style)
        self.subtitle_axis: Optional[str] = None  # "source" once cues are in source time
        self.encode_subtitle_data: Optional[dict] = None  # encode-tab subtitle (separate, imported)
        self.undo_data: Optional[dict] = None  # persisted undo/redo history {stack, idx}
        self.on_save_requested: Optional[Callable[[], None]] = None

    @property
    def json_path(self) -> str:
        return video_json_path(self.video_id)

    def load(self) -> None:
        if not os.path.isfile(self.json_path):
            self._sort_and_renumber()
            return
        with open(self.json_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        self.segments = [_segment_from_dict(s) for s in (data.get("segments") or [])
                         if isinstance(s, dict)]
        self.cut_history = [_history_from_dict(c) for c in (data.get("cut_history") or [])
                            if isinstance(c, dict)]
        self.timeline_data = data.get("timeline")
        self.subtitle_data = data.get("subtitles")
        self.subtitle_axis = data.get("subtitle_axis")
        self.encode_subtitle_data = data.get("encode_subtitles")
        self.undo_data = data.get("undo")
        self._sort_and_renumber()

    def save_now(self) -> None:
        os.makedirs(os.path.dirname(self.json_path), exist_ok=True)
        tmp = self.json_path + ".tmp"
        payload = {
            "video_id": self.video_id,
            "video_meta": asdict(self.video_meta),
            "segments": [asdict(s) for s in self.segments],
            "cut_history": [asdict(c) for c in self.cut_history],
            "timeline": self.timeline_data,
            "subtitles": self.subtitle_data,
            "subtitle_axis": self.subtitle_axis,
            "encode_subtitles": self.encode_subtitle_data,
            "undo": self.undo_data,
        }
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        os.replace(tmp, self.json_path)

    def _request_save(self) -> None:
        if self.on_save_requested is not None:
            self.on_save_requested()
        else:
            self.save_now()

    def add(self, start_ms: int, end_ms: int, start_frame: int, end_frame: int,
            thumbnail_path: str) -> Segment:
        if start_ms > end_ms:
            start_ms, end_ms = end_ms, start_ms
            start_frame, end_frame = end_frame, start_frame
        seg = Segment(
            id=str(uuid.uuid4()),
            title="",
            is_custom_title=False,
            start_ms=int(start_ms),
            start_frame=int(start_frame),
            end_ms=int(end_ms),
            end_frame=int(end_frame),
            duration_ms=int(end_ms - start_ms),
            thumbnail_path=thumbnail_path,
            created_at=_now_iso(),
        )
        self.segments.append(seg)
        self._sort_and_renumber()
        self._request_save()
        return seg

    def remove(self, segment_id: str) -> None:
        before = len(self.segments)
        self.segments = [s for s in self.segments if s.id != segment_id]
        if len(self.segments) == before:
            return
        self._sort_and_renumber()
        self._request_save()

    def update_times(self, segment_id: str,
                     start_ms: Optional[int] = None,
                     end_ms: Optional[int] = None,
                     start_frame: Optional[int] = None,
                     end_frame: Optional[int] = None) -> None:
        for s in self.segments:
            if s.id != segment_id:
                continue
            if start_ms is not None:
                s.start_ms = int(start_ms)
            if end_ms is not None:
                s.end_ms = int(end_ms)
            if start_frame is not None:
                s.start_frame = int(start_frame)
            if end_frame is not None:
                s.end_frame = int(end_frame)
            if s.start_ms > s.end_ms:
                s.start_ms, s.end_ms = s.end_ms, s.start_ms
                s.start_frame, s.end_frame = s.end_frame, s.start_frame
            s.duration_ms = max(0, s.end_ms - s.start_ms)
            break
        self._sort_and_renumber()
        self._request_save()

    def rename(self, segment_id: str, new_title: str) -> None:
        new_title = (new_title or "").strip()
        if not new_title:
            return
        for s in self.segments:
            if s.id != segment_id:
                continue
            s.title = new_title
            s.is_custom_title = True
            break
        self._request_save()

    def all_segments(self) -> List[Segment]:
        return list(self.segments)

    def segments_snapshot(self) -> List[dict]:
        return [asdict(s) for s in self.segments]

    def clear_segments(self) -> None:
        self.segments = []
        self._sort_and_renumber()
        self._request_save()

    def restore_segments(self, data: List[dict]) -> None:
        self.segments = [_segment_from_dict(s) for s in data if isinstance(s, dict)]
        self._sort_and_renumber()
        self._request_save()

    def get_cut_count(self, start_ms: int, end_ms: int) -> int:
        rk = range_key(start_ms, end_ms)
        for h in self.cut_history:
            if h.range_key == rk:
                return h.cut_count
        return 0

    def record_cut(self, start_ms: int, end_ms: int, output_path: str) -> None:
        rk = range_key(start_ms, end_ms)
        for h in self.cut_history:
            if h.range_key == rk:
                h.cut_count += 1
                h.last_cut_at = _now_iso()
                h.output_files.append(output_path)
                self._request_save()
                return
        self.cut_history.append(CutHistoryEntry(
            range_key=rk,
            cut_count=1,
            last_cut_at=_now_iso(),
            output_files=[output_path],
        ))
        self._request_save()

    def _sort_and_renumber(self) -> None:
        self.segments.sort(key=lambda s: (s.start_ms, s.end_ms))
        for index, s in enumerate(self.segments, start=1):
            if not s.is_custom_title:
                s.title = str(index)
