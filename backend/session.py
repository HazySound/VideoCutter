"""The open project (video + timeline + subtitles + extract list + undo) for
the web UI. UI-toolkit free: the CTk app keeps its own copy of this logic in
app.py until it is retired; this is the version the pywebview backend uses.

State is persisted through SegmentStore exactly as before (data/<video_id>/
info.json), debounced; each flush is also an undo point.
"""
import os
import threading
from typing import Callable, Optional

from config import SAVE_DEBOUNCE_MS
from core import subtitle_axis as sax
from core.edit_project import Source, Timeline
from core.media_probe import probe
from core.segment_store import SegmentStore, VideoMetaDTO
from core.subtitle import SubtitleTrack
from core.undo import UndoHistory
from core.video_id import compute_video_id

UNDO_LIMIT = 50


class ProjectSession:
    def __init__(self):
        self.video_path: Optional[str] = None
        self.store: Optional[SegmentStore] = None
        self.timeline: Optional[Timeline] = None
        self.subtitle_track: Optional[SubtitleTrack] = None
        self.encode_track: Optional[SubtitleTrack] = None
        self.selected_sub_id: Optional[str] = None
        self.undo = UndoHistory(UNDO_LIMIT)
        self._save_timer: Optional[threading.Timer] = None
        self._lock = threading.RLock()
        self._suppress_snapshot = False
        self.on_changed: Optional[Callable[[], None]] = None  # fired after any mutation

    # --- loading ---

    def open_video(self, path: str) -> Source:
        info = probe(path)
        if info.width <= 0 or info.duration_ms <= 0:
            raise ValueError("영상 정보를 읽을 수 없습니다.")
        with self._lock:
            self.flush_save()
            video_id = compute_video_id(path)
            dto = VideoMetaDTO(original_path=path, size_bytes=os.path.getsize(path),
                               duration_ms=info.duration_ms, fps=info.fps or 30.0,
                               width=info.width, height=info.height)
            self.video_path = path
            self.store = SegmentStore(video_id, dto)
            self.store.on_save_requested = self.schedule_save
            self.store.load()
            self.timeline = self._load_timeline(self.store.timeline_data)
            self.store.timeline_data = self.timeline.to_dict()
            self.subtitle_track = SubtitleTrack.from_dict(self.store.subtitle_data)
            if self.store.subtitle_axis != "source" and not self.subtitle_track.is_empty():
                sax.migrate_to_source_axis(self.subtitle_track, self.timeline)
            self.store.subtitle_axis = "source"
            self.store.subtitle_data = self.subtitle_track.to_dict()
            self.encode_track = SubtitleTrack.from_dict(self.store.encode_subtitle_data)
            self.selected_sub_id = None
            self.undo = UndoHistory(UNDO_LIMIT)
            if not self.undo.load(self.store.undo_data):
                self.undo.reset(self._snapshot())
            self.store.save_now()
            return self.timeline.primary_source()

    def primary_source(self) -> Source:
        m = self.store.video_meta
        return Source(id=self.store.video_id, path=self.video_path or m.original_path,
                      video_id=self.store.video_id, duration_ms=m.duration_ms, fps=m.fps,
                      width=m.width, height=m.height)

    def _load_timeline(self, data) -> Timeline:
        m = self.store.video_meta
        tl = Timeline.from_dict(data, m.duration_ms, m.fps)
        tl.ensure_primary_source(self.primary_source())
        return tl

    @property
    def loaded(self) -> bool:
        return self.store is not None and self.timeline is not None

    # --- snapshot / persistence ---

    def _snapshot(self) -> Optional[dict]:
        if not self.loaded:
            return None
        return {
            "timeline": self.timeline.to_dict(),
            "subtitles": self.subtitle_track.to_dict() if self.subtitle_track else None,
            "segments": self.store.segments_snapshot(),
            "selected_sub": self.selected_sub_id,
        }

    def schedule_save(self) -> None:
        with self._lock:
            if self._save_timer is not None:
                self._save_timer.cancel()
            self._save_timer = threading.Timer(SAVE_DEBOUNCE_MS / 1000.0, self.flush_save)
            self._save_timer.daemon = True
            self._save_timer.start()

    def flush_save(self) -> None:
        with self._lock:
            if self._save_timer is not None:
                self._save_timer.cancel()
                self._save_timer = None
            if not self.loaded:
                return
            if not self._suppress_snapshot:
                snap = self._snapshot()
                if snap is not None:
                    self.undo.record(snap)
            self.store.undo_data = self.undo.to_dict()
            self.store.save_now()

    def _touch_timeline(self) -> None:
        self.store.timeline_data = self.timeline.to_dict()
        self.schedule_save()
        if self.on_changed:
            self.on_changed()

    def _touch_subtitles(self) -> None:
        self.store.subtitle_data = self.subtitle_track.to_dict()
        self.schedule_save()
        if self.on_changed:
            self.on_changed()

    # --- timeline edits ---

    def split(self, timeline_ms: int) -> bool:
        with self._lock:
            if not self.loaded or not self.timeline.split_at(int(timeline_ms)):
                return False
            self._touch_timeline()
            return True

    def delete_clip(self, clip_id: str) -> bool:
        with self._lock:
            if not self.loaded or len(self.timeline.clips) <= 1:
                return False
            if not self.timeline.delete(clip_id):
                return False
            self._touch_timeline()
            return True

    def move_clip(self, clip_id: str, new_index: int) -> bool:
        with self._lock:
            if not self.loaded or not self.timeline.move(clip_id, int(new_index)):
                return False
            self._touch_timeline()
            return True

    def reset_timeline(self) -> None:
        with self._lock:
            if not self.loaded:
                return
            self.timeline = Timeline.for_source(self.primary_source())
            self._touch_timeline()

    # --- undo / redo ---

    def undo_step(self) -> bool:
        return self._step(self.undo.undo)

    def redo_step(self) -> bool:
        return self._step(self.undo.redo)

    def _step(self, fn) -> bool:
        with self._lock:
            self.flush_save()
            snap = fn()
            if snap is None:
                return False
            self._restore(snap)
            return True

    def _restore(self, snap: dict) -> None:
        import copy
        snap = copy.deepcopy(snap)
        self._suppress_snapshot = True
        try:
            self.timeline = self._load_timeline(snap["timeline"])
            self.store.timeline_data = self.timeline.to_dict()
            self.subtitle_track = SubtitleTrack.from_dict(snap["subtitles"])
            self.store.subtitle_data = self.subtitle_track.to_dict()
            self.store.restore_segments(snap["segments"])
            sel = snap.get("selected_sub")
            self.selected_sub_id = sel if (sel and self.subtitle_track.get(sel)) else None
            self.store.undo_data = self.undo.to_dict()
            if self._save_timer is not None:  # restore_segments re-armed it
                self._save_timer.cancel()
                self._save_timer = None
            self.store.save_now()
        finally:
            self._suppress_snapshot = False
        if self.on_changed:
            self.on_changed()

    # --- view model for the UI ---

    def to_view(self) -> dict:
        """Everything the UI needs, JSON-ready."""
        if not self.loaded:
            return {"loaded": False}
        tl = self.timeline
        return {
            "loaded": True,
            "video_path": self.video_path,
            "video_id": self.store.video_id,
            "primary_id": tl.primary_id,
            "sources": [s.to_dict() for s in tl.sources.values()],
            "canvas": (tl.effective_canvas().to_dict() if tl.effective_canvas() else None),
            "fps": tl.fps,
            "clips": [c.to_dict() for c in tl.clips],
            "duration_ms": tl.total_duration_ms(),
            "subtitles": sax.overlay_cues(self.subtitle_track, tl) if self.subtitle_track else [],
            "subtitle_rows": sax.cue_rows(self.subtitle_track, tl) if self.subtitle_track else [],
            "selected_sub": self.selected_sub_id,
            "segments": self.store.segments_snapshot(),
            "can_undo": self.undo.can_undo(),
            "can_redo": self.undo.can_redo(),
        }
