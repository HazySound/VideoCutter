import copy
import json
import os
import re
import sys
import threading
import uuid
from typing import List, Optional, Tuple

import customtkinter as ctk
import tkinter as tk
from tkinter import filedialog, messagebox

from config import (
    SAVE_DEBOUNCE_MS,
    OUTPUT_DIR,
    RESOURCE_DIR,
    FONT_FAMILY,
    FONT_REGULAR_PATH,
    FONT_BOLD_PATH,
    APP_USER_MODEL_ID,
    WINDOW_STATE_PATH,
    MIN_VIDEO_W,
    MIN_SEGMENT_W,
    SPLITTER_W,
    DEFAULT_SPLIT_FRACTION,
    apply_window_icon,
    ensure_runtime_dirs,
    load_fonts,
    video_thumbnail_dir,
)
from core.video_id import compute_video_id
from core.video_player import VideoMeta as PlayerMeta
from core.segment_store import Segment, SegmentStore, VideoMetaDTO
from core.thumbnail import generate_thumbnail
from core.cutter import Cutter, CutJob, CutResult
from core.edit_project import Timeline, Clip
from core.exporter import Exporter, ExportRequest
from core.backup import create_backup, list_backups, load_backup
from core.subtitle import SubtitleTrack, to_ass
from core.encoded_library import EncodedLibrary
from ui.video_panel import VideoPanel, VIEW_EXTRACT, VIEW_EDIT, VIEW_ENCODE
from ui.segment_panel import SegmentPanel
from ui.edit_panel import EditPanel
from ui.encode_panel import EncodePanel
from core.subtitle_import import parse_subtitle_file
from ui.utils import format_ms_short, parse_time_string


_GEOMETRY_RE = re.compile(r"^(\d+)x(\d+)([+-]\d+)([+-]\d+)$")
DEFAULT_WIDTH = 1480
DEFAULT_HEIGHT = 880
UNDO_LIMIT = 50
AUTO_BACKUP_MS = 10 * 60 * 1000  # auto-backup work history to Drive every 10 min


class SessionState:
    """Per-tab working context. Each tab keeps its own video + data; on tab switch
    the app swaps the active fields out to/in from these."""
    __slots__ = ("video_path", "playhead_ms", "store", "timeline",
                 "subtitle_track", "encode_track", "selected_sub_id",
                 "undo_stack", "undo_idx")

    def __init__(self):
        self.video_path = None
        self.playhead_ms = 0
        self.store = None
        self.timeline = None
        self.subtitle_track = None
        self.encode_track = None
        self.selected_sub_id = None
        self.undo_stack = []
        self.undo_idx = -1


def _parse_geometry(geo: str) -> Optional[Tuple[int, int, int, int]]:
    m = _GEOMETRY_RE.match(geo or "")
    if not m:
        return None
    return int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4))


def _set_taskbar_app_id() -> None:
    if not sys.platform.startswith("win"):
        return
    try:
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_USER_MODEL_ID)
    except Exception:
        pass


def _work_area_rect(fallback_w: int, fallback_h: int) -> Tuple[int, int, int, int]:
    """Usable screen rect in physical px (left, top, width, height); taskbar excluded."""
    if sys.platform.startswith("win"):
        try:
            import ctypes
            from ctypes import wintypes

            class RECT(ctypes.Structure):
                _fields_ = [("left", wintypes.LONG), ("top", wintypes.LONG),
                            ("right", wintypes.LONG), ("bottom", wintypes.LONG)]

            rect = RECT()
            SPI_GETWORKAREA = 0x0030
            if ctypes.windll.user32.SystemParametersInfoW(SPI_GETWORKAREA, 0, ctypes.byref(rect), 0):
                return (rect.left, rect.top,
                        rect.right - rect.left, rect.bottom - rect.top)
        except Exception:
            pass
    return 0, 0, fallback_w, fallback_h


class App(ctk.CTk):
    def __init__(self):
        super().__init__()
        _set_taskbar_app_id()
        ensure_runtime_dirs()
        load_fonts()

        self.title("VideoCutter")
        apply_window_icon(self)

        self._settings = self._load_settings()
        self._output_dir = self._resolve_output_dir(self._settings.get("output_dir"))
        self._save_to_source = bool(self._settings.get("save_to_source", False))
        self._view = self._settings.get("view", VIEW_EXTRACT)
        if self._view not in (VIEW_EXTRACT, VIEW_EDIT, VIEW_ENCODE):
            self._view = VIEW_EXTRACT
        self._snap = bool(self._settings.get("snap", True))
        self.timeline: Optional[Timeline] = None
        self.subtitle_track: Optional[SubtitleTrack] = None
        self._selected_sub_id: Optional[str] = None
        self.encode_track: Optional[SubtitleTrack] = None  # encode tab (separate)
        self.encoded_library = EncodedLibrary()  # registry of burned-in results
        # Per-tab sessions: each tab owns its own video + data. The fields above
        # hold the CURRENT tab's; switching tabs swaps them via these.
        self._sessions = {
            VIEW_ENCODE: SessionState(),
            VIEW_EDIT: SessionState(),
            VIEW_EXTRACT: SessionState(),
        }
        self.exporter = Exporter()

        # Responsive state.
        self._scale = 1.0
        self._split_save_after: Optional[str] = None
        self._drag_line: Optional[tk.Frame] = None
        self._split_fraction = self._sanitize_fraction(
            self._settings.get("split_fraction", DEFAULT_SPLIT_FRACTION)
        )
        self._planned_wh = (DEFAULT_WIDTH, DEFAULT_HEIGHT)

        # Pick a one-time widget scale + an on-screen window size BEFORE building
        # the UI. We deliberately do NOT rescale on resize: set_widget_scaling is
        # too heavy to call live (it re-renders every widget). The grid reflows
        # proportionally on resize on its own, which is smooth and cheap.
        self._init_geometry_and_scale()
        self.protocol("WM_DELETE_WINDOW", self._on_close)

        self.store: Optional[SegmentStore] = None
        self._current_video_path: Optional[str] = None
        self._save_after_id: Optional[str] = None
        self.cutter = Cutter()
        self._cut_source = "extract"  # which panel shows the current cut's progress
        self._settings_win = None  # open SettingsWindow, if any
        # Per-segment extract state (encode each segment on its own).
        self._seg_jobs = []
        self._seg_idx = 0
        self._seg_results = []
        self._seg_skipped = []
        self._seg_out_dir = ""
        self._seg_include_sub = False
        self._seg_cancelled = False

        # Undo/redo: one unified snapshot stack across timeline + subtitles +
        # extract list. A snapshot is recorded each time the (debounced) auto-save
        # flushes, so a burst of live edits coalesces into one undo step.
        self._undo_stack: List[dict] = []
        self._undo_idx: int = -1
        self._suppress_snapshot: bool = False

        self.grid_rowconfigure(1, weight=1)
        self.grid_columnconfigure(0, uniform="cols")
        self.grid_columnconfigure(2, uniform="cols")

        # --- top mode switcher (tabs) ---
        self._view_labels = {"인코딩": VIEW_ENCODE, "편집": VIEW_EDIT, "자르기": VIEW_EXTRACT}
        self._view_to_label = {v: k for k, v in self._view_labels.items()}
        switch_bar = ctk.CTkFrame(self, fg_color="transparent")
        switch_bar.grid(row=0, column=0, columnspan=3, sticky="ew", padx=10, pady=(8, 0))
        self.view_switch = ctk.CTkSegmentedButton(
            switch_bar, values=list(self._view_labels.keys()),
            command=self._on_view_change,
        )
        self.view_switch.pack(side="left")

        # Settings: Google Drive backup, etc. — top-right, with an icon.
        self._settings_icon = None
        try:
            from PIL import Image
            _opt = Image.open(os.path.join(RESOURCE_DIR, "assets", "icons", "option.png"))
            self._settings_icon = ctk.CTkImage(light_image=_opt, dark_image=_opt, size=(20, 20))
        except Exception:
            pass
        self.settings_btn = ctk.CTkButton(
            switch_bar, text="" if self._settings_icon else "설정",
            image=self._settings_icon, width=46, height=32,
            command=self._open_settings,
            fg_color="#3b6fb5", hover_color="#2f5d99",
        )
        self.settings_btn.pack(side="right", padx=(2, 0))

        # Undo / redo buttons (↶ ↷). Disabled until there's history to move to.
        self.undo_btn = ctk.CTkButton(
            switch_bar, text="↶", width=34, command=self._do_undo,
            fg_color=("gray80", "gray30"), hover_color=("gray70", "gray40"),
            text_color=("gray10", "gray90"),
        )
        self.undo_btn.pack(side="left", padx=(12, 2))
        self.redo_btn = ctk.CTkButton(
            switch_bar, text="↷", width=34, command=self._do_redo,
            fg_color=("gray80", "gray30"), hover_color=("gray70", "gray40"),
            text_color=("gray10", "gray90"),
        )
        self.redo_btn.pack(side="left", padx=2)

        self.video_panel = VideoPanel(self)
        self.video_panel.grid(row=1, column=0, sticky="nsew", padx=(8, 2), pady=8)
        self.video_panel.on_video_loaded = self._on_video_loaded
        self.video_panel.on_add_segment = self._on_add_segment
        self.video_panel.on_apply_segment_edit = self._on_apply_segment_edit
        self.video_panel.on_active_cleared = self._on_active_cleared
        self.video_panel.on_split = self._on_split
        self.video_panel.on_delete_clip = self._on_delete_clip
        self.video_panel.on_reorder_clip = self._on_reorder_clip
        self.video_panel.on_snap_toggle = self._on_snap_toggle
        self.video_panel.on_clip_to_extract = self._on_clip_to_extract
        self.video_panel.on_reset_timeline = self._on_reset_timeline
        self.video_panel.on_restore_timeline = self._on_restore_timeline
        self.video_panel.on_subtitle_move = self._on_sub_move
        self.video_panel.on_subtitle_select = self._on_sub_select_overlay
        self.video_panel.on_subtitle_deselect = self._on_sub_deselect
        self.video_panel.on_subtitle_resize = self._on_sub_resize
        self.video_panel.on_subtitle_resize_commit = self._on_sub_resize_commit
        self.video_panel.set_snap(self._snap)

        self.splitter = ctk.CTkFrame(self, width=SPLITTER_W, corner_radius=0,
                                     fg_color=("gray70", "gray35"))
        self.splitter.grid(row=1, column=1, sticky="ns", pady=8)
        self.splitter.configure(cursor="sb_h_double_arrow")
        self.splitter.bind("<Enter>", lambda _e: self.splitter.configure(fg_color=("gray55", "gray50")))
        self.splitter.bind("<Leave>", lambda _e: self.splitter.configure(fg_color=("gray70", "gray35")))
        self.splitter.bind("<Button-1>", self._on_splitter_press)
        self.splitter.bind("<B1-Motion>", self._on_splitter_drag)
        self.splitter.bind("<ButtonRelease-1>", self._on_splitter_release)

        self.segment_panel = SegmentPanel(self)
        self.segment_panel.grid(row=1, column=2, sticky="nsew", padx=(2, 8), pady=8)
        self.segment_panel.on_click = self._on_segment_click
        self.segment_panel.on_rename_commit = self._on_rename_commit
        self.segment_panel.on_edit_state = self._on_edit_state
        self.segment_panel.on_delete = self._on_delete_segment
        self.segment_panel.on_cut_all = self._on_cut_all
        self.segment_panel.on_cut_selected = self._on_cut_selected
        self.segment_panel.on_background_click = self._on_segment_panel_bg_click
        self.segment_panel.on_change_output = self._on_change_output
        self.segment_panel.on_open_output = self._on_open_output
        self.segment_panel.on_save_to_source_toggle = self._on_save_to_source_toggle
        self.segment_panel.on_reset = self._on_reset_segments
        self.segment_panel.on_restore = self._on_restore_segments

        self.edit_panel = EditPanel(self)
        self.edit_panel.grid(row=1, column=2, sticky="nsew", padx=(2, 8), pady=8)
        self.edit_panel.on_export = self._on_export
        self.edit_panel.on_extract_export = self._on_edit_extract_export
        self.edit_panel.on_extract_cancel = self._on_extract_cancel
        self.edit_panel.on_extract_rename = self._on_rename_commit
        self.edit_panel.on_extract_delete = self._on_delete_segment
        self.edit_panel.on_change_output = self._on_change_output
        self.edit_panel.on_open_output = self._on_open_output
        self.edit_panel.on_save_to_source_toggle = self._on_save_to_source_toggle

        self.encode_panel = EncodePanel(self)
        self.encode_panel.grid(row=1, column=2, sticky="nsew", padx=(2, 8), pady=8)
        self.encode_panel.on_import = self._on_encode_import
        self.encode_panel.on_seek = self._on_encode_seek
        self.encode_panel.on_style_change = self._on_encode_style
        self.encode_panel.on_box_opacity = self._on_encode_box_opacity_live
        self.encode_panel.on_export = self._on_export
        self.encode_panel.on_change_output = self._on_change_output
        self.encode_panel.on_open_output = self._on_open_output
        self.encode_panel.on_save_to_source_toggle = self._on_save_to_source_toggle
        self.encode_panel.on_lib_add_manual = self._on_lib_add_manual
        self.encode_panel.on_lib_load_edit = self._on_lib_load_edit
        self.encode_panel.on_lib_load_extract = self._on_lib_load_extract
        self.encode_panel.on_lib_open_folder = self._on_lib_open_folder
        self.encode_panel.on_lib_remove = self._on_lib_remove

        sp = self.edit_panel.subtitle_panel
        sp.on_add = self._on_sub_add
        sp.on_seek = self._on_sub_seek
        sp.on_delete = self._on_sub_delete
        sp.on_grab = self._on_sub_grab
        sp.on_nudge = self._on_sub_nudge
        sp.on_set_start_end = self._on_sub_set_times
        sp.on_set_duration = self._on_sub_set_duration
        sp.on_runs_changed = self._on_sub_runs_changed
        sp.on_base_text_style = self._on_sub_base_text_style
        sp.on_box_style = self._on_sub_box_style
        sp.on_box_opacity = self._on_sub_box_opacity_live
        sp.on_bulk_apply = self._on_sub_bulk_apply
        sp.on_export_ass = self._on_sub_export_ass

        self.view_switch.set(self._view_to_label[self._view])
        self._apply_view(self._view)
        self._refresh_output_ui()

        self.bind("<Left>", self._on_key_left)
        self.bind("<Right>", self._on_key_right)
        self.bind("<comma>", self._on_key_frame_back)
        self.bind("<period>", self._on_key_frame_fwd)
        self.bind("<space>", self._on_key_space)
        self.bind("<bracketleft>", self._on_key_set_start)
        self.bind("<bracketright>", self._on_key_set_end)
        self.bind("<Delete>", self._on_key_delete)
        self.bind("<Control-z>", self._on_key_undo)
        self.bind("<Control-y>", self._on_key_redo)
        self.bind("<Control-Shift-Z>", self._on_key_redo)

        self._update_undo_buttons()
        self._apply_split()

        # Google Drive: pull newer work shortly after start, then back up on a timer.
        self.after(3000, self._gd_start_sync)
        self.after(AUTO_BACKUP_MS, self._gd_periodic)

    # --- responsive scaling & split layout ---

    def _sanitize_fraction(self, frac) -> float:
        try:
            f = float(frac)
        except (TypeError, ValueError):
            return DEFAULT_SPLIT_FRACTION
        return min(max(f, 0.05), 0.95)

    def _dpi_scaling(self) -> float:
        # CTk multiplies widget sizes by (dpi_scaling * widget_scaling). winfo_*
        # and grid minsize are in physical px, so we need the dpi factor to
        # convert between logical and physical coordinates.
        try:
            return float(ctk.ScalingTracker.get_window_dpi_scaling(self))
        except Exception:
            return 1.0

    def _phys(self, logical_px: int) -> int:
        """Logical px -> physical px (matches CTk's effective widget scaling)."""
        return max(1, int(logical_px * self._scale * self._dpi_scaling()))

    def _init_geometry_and_scale(self) -> None:
        # We intentionally do NOT call ctk.set_widget_scaling(): driving CTk's
        # widget scaling at runtime fights its DPI machinery (geometry re-forcing
        # + the check_dpi_scaling alpha-flash loop) and made the window tremble
        # and crash on some machines. CTk's built-in DPI awareness already keeps
        # rendering crisp; we only fit the window to the screen here.
        self._scale = 1.0
        dpi = self._dpi_scaling()
        left, top, wa_w_phys, wa_h_phys = _work_area_rect(
            self.winfo_screenwidth(), self.winfo_screenheight())
        work_w = wa_w_phys / dpi   # logical usable screen
        work_h = wa_h_phys / dpi

        # minsize (logical; CTk scales to physical), consistent with the panes.
        min_w = min(int(MIN_VIDEO_W + MIN_SEGMENT_W + SPLITTER_W + 20), int(work_w))
        min_h = min(560, int(work_h))
        self.minsize(min_w, min_h)

        # Default window: fit the screen (<=92%), capped to the design size.
        w = max(min_w, int(min(DEFAULT_WIDTH, work_w * 0.92)))
        h = max(min_h, int(min(DEFAULT_HEIGHT, work_h * 0.92)))

        # Restore a saved (logical) window if it still fits; else center default.
        parsed = _parse_geometry(self._settings.get("geometry"))
        if parsed is not None:
            sw, sh, sx, sy = parsed
            if sw >= 600 and sh >= 400:
                w = max(min_w, min(sw, int(work_w)))
                h = max(min_h, min(sh, int(work_h)))
                lx, ly = left / dpi, top / dpi
                x = int(min(max(sx, lx), lx + max(0, work_w - w)))
                y = int(min(max(sy, ly), ly + max(0, work_h - h)))
                self._planned_wh = (w, h)
                self.geometry(f"{w}x{h}+{x}+{y}")
                return

        # geometry() args are logical; CTk scales them to physical for us.
        x = int(left / dpi + max(0, (work_w - w) / 2))
        y = int(top / dpi + max(0, (work_h - h) / 2))
        self._planned_wh = (w, h)
        self.geometry(f"{w}x{h}+{x}+{y}")

    def _usable_width(self) -> int:
        """Physical px available to the two panes (excludes splitter + paddings)."""
        w = self.winfo_width()
        if w <= 1:
            w = int(self._planned_wh[0] * self._dpi_scaling())
        return max(1, w - self._phys(SPLITTER_W) - self._phys(20))

    def _clamp_split(self, frac: float, usable: int) -> float:
        min_v = self._phys(MIN_VIDEO_W)
        min_s = self._phys(MIN_SEGMENT_W)
        if usable >= min_v + min_s:
            frac = min(max(frac, min_v / usable), 1 - min_s / usable)
        return min(max(frac, 0.05), 0.95)  # final hard guard

    def _apply_split(self) -> None:
        # Clamp only for the current layout; never write back to the stored
        # intent, or transient small-window states would corrupt the ratio.
        frac = self._clamp_split(self._split_fraction, self._usable_width())
        wv = max(1, int(round(frac * 1000)))
        ws = max(1, 1000 - wv)
        self.grid_columnconfigure(0, weight=wv, uniform="cols", minsize=self._phys(MIN_VIDEO_W))
        self.grid_columnconfigure(2, weight=ws, uniform="cols", minsize=self._phys(MIN_SEGMENT_W))
        self.grid_columnconfigure(1, weight=0, minsize=self._phys(SPLITTER_W))

    def _split_x_bounds(self) -> Tuple[int, int, int]:
        """(left_pad, lo_x, hi_x) in window px for the drag guide line."""
        left = self._phys(10)
        usable = self._usable_width()
        lo = left + self._phys(MIN_VIDEO_W)
        hi = left + usable - self._phys(MIN_SEGMENT_W)
        if hi < lo:
            lo = hi = left + usable // 2
        return left, lo, hi

    def _place_drag_line(self, x: int) -> None:
        if self._drag_line is None:
            self._drag_line = tk.Frame(self, bg="#3b82f6", bd=0, highlightthickness=0)
        h = max(1, self.winfo_height() - self._phys(16))
        self._drag_line.place(x=x, y=self._phys(8), width=2, height=h)
        self._drag_line.lift()

    def _on_splitter_press(self, _ev) -> None:
        _, lo, hi = self._split_x_bounds()
        x = self.winfo_pointerx() - self.winfo_rootx()
        self._place_drag_line(min(max(x, lo), hi))

    def _on_splitter_drag(self, _ev) -> None:
        # Drag shows only a guide line; the real layout is applied on release.
        _, lo, hi = self._split_x_bounds()
        x = self.winfo_pointerx() - self.winfo_rootx()
        self._place_drag_line(min(max(x, lo), hi))

    def _on_splitter_release(self, _ev) -> None:
        if self._drag_line is not None:
            self._drag_line.place_forget()
        left, _, _ = self._split_x_bounds()
        usable = self._usable_width()
        x = self.winfo_pointerx() - self.winfo_rootx() - left
        self._split_fraction = self._clamp_split(x / usable, usable)
        self._apply_split()
        self._schedule_split_save()

    def _schedule_split_save(self) -> None:
        if self._split_save_after is not None:
            try:
                self.after_cancel(self._split_save_after)
            except Exception:
                pass
        self._split_save_after = self.after(300, self._save_settings)

    # --- view (tab) switching ---

    def _on_view_change(self, label: str) -> None:
        view = self._view_labels.get(label, VIEW_EXTRACT)
        self._apply_view(view)
        self._save_settings()

    def _apply_view(self, view: str) -> None:
        if view != self._view:
            self._flush_pending_save()  # persist current tab before swapping stores
            self._save_session(self._view)
            self.video_panel.pause_for_switch()  # stop the outgoing tab's warm-up
            self._load_session(view)  # swaps data + the player's video
        self._view = view
        self.video_panel.set_view(view)
        self.encode_panel.grid_remove()
        self.edit_panel.grid_remove()
        self.segment_panel.grid_remove()
        if view == VIEW_ENCODE:
            self.encode_panel.grid()
            self._refresh_encode_ui()
        elif view == VIEW_EDIT:
            self.edit_panel.grid()
            self.video_panel.set_edit_timeline(self.timeline)
            self._refresh_edit_summary()
            self._push_extract_list()
            self._refresh_subtitles_ui()
            if self._selected_sub_id is not None and self.subtitle_track is not None:
                self._push_subtitles()
        else:  # VIEW_EXTRACT
            self.segment_panel.grid()
            self._refresh_segments_ui()
        self._refresh_output_ui()

    def _save_session(self, view: str) -> None:
        s = self._sessions.get(view)
        if s is None:
            return
        s.video_path = self._current_video_path
        s.playhead_ms = self.video_panel.current_position_ms()
        s.store = self.store
        s.timeline = self.timeline
        s.subtitle_track = self.subtitle_track
        s.encode_track = self.encode_track
        s.selected_sub_id = self._selected_sub_id
        s.undo_stack = self._undo_stack
        s.undo_idx = self._undo_idx

    def _load_session(self, view: str) -> None:
        s = self._sessions.get(view)
        if s is None:
            return
        self._current_video_path = s.video_path
        self.store = s.store
        self.timeline = s.timeline
        self.subtitle_track = s.subtitle_track
        self.encode_track = s.encode_track
        self._selected_sub_id = s.selected_sub_id
        self._undo_stack = s.undo_stack
        self._undo_idx = s.undo_idx
        # Clear the overlay so the old tab's subtitles don't flash before refresh.
        self.video_panel.set_subtitles([], None)
        # Swap the shared player to this tab's video (or empty it).
        if s.video_path and s.store is not None:
            try:
                self.video_panel.load_path(s.video_path, s.playhead_ms)
                self.video_panel.set_video_size(
                    s.store.video_meta.width, s.store.video_meta.height)
            except Exception as e:
                print(f"[session] reload failed: {e}")
                self.video_panel.clear_video()
        else:
            self.video_panel.clear_video()
        self._update_undo_buttons()

    # --- editor (cut & join) ---

    def _refresh_edit_summary(self) -> None:
        if self.timeline is not None:
            self.edit_panel.set_summary(
                len(self.timeline.clips), self.timeline.total_duration_ms())
        else:
            self.edit_panel.set_summary(0, 0)

    def _refresh_segments_ui(self) -> None:
        """Refresh both the extract tab list and the editor's read-only mirror."""
        segs = self.store.all_segments() if self.store is not None else []
        self.segment_panel.refresh(segs, self.store)
        self._push_extract_list(segs)

    def _push_extract_list(self, segs=None) -> None:
        if segs is None:
            segs = self.store.all_segments() if self.store is not None else []
        rows = [{"id": s.id, "title": s.title,
                 "range": self._segment_display_range(s)}
                for s in segs]
        self.edit_panel.set_extract_list(rows)

    def _segment_display_range(self, s) -> str:
        """Show the segment's position in the CURRENT edited video (not the
        original), so times stay meaningful as clips are cut/deleted/reordered."""
        if self.timeline is None:
            return f"{format_ms_short(s.start_ms)} → {format_ms_short(s.end_ms)}"
        pieces = self.timeline.source_range_to_timeline(s.start_ms, s.end_ms)
        if not pieces:
            return "편집으로 삭제됨"
        return f"{format_ms_short(pieces[0][0])} → {format_ms_short(pieces[-1][1])}"

    def _after_timeline_changed(self) -> None:
        if self.store is not None and self.timeline is not None:
            self.store.timeline_data = self.timeline.to_dict()
            self._schedule_save()
        self.video_panel.set_edit_timeline(self.timeline)
        self._refresh_edit_summary()
        # Extract-list times are shown in the edited timeline's frame, so they
        # must refresh whenever a clip is split/deleted/reordered.
        self._push_extract_list()
        # Subtitle clip-bar band + overlay positions also move with the edit.
        self._push_subtitles()

    def _on_split(self) -> None:
        if self.timeline is None:
            return
        if self.timeline.split_at(self.video_panel.get_edit_playhead_ms()):
            self._after_timeline_changed()

    def _on_delete_clip(self, clip_id: str) -> None:
        if self.timeline is None:
            return
        if len(self.timeline.clips) <= 1:
            messagebox.showinfo("알림", "마지막 클립은 삭제할 수 없습니다.")
            return
        if self.timeline.delete(clip_id):
            self._after_timeline_changed()

    def _on_reorder_clip(self, clip_id: str, new_index: int) -> None:
        if self.timeline is None:
            return
        if self.timeline.move(clip_id, new_index):
            self._after_timeline_changed()

    def _on_snap_toggle(self, on: bool) -> None:
        self._snap = on
        self._save_settings()

    def _on_clip_to_extract(self, clip_id: str) -> None:
        """Send an edit-timeline clip's range to the extract list as a segment."""
        if self.store is None or self.timeline is None:
            return
        clip = next((c for c in self.timeline.clips if c.id == clip_id), None)
        if clip is None:
            return
        self._on_add_segment(clip.src_in_ms, clip.src_out_ms,
                             clip.src_in_frame, clip.src_out_frame)
        self.edit_panel.show_idle("추출 목록에 추가됨 — '추출 목록' 탭에서 내보내기")

    # --- subtitles ---

    # --- subtitle time axis: cues are stored in ORIGINAL source time so they
    #     stay glued to their footage across cut/join/reorder. These convert to/
    #     from the timeline (edited) time used by the playhead/preview/output. ---
    def _tl_to_src(self, tl_ms: int) -> int:
        """Timeline position -> original source ms (the frame being viewed)."""
        if self.timeline is None:
            return tl_ms
        loc = self.timeline.locate(tl_ms)
        return loc[1] if loc else tl_ms

    def _src_to_tl(self, src_ms: int) -> int:
        """Original source ms -> first timeline position that shows it."""
        if self.timeline is None:
            return src_ms
        pieces = self.timeline.source_range_to_timeline(src_ms, src_ms + 1)
        return pieces[0][0] if pieces else 0

    def _cue_display_range(self, c):
        """A cue's span in the edited timeline (first piece start .. last piece
        end) for display/editing, or None if its footage was cut away."""
        if self.timeline is None:
            return (c.start_ms, c.end_ms)
        pieces = self.timeline.source_range_to_timeline(c.start_ms, c.end_ms)
        if not pieces:
            return None
        return (pieces[0][0], pieces[-1][1])

    def _push_subtitles(self) -> None:
        """Hand the edit-tab cues + style + selection to the video panel, which
        shows whichever cue is active at the current playhead (live). Cues are in
        source time, so map each to its timeline piece(s); a cue whose footage was
        cut away maps to nothing and simply disappears."""
        if self._view != VIEW_EDIT:
            return  # the overlay belongs to whichever tab is showing
        if self.subtitle_track is None:
            self.video_panel.set_subtitles([], None)
            return
        if self.store is not None:
            self.video_panel.set_video_size(
                self.store.video_meta.width, self.store.video_meta.height)
        t = self.subtitle_track
        cues = []
        for c in t.cues:
            pieces = (self.timeline.source_range_to_timeline(c.start_ms, c.end_ms)
                      if self.timeline else [(c.start_ms, c.end_ms)])
            for ts, te in pieces:
                cues.append({"id": c.id, "start": ts, "end": te, "text": c.text,
                             "x": c.x, "y": c.y, "runs": c.runs(), "base": t.base_for(c)})
        self.video_panel.set_subtitles(cues, self._selected_sub_id)

    # --- encode tab (separate, imported subtitles; one global style) ---

    def _push_encode_subtitles(self) -> None:
        """Encode-tab cues + global style to the video panel for view-only preview
        (no drag/select on this tab)."""
        if self._view != VIEW_ENCODE:
            return  # the overlay belongs to whichever tab is showing
        if self.encode_track is None or self.encode_track.is_empty():
            self.video_panel.set_subtitles([], None)
            return
        if self.store is not None:
            self.video_panel.set_video_size(
                self.store.video_meta.width, self.store.video_meta.height)
        base = self.encode_track.style.to_dict()
        cues = [{"id": c.id, "start": c.start_ms, "end": c.end_ms, "text": c.text,
                 "x": c.x, "y": c.y, "runs": c.runs(), "base": base}
                for c in self.encode_track.cues]
        self.video_panel.set_subtitles(cues, None)

    def _refresh_encode_ui(self) -> None:
        ep = self.encode_panel
        self._refresh_library_ui()
        if self.encode_track is None:
            ep.set_cues([])
            ep.set_summary(0)
            self._push_encode_subtitles()
            return
        cues = [{"id": c.id, "start_ms": c.start_ms, "end_ms": c.end_ms, "text": c.text}
                for c in self.encode_track.sorted_cues()]
        ep.set_cues(cues)
        ep.set_summary(len(cues))
        ep.set_style(self.encode_track.style.to_dict())
        self._push_encode_subtitles()

    def _refresh_library_ui(self) -> None:
        entries = []
        for e in self.encoded_library.all():
            info = f"{e.width}×{e.height} · {format_ms_short(e.duration_ms)}"
            entries.append({"id": e.id, "title": e.title,
                            "exists": e.exists(), "info": info})
        self.encode_panel.set_library(entries)

    def _on_lib_add_manual(self) -> None:
        path = filedialog.askopenfilename(
            title="목록에 추가할 영상 선택",
            filetypes=[
                ("Video files", "*.mp4 *.mkv *.mov *.avi *.flv *.webm *.wmv *.m4v *.ts *.mpg *.mpeg"),
                ("All files", "*.*"),
            ],
        )
        if not path:
            return
        from core.exporter import video_meta_ffmpeg
        w, h, fps, dur = video_meta_ffmpeg(path)
        self.encoded_library.add(
            path=path, title=os.path.basename(path),
            src_video_id="", src_path="",
            width=w, height=h, duration_ms=dur, fps=fps, subtitle_data=None)
        self._refresh_library_ui()
        self.encode_panel.show_idle(f"목록에 추가됨: {os.path.basename(path)}")

    def _on_lib_load_edit(self, entry_id: str) -> None:
        self._load_library_entry(entry_id, VIEW_EDIT)

    def _on_lib_load_extract(self, entry_id: str) -> None:
        self._load_library_entry(entry_id, VIEW_EXTRACT)

    def _load_library_entry(self, entry_id: str, target_view: str) -> None:
        e = self.encoded_library.get(entry_id)
        if e is None:
            return
        if not e.exists():
            messagebox.showerror("오류", "파일을 찾을 수 없습니다 (이동·삭제됨).")
            self._refresh_library_ui()
            return
        # Reset the target tab to a blank session BEFORE switching, so _apply_view
        # restores an empty tab (clear_video, no video load) instead of reloading
        # that tab's old video. Then load the encoded video exactly once — this
        # kills the double-load that flashed the previous tab's subtitles.
        self._sessions[target_view] = SessionState()
        self._apply_view(target_view)
        self.view_switch.set(self._view_to_label[target_view])
        self.video_panel.open_video(e.path)

    def _on_lib_open_folder(self, entry_id: str) -> None:
        e = self.encoded_library.get(entry_id)
        if e is None:
            return
        folder = os.path.dirname(e.path)
        try:
            os.startfile(folder)
        except (AttributeError, OSError) as ex:
            messagebox.showinfo("알림", f"폴더를 열 수 없습니다:\n{folder}\n{ex}")

    def _on_lib_remove(self, entry_id: str) -> None:
        if not messagebox.askyesno(
                "목록에서 삭제", "이 항목을 목록에서 삭제할까요?\n(영상 파일 자체는 삭제되지 않습니다)"):
            return
        self.encoded_library.remove(entry_id)
        self._refresh_library_ui()

    def _persist_encode_subtitles(self) -> None:
        if self.store is not None and self.encode_track is not None:
            self.store.encode_subtitle_data = self.encode_track.to_dict()
            self._schedule_save()

    def _on_encode_import(self) -> None:
        if self.encode_track is None:
            messagebox.showinfo("알림", "영상을 먼저 불러오세요.")
            return
        path = filedialog.askopenfilename(
            title="자막 파일 선택",
            filetypes=[("자막 파일", "*.srt *.smi *.sami *.ass *.ssa"), ("모든 파일", "*.*")],
        )
        if path:
            self._import_subtitle_path(path)

    def _import_subtitle_path(self, path: str) -> None:
        try:
            cues = parse_subtitle_file(path)
        except Exception as e:
            messagebox.showerror("오류", f"자막을 불러올 수 없습니다:\n{e}")
            return
        if not cues:
            messagebox.showinfo("알림", "자막을 찾지 못했습니다.")
            return
        style = self.encode_track.style if self.encode_track is not None else None
        self.encode_track = SubtitleTrack()
        if style is not None:
            self.encode_track.style = style  # keep the current styling on re-import
        for (s, e, text) in cues:
            self.encode_track.add(s, e, text)
        self._persist_encode_subtitles()
        self._refresh_encode_ui()
        self.encode_panel.show_idle(f"불러옴: {os.path.basename(path)} ({len(cues)}개)")

    def _on_encode_seek(self, cue_id: str) -> None:
        if self.encode_track is None:
            return
        c = self.encode_track.get(cue_id)
        if c is not None:
            self.video_panel.seek_edit(c.start_ms)

    def _on_encode_style(self, props: dict) -> None:
        if self.encode_track is None:
            return
        s = self.encode_track.style
        for k, v in props.items():
            if hasattr(s, k):
                setattr(s, k, v)
        self._persist_encode_subtitles()
        self._push_encode_subtitles()

    def _on_encode_box_opacity_live(self, op: int) -> None:
        if self.encode_track is None:
            return
        self.encode_track.style.box_opacity = op
        self.video_panel.set_box_opacity_live(op)

    def _auto_detect_subtitle(self) -> Optional[str]:
        """A subtitle file sitting next to the video with the same stem."""
        if not self._current_video_path:
            return None
        stem, _ = os.path.splitext(self._current_video_path)
        for ext in (".srt", ".smi", ".sami", ".ass", ".ssa"):
            cand = stem + ext
            if os.path.isfile(cand):
                return cand
        return None

    def _on_sub_move(self, cue_id: str, x: float, y: float) -> None:
        if self.subtitle_track is None:
            return
        c = self.subtitle_track.get(cue_id)
        if c is None:
            return
        c.x, c.y = x, y
        self._persist_subtitles()
        self._push_subtitles()

    def _on_sub_resize(self, cue_id: str, size: int) -> None:
        """Live corner-handle drag: the overlay already re-rendered itself; just
        keep the model + the size field in the editor in sync (no disk write)."""
        c = self._cue_box(cue_id)
        if c is not None:
            c.box_style["font_size"] = int(size)
        self.edit_panel.subtitle_panel.set_size_value(size)

    def _on_sub_resize_commit(self, cue_id: str, size: int) -> None:
        c = self._cue_box(cue_id)
        if c is not None:
            c.box_style["font_size"] = int(size)
        self._persist_subtitles()
        self._push_subtitles()
        self.edit_panel.subtitle_panel.set_size_value(size)

    def _on_sub_deselect(self) -> None:
        # Clicking the video (outside the box) drops the selection: border off,
        # but the cue still shows if the playhead is within its range.
        if self._selected_sub_id is None:
            return
        self._selected_sub_id = None
        self.edit_panel.subtitle_panel.set_selected(None)
        self._push_subtitles()

    def _on_sub_select_overlay(self, cue_id: str) -> None:
        if self.subtitle_track is None or self.subtitle_track.get(cue_id) is None:
            return
        self._selected_sub_id = cue_id
        self._load_selected_into_editor()
        self._refresh_subtitles_ui()

    def _load_selected_into_editor(self) -> None:
        """Load the selected cue's rich text + timing into the editor. Only on
        explicit selection (not generic refresh) so typing isn't interrupted."""
        if self.subtitle_track is None or self._selected_sub_id is None:
            return
        c = self.subtitle_track.get(self._selected_sub_id)
        if c is None:
            return
        sp = self.edit_panel.subtitle_panel
        sp.set_selected(c.id)
        sp.set_content(c.text, c.spans, self.subtitle_track.base_for(c))
        ts, te = self._cue_display_range(c) or (c.start_ms, c.end_ms)
        sp.set_times(ts, te)

    def _refresh_subtitles_ui(self) -> None:
        sp = self.edit_panel.subtitle_panel
        if self.subtitle_track is None:
            sp.set_cues([])
            self._push_subtitles()
            return
        # One list row per timeline piece, sorted by timeline position. A cue
        # scattered to several places (by reordering) shows as several rows with
        # a "i/n" tag; a cut-away cue falls back to source time at the bottom.
        rows = []
        for c in self.subtitle_track.cues:
            spans = (self.timeline.source_range_spans(c.start_ms, c.end_ms)
                     if self.timeline else [(c.start_ms, c.end_ms, c.start_ms, c.end_ms)])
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
        sp.set_cues([d for _, d in rows])
        if self._selected_sub_id is not None:
            sp.set_selected(self._selected_sub_id)
        self._push_subtitles()

    def _persist_subtitles(self) -> None:
        if self.store is not None and self.subtitle_track is not None:
            self.store.subtitle_data = self.subtitle_track.to_dict()
            self._schedule_save()

    def _on_sub_add(self) -> None:
        if self.subtitle_track is None or self.timeline is None:
            messagebox.showinfo("알림", "영상을 먼저 불러오세요.")
            return
        src = self._tl_to_src(self.video_panel.get_edit_playhead_ms())
        dur = self.store.video_meta.duration_ms if self.store else 0
        end = min(src + 2000, dur) if dur > 0 else src + 2000
        if end <= src:
            end = src + 1000
        cue = self.subtitle_track.add(src, end, "자막")
        self._selected_sub_id = cue.id
        self._persist_subtitles()
        self._load_selected_into_editor()
        self._refresh_subtitles_ui()

    def _on_sub_seek(self, cue_id: str, seek_ms=None) -> None:
        if self.subtitle_track is None or self.subtitle_track.get(cue_id) is None:
            return
        self._selected_sub_id = cue_id
        self._load_selected_into_editor()
        # Jump to the clicked row's piece if given, else the cue's first piece.
        if seek_ms is not None:
            self.video_panel.seek_edit(int(seek_ms))
        else:
            self.video_panel.seek_edit(self._src_to_tl(self.subtitle_track.get(cue_id).start_ms))
        self._refresh_subtitles_ui()

    def _on_sub_delete(self, cue_id: str, src_start=None, src_end=None) -> None:
        if self.subtitle_track is None:
            return
        c = self.subtitle_track.get(cue_id)
        if c is None:
            return
        # A scattered cue's list row deletes only its own source span. No span (or
        # a span covering the whole cue) deletes the cue entirely.
        whole = (src_start is None or src_end is None
                 or (src_start <= c.start_ms and src_end >= c.end_ms))
        if whole:
            if self.subtitle_track.remove(cue_id):
                if self._selected_sub_id == cue_id:
                    self._selected_sub_id = None
                    self._push_subtitles()
                self._persist_subtitles()
                self._refresh_subtitles_ui()
            return

        ds = max(int(src_start), c.start_ms)
        de = min(int(src_end), c.end_ms)
        if de <= ds:
            return  # nothing of this cue in that span
        if ds <= c.start_ms:                 # front piece: trim the start forward
            c.start_ms = de
        elif de >= c.end_ms:                 # back piece: trim the end back
            c.end_ms = ds
        else:                                # middle piece: split into two cues
            orig_end = c.end_ms
            c.end_ms = ds
            nc = self.subtitle_track.add(de, orig_end, c.text)
            nc.spans = copy.deepcopy(c.spans)
            nc.box_style = copy.deepcopy(c.box_style)
            nc.x, nc.y = c.x, c.y
        self._persist_subtitles()
        self._refresh_subtitles_ui()

    def _frame_ms(self) -> int:
        try:
            fps = self.video_panel.player.get_fps()
        except Exception:
            fps = 30.0
        return max(1, int(round(1000.0 / max(1e-6, fps))))

    def _sub_apply_times(self, cue_id: str, start_ms, end_ms) -> None:
        if self.subtitle_track is None:
            return
        c = self.subtitle_track.get(cue_id)
        if c is None:
            return
        ns = c.start_ms if start_ms is None else max(0, int(start_ms))
        ne = c.end_ms if end_ms is None else max(0, int(end_ms))
        if ne <= ns:  # keep a minimum length, clamping whichever end didn't move
            if end_ms is None:
                ns = max(0, ne - 100)
            else:
                ne = ns + 100
        c.start_ms, c.end_ms = ns, ne
        self._persist_subtitles()
        self._refresh_subtitles_ui()
        ts, te = self._cue_display_range(c) or (c.start_ms, c.end_ms)
        self.edit_panel.subtitle_panel.set_times(ts, te)

    def _on_sub_runs_changed(self, text: str, spans) -> None:
        """The rich-text editor changed: store text + per-character runs."""
        if self.subtitle_track is None or self._selected_sub_id is None:
            return
        c = self.subtitle_track.get(self._selected_sub_id)
        if c is None:
            return
        c.text = text
        c.spans = spans
        self._persist_subtitles()
        self._refresh_subtitles_ui()  # updates list preview/badge + overlay

    def _cue_box(self, cue_id):
        """The selected cue with a materialized per-cue base (box) style."""
        c = self.subtitle_track.get(cue_id) if self.subtitle_track else None
        if c is None:
            return None
        if c.box_style is None:
            c.box_style = self.subtitle_track.style.to_dict()
        return c

    def _on_sub_base_text_style(self, props: dict) -> None:
        """No selection: apply text props to THIS cue's base (lower priority
        than per-character runs)."""
        if self._selected_sub_id is None:
            return
        c = self._cue_box(self._selected_sub_id)
        if c is None:
            return
        for k in ("font_size", "color", "bold", "font_family", "italic"):
            if k in props:
                c.box_style[k] = props[k]
        self._persist_subtitles()
        self._push_subtitles()

    def _on_sub_box_style(self, props: dict) -> None:
        """Outline / background box: this cue's base (box) style."""
        if self._selected_sub_id is None:
            return
        c = self._cue_box(self._selected_sub_id)
        if c is None:
            return
        for k, v in props.items():
            c.box_style[k] = v
        self._persist_subtitles()
        self._push_subtitles()

    def _on_sub_box_opacity_live(self, op: int) -> None:
        """Live opacity drag: retune the overlay box alpha instantly, with no
        disk write or text re-render. The final value is persisted on settle by
        _on_sub_box_style."""
        if self._selected_sub_id is None:
            return
        c = self._cue_box(self._selected_sub_id)
        if c is None:
            return
        c.box_style["box_opacity"] = op
        self.video_panel.set_box_opacity_live(op)

    def _on_sub_bulk_apply(self) -> None:
        """Copy the selected cue's base style to ALL cues (global base); per-
        character run overrides keep priority."""
        if self.subtitle_track is None or self._selected_sub_id is None:
            return
        base = self.subtitle_track.base_for(self.subtitle_track.get(self._selected_sub_id))
        s = self.subtitle_track.style
        for k, v in base.items():
            if hasattr(s, k):
                setattr(s, k, v)
        for cc in self.subtitle_track.cues:
            cc.box_style = None
        self._persist_subtitles()
        self._refresh_subtitles_ui()
        self.edit_panel.show_idle("전체 자막에 일괄 적용됨")

    def _on_sub_set_times(self, cue_id: str, start_str: str, end_str: str) -> None:
        # The fields show edited-timeline time; convert back to source time.
        s = parse_time_string(start_str)
        e = parse_time_string(end_str)
        self._sub_apply_times(
            cue_id,
            self._tl_to_src(s) if s is not None else None,
            self._tl_to_src(e) if e is not None else None)

    def _on_sub_set_duration(self, cue_id: str, dur_str: str) -> None:
        if self.subtitle_track is None:
            return
        c = self.subtitle_track.get(cue_id)
        if c is None:
            return
        try:
            dur = int(round(float(dur_str) * 1000))
        except (ValueError, TypeError):
            return
        self._sub_apply_times(cue_id, c.start_ms, c.start_ms + max(100, dur))

    def _on_sub_grab(self, cue_id: str, which: str) -> None:
        src = self._tl_to_src(self.video_panel.get_edit_playhead_ms())
        if which == "start":
            self._sub_apply_times(cue_id, src, None)
        else:
            self._sub_apply_times(cue_id, None, src)

    def _on_sub_nudge(self, cue_id: str, which: str, frames: int) -> None:
        if self.subtitle_track is None:
            return
        c = self.subtitle_track.get(cue_id)
        if c is None:
            return
        step = self._frame_ms() * frames
        if which == "start":
            self._sub_apply_times(cue_id, c.start_ms + step, None)
        else:
            self._sub_apply_times(cue_id, None, c.end_ms + step)

    def _on_sub_export_ass(self) -> None:
        # Export as .ass so the authored styling (font, size, box, outline,
        # position) is preserved — exactly what the preview/burn-in use. SRT
        # would drop all of it.
        if self.subtitle_track is None or self.subtitle_track.is_empty():
            messagebox.showinfo("알림", "내보낼 자막이 없습니다.")
            return
        if self.store is None:
            return
        out_dir = self._effective_output_dir()
        try:
            os.makedirs(out_dir, exist_ok=True)
        except OSError:
            pass
        w = self.store.video_meta.width or 1920
        h = self.store.video_meta.height or 1080
        stem = os.path.splitext(os.path.basename(self._current_video_path or "subtitle"))[0]
        path = self._unique_path(out_dir, stem, ".ass")
        try:
            with open(path, "w", encoding="utf-8") as f:
                f.write(to_ass(self.subtitle_track, w, h))
            self.edit_panel.show_idle(f"자막파일 저장: {os.path.basename(path)}")
        except OSError as e:
            messagebox.showerror("오류", f"자막파일 저장 실패:\n{e}")

    def _on_export(self) -> None:
        if self._current_video_path is None or self.store is None:
            messagebox.showinfo("알림", "영상을 먼저 불러오세요.")
            return
        if self.exporter.is_busy():
            messagebox.showinfo("알림", "이미 내보내는 작업이 진행 중입니다.")
            return

        # Encode tab: burn the imported subtitles over the WHOLE (uncut) video.
        # Edit tab: cut & join with this video's authored subtitles.
        encode = (self._view == VIEW_ENCODE)
        panel = self.encode_panel if encode else self.edit_panel
        if encode:
            if self.encode_track is None or self.encode_track.is_empty():
                messagebox.showinfo("알림", "입힐 자막이 없습니다. 자막파일을 불러오세요.")
                return
            track = self.encode_track
            ass_path = self._build_ass_for(track)
            m = self.store.video_meta
            timeline = Timeline.whole(m.duration_ms, m.fps)
            suffix = "_자막"
        else:
            if self.timeline is None or self.timeline.is_empty():
                messagebox.showinfo("알림", "남은 클립이 없습니다.")
                return
            track = self.subtitle_track
            ass_path = self._build_subtitle_ass()
            timeline = self.timeline
            suffix = "_편집"

        out_dir = self._effective_output_dir()
        try:
            os.makedirs(out_dir, exist_ok=True)
        except OSError as e:
            messagebox.showerror("오류", f"저장 폴더를 만들 수 없습니다:\n{e}")
            return
        stem = os.path.splitext(os.path.basename(self._current_video_path))[0]
        out_path = self._unique_path(out_dir, f"{stem}{suffix}", ".mp4")
        fonts_dir, fonts_temp = self._build_subtitle_fonts_dir(track) if ass_path else (None, False)
        volume = self.encode_panel.get_volume() if encode else 1.0
        req = ExportRequest(timeline, self._current_video_path, out_path,
                            ass_path=ass_path, fonts_dir=fonts_dir, volume=volume)
        panel.set_export_enabled(False)
        msg = "내보내는 중… (자막 굽기 + GPU 인코딩)" if ass_path else "내보내는 중… (GPU 인코딩)"
        panel.show_busy(msg)

        temp_fonts = fonts_dir if fonts_temp else None

        # Encode results get registered in the library (for re-loading later).
        lib_info = None
        if encode:
            m = self.store.video_meta
            lib_info = {
                "src_video_id": self.store.video_id,
                "src_path": self._current_video_path,
                "width": m.width, "height": m.height,
                "duration_ms": m.duration_ms, "fps": m.fps,
                "subtitle_data": self.encode_track.to_dict(),
            }

        def on_done(ok: bool, err: str) -> None:
            self.after(0, lambda: self._on_export_done(ok, err, out_path, ass_path, temp_fonts, panel, lib_info))

        def on_progress(frac: float, elapsed: float, eta: float) -> None:
            self.after(0, lambda: panel.set_progress(frac, elapsed, eta))

        self.exporter.export(req, on_done, on_progress)

    def _on_export_done(self, ok: bool, err: str, out_path: str,
                        ass_path=None, temp_fonts=None, panel=None, lib_info=None) -> None:
        if panel is None:
            panel = self.edit_panel
        # Clean up the temp .ass + per-export font dir (ffmpeg already copied
        # what it needed into its own workdir before this fires).
        if ass_path and os.path.isfile(ass_path):
            try:
                os.remove(ass_path)
            except OSError:
                pass
        if temp_fonts and os.path.isdir(temp_fonts):
            import shutil
            shutil.rmtree(temp_fonts, ignore_errors=True)
        panel.set_export_enabled(True)
        if ok:
            if lib_info is not None and os.path.isfile(out_path):
                try:
                    self.encoded_library.add(
                        path=out_path, title=os.path.basename(out_path), **lib_info)
                    self._refresh_encode_ui()  # show the new entry in the list
                except Exception as e:
                    print(f"[lib] register failed: {e}")
            panel.show_idle(f"완료: {os.path.basename(out_path)}")
        else:
            panel.show_idle("실패")
            messagebox.showerror("내보내기 실패", err[:500])

    def _build_subtitle_ass(self) -> Optional[str]:
        # Edit-tab cues are in source time; convert to the edited timeline so the
        # burn lands on the right frames (and cut-away cues drop out).
        if self.subtitle_track is None or self.subtitle_track.is_empty() \
                or self.timeline is None:
            return None
        return self._build_ass_for(self._subtrack_to_timeline(self.subtitle_track, self.timeline))

    def _subtrack_to_timeline(self, track, timeline):
        """Map a source-time subtitle track onto `timeline` (edited) time, for
        burn/extract. A cue split across clips becomes several cues; a cue whose
        footage was deleted maps to nothing."""
        from core.subtitle import SubtitleTrack
        cues = []
        for c in track.cues:
            for ts, te in timeline.source_range_to_timeline(c.start_ms, c.end_ms):
                nc = copy.deepcopy(c)
                nc.start_ms = ts
                nc.end_ms = te
                cues.append(nc)
        return SubtitleTrack(cues=cues, style=track.style)

    def _build_ass_for(self, track) -> Optional[str]:
        """Write a subtitle track to a temp .ass for burn-in, or None."""
        if track is None or track.is_empty() or self.store is None:
            return None
        w = self.store.video_meta.width or 1920
        h = self.store.video_meta.height or 1080
        import tempfile
        fd, path = tempfile.mkstemp(suffix=".ass", prefix="vc_sub_")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(to_ass(track, w, h))
        except OSError:
            return None
        return path

    def _build_subtitle_fonts_dir(self, track=None):
        """Collect every font file the track actually uses into a temp dir for
        libass. Returns (dir, is_temp). If only the bundled default is used, the
        bundled fonts dir is returned (no temp, nothing to clean up)."""
        default_dir = os.path.join(RESOURCE_DIR, "assets", "fonts")
        if track is None:
            track = self.subtitle_track
        if track is None or track.is_empty():
            return default_dir, False

        families = set()
        track_default = track.style.to_dict().get("font_family") or FONT_FAMILY
        families.add(track_default)
        for c in track.cues:
            base = track.base_for(c)
            if base.get("font_family"):
                families.add(base["font_family"])
            for sp in (c.spans or []):
                st = sp.get("style") or {}
                if st.get("font_family"):
                    families.add(st["font_family"])

        # Only the bundled default in use -> no need to gather anything.
        if families <= {FONT_FAMILY}:
            return default_dir, False

        from core.fonts import font_path_for
        paths = set()
        for fam in families:
            for bold in (False, True):
                p = font_path_for(fam, bold)
                if p and os.path.isfile(p):
                    paths.add(p)
        for p in (FONT_REGULAR_PATH, FONT_BOLD_PATH):  # keep default as fallback
            if os.path.isfile(p):
                paths.add(p)

        import tempfile
        import shutil
        d = tempfile.mkdtemp(prefix="vc_fonts_")
        for p in paths:
            try:
                shutil.copy(p, d)
            except OSError:
                pass
        return d, True

    @staticmethod
    def _sanitize_name(name: str) -> str:
        invalid = set('<>:"/\\|?*')
        safe = "".join(c if c not in invalid else "_" for c in (name or "")).strip().rstrip(".")
        return safe or "untitled"

    def _unique_path(self, output_dir: str, stem: str, ext: str) -> str:
        base = os.path.join(output_dir, f"{stem}{ext}")
        if not os.path.exists(base):
            return base
        n = 2
        while True:
            cand = os.path.join(output_dir, f"{stem}_{n}{ext}")
            if not os.path.exists(cand):
                return cand
            n += 1

    # --- work-history reset / backup / restore ---

    def _timeline_is_pristine(self) -> bool:
        if self.timeline is None or self.store is None:
            return True
        cl = self.timeline.clips
        if len(cl) != 1:
            return False
        dur = self.store.video_meta.duration_ms
        return cl[0].src_in_ms == 0 and abs(cl[0].src_out_ms - dur) <= 1

    def _on_reset_timeline(self) -> None:
        if self.store is None or self.timeline is None:
            return
        if not messagebox.askyesno(
            "초기화", "자르고 붙이기 작업을 초기화할까요?\n현재 상태는 백업 폴더에 자동 저장됩니다."
        ):
            return
        if not self._timeline_is_pristine():
            create_backup(self.store.video_id, "timeline", self.timeline.to_dict())
        m = self.store.video_meta
        self.timeline = Timeline.whole(m.duration_ms, m.fps)
        self._after_timeline_changed()
        self.edit_panel.show_idle("초기화됨")

    def _on_restore_timeline(self) -> None:
        if self.store is None:
            return
        path = self._pick_backup("timeline", "백업에서 복원 — 자르고 붙이기")
        if not path:
            return
        data = load_backup(path)
        if not isinstance(data, dict):
            messagebox.showerror("오류", "백업 파일을 읽을 수 없습니다.")
            return
        if not self._timeline_is_pristine():
            create_backup(self.store.video_id, "timeline", self.timeline.to_dict())
        m = self.store.video_meta
        self.timeline = Timeline.from_dict(data, m.duration_ms, m.fps)
        self._after_timeline_changed()
        self.edit_panel.show_idle("복원됨")

    def _on_reset_segments(self) -> None:
        if self.store is None:
            return
        if not messagebox.askyesno(
            "초기화", "구간 추출 목록을 초기화할까요?\n현재 목록은 백업 폴더에 자동 저장됩니다."
        ):
            return
        if self.store.segments:
            create_backup(self.store.video_id, "segments", self.store.segments_snapshot())
        self.store.clear_segments()
        self._refresh_segments_ui()
        self.segment_panel.show_idle("초기화됨")

    def _on_restore_segments(self) -> None:
        if self.store is None:
            return
        path = self._pick_backup("segments", "백업에서 복원 — 구간 추출")
        if not path:
            return
        data = load_backup(path)
        if not isinstance(data, list):
            messagebox.showerror("오류", "백업 파일을 읽을 수 없습니다.")
            return
        if self.store.segments:
            create_backup(self.store.video_id, "segments", self.store.segments_snapshot())
        self.store.restore_segments(data)
        self._refresh_segments_ui()
        self.segment_panel.show_idle("복원됨")

    def _pick_backup(self, kind: str, title: str) -> Optional[str]:
        backups = list_backups(self.store.video_id, kind)
        if not backups:
            messagebox.showinfo("알림", "저장된 백업이 없습니다.")
            return None
        top = tk.Toplevel(self)
        top.title(title)
        top.transient(self)
        top.grab_set()
        top.geometry("440x340")
        ctk.CTkLabel(top, text="복원할 백업을 선택하세요 (최신순):").pack(
            anchor="w", padx=12, pady=(12, 4))
        listbox = tk.Listbox(top, font=("Pretendard", 11), activestyle="dotbox")
        for b in backups:
            listbox.insert("end", b["label"])
        listbox.pack(fill="both", expand=True, padx=12, pady=4)
        listbox.selection_set(0)
        result = {"path": None}

        def do_restore():
            sel = listbox.curselection()
            if sel:
                result["path"] = backups[sel[0]]["path"]
            top.destroy()

        btns = ctk.CTkFrame(top, fg_color="transparent")
        btns.pack(fill="x", padx=12, pady=(0, 12))
        ctk.CTkButton(btns, text="복원", command=do_restore).pack(side="right")
        ctk.CTkButton(btns, text="취소", fg_color="#666", hover_color="#555",
                      command=top.destroy).pack(side="right", padx=(0, 8))
        listbox.bind("<Double-Button-1>", lambda _e: do_restore())
        top.wait_window()
        return result["path"]

    def _on_video_loaded(self, path: str, meta: PlayerMeta) -> None:
        self._current_video_path = path
        video_id = compute_video_id(path)
        dto = VideoMetaDTO(
            original_path=path,
            size_bytes=os.path.getsize(path),
            duration_ms=meta.duration_ms,
            fps=meta.fps,
            width=meta.width,
            height=meta.height,
        )
        self.store = SegmentStore(video_id, dto)
        self.store.on_save_requested = self._schedule_save
        self.store.load()
        self.video_panel.set_video_size(meta.width, meta.height)
        self._refresh_segments_ui()

        # Build the editor timeline (restore saved, else the whole video).
        self.timeline = Timeline.from_dict(
            self.store.timeline_data, meta.duration_ms, meta.fps)
        self.store.timeline_data = self.timeline.to_dict()
        self.video_panel.set_edit_timeline(self.timeline)
        self._refresh_edit_summary()

        self.subtitle_track = SubtitleTrack.from_dict(self.store.subtitle_data)
        # Migrate legacy cues (stored in timeline time) to source time, once per
        # video. For an unedited timeline this is a no-op (timeline == source).
        if self.store.subtitle_axis != "source" and not self.subtitle_track.is_empty():
            for c in self.subtitle_track.cues:
                c.start_ms = self._tl_to_src(c.start_ms)
                c.end_ms = self._tl_to_src(c.end_ms)
                if c.end_ms <= c.start_ms:
                    c.end_ms = c.start_ms + 100
        self.store.subtitle_axis = "source"
        self.store.subtitle_data = self.subtitle_track.to_dict()
        self._selected_sub_id = None

        # Encode tab: separate track. If empty, auto-detect a sidecar subtitle.
        self.encode_track = SubtitleTrack.from_dict(self.store.encode_subtitle_data)
        if self.encode_track.is_empty():
            auto = self._auto_detect_subtitle()
            if auto:
                try:
                    for (s, e, text) in parse_subtitle_file(auto):
                        self.encode_track.add(s, e, text)
                except Exception:
                    pass
        self.store.encode_subtitle_data = self.encode_track.to_dict()

        # Refresh only the current tab's subtitle UI/overlay (each tab = own video).
        if self._view == VIEW_ENCODE:
            self._refresh_encode_ui()
        else:
            self._refresh_subtitles_ui()

        self._reset_undo_history()  # baseline for undo/redo of this video
        self._refresh_output_ui()  # show source folder if "save to source" is on

    def _on_add_segment(self, start_ms: int, end_ms: int,
                        start_frame: int, end_frame: int) -> None:
        if self.store is None or self._current_video_path is None:
            return
        thumb_dir = video_thumbnail_dir(self.store.video_id)
        os.makedirs(thumb_dir, exist_ok=True)
        thumb_path = ""
        import uuid as _uuid
        preview_id = _uuid.uuid4().hex
        try:
            thumb_path = os.path.join(thumb_dir, f"{preview_id}.jpg")
            generate_thumbnail(self._current_video_path, start_ms, thumb_path)
        except Exception as e:
            print(f"[thumb] failed: {e}")
            thumb_path = ""

        seg = self.store.add(start_ms, end_ms, start_frame, end_frame, thumb_path)
        if thumb_path and os.path.isfile(thumb_path):
            final = os.path.join(thumb_dir, f"{seg.id}.jpg")
            try:
                os.replace(thumb_path, final)
                seg.thumbnail_path = final
                self._schedule_save()
            except OSError:
                pass

        self._refresh_segments_ui()

    def _on_segment_click(self, segment_id: str) -> None:
        if self.store is None:
            return
        for seg in self.store.all_segments():
            if seg.id == segment_id:
                self.video_panel.show_segment(seg)
                return

    def _on_apply_segment_edit(self, segment_id: str,
                               start_ms: int, end_ms: int,
                               start_frame: int, end_frame: int) -> None:
        if self.store is None:
            return
        self.store.update_times(
            segment_id,
            start_ms=start_ms, end_ms=end_ms,
            start_frame=start_frame, end_frame=end_frame,
        )
        self._refresh_segments_ui()

    def _on_active_cleared(self) -> None:
        self.segment_panel.cancel_edit()
        self.segment_panel.clear_active()

    def _on_rename_commit(self, segment_id: str, new_title: str) -> None:
        if self.store is None:
            return
        self.store.rename(segment_id, new_title)
        self._refresh_segments_ui()

    def _on_edit_state(self, editing: bool) -> None:
        # While renaming, lock timeline interaction so markers can't be moved.
        self.video_panel.set_timeline_enabled(not editing)

    def _on_delete_segment(self, segment_id: str) -> None:
        if self.store is None:
            return
        if not messagebox.askyesno("삭제 확인", "이 구간을 목록에서 삭제할까요?\n(자르기 이력은 유지됩니다)"):
            return
        self.store.remove(segment_id)
        self._refresh_segments_ui()

    def _is_text_focused(self) -> bool:
        w = self.focus_get()
        if w is None:
            return False
        cls = w.winfo_class()
        return cls in ("Entry", "Text", "TEntry", "TText")

    def _on_key_left(self, _ev) -> None:
        if self._is_text_focused():
            return
        self.video_panel.seek_relative(-self.video_panel.get_seek_step_ms())

    def _on_key_right(self, _ev) -> None:
        if self._is_text_focused():
            return
        self.video_panel.seek_relative(self.video_panel.get_seek_step_ms())

    def _on_key_frame_back(self, _ev) -> None:
        if self._is_text_focused():
            return
        self.video_panel.seek_frame_relative(-1)

    def _on_key_frame_fwd(self, _ev) -> None:
        if self._is_text_focused():
            return
        self.video_panel.seek_frame_relative(1)

    def _on_key_space(self, _ev) -> None:
        if self._is_text_focused():
            return
        self.video_panel.toggle_play_external()

    def _on_key_set_start(self, _ev) -> None:
        if self._is_text_focused():
            return
        self.video_panel.trigger_set_start()

    def _on_key_set_end(self, _ev) -> None:
        if self._is_text_focused():
            return
        self.video_panel.trigger_set_end()

    def _on_key_delete(self, _ev) -> None:
        if self._is_text_focused() or self._view != VIEW_EDIT:
            return
        cid = self.video_panel.selected_clip_id()
        if cid is not None:
            self._on_delete_clip(cid)

    def _on_segment_panel_bg_click(self) -> None:
        self.video_panel.clear_to_idle()

    def _on_change_output(self) -> None:
        path = filedialog.askdirectory(
            title="자른 영상을 저장할 폴더 선택",
            initialdir=self._output_dir if os.path.isdir(self._output_dir) else None,
        )
        if not path:
            return
        self._output_dir = os.path.normpath(path)
        self._refresh_output_ui()
        self._save_settings()

    def _effective_output_dir(self) -> str:
        """Where cuts are written: the source video's folder if requested,
        otherwise the configured output folder."""
        if self._save_to_source and self._current_video_path:
            return os.path.dirname(self._current_video_path)
        return self._output_dir

    def _refresh_output_ui(self) -> None:
        if self._save_to_source:
            if self._current_video_path:
                text = os.path.dirname(self._current_video_path)
            else:
                text = "(영상을 불러오면 그 폴더에 저장됩니다)"
        else:
            text = self._output_dir
        self.segment_panel.set_output_state(self._save_to_source, text)
        self.edit_panel.set_output_state(self._save_to_source, text)
        self.encode_panel.set_output_state(self._save_to_source, text)

    def _on_save_to_source_toggle(self, checked: bool) -> None:
        self._save_to_source = checked
        self._refresh_output_ui()
        self._save_settings()

    def _on_open_output(self) -> None:
        path = self._effective_output_dir()
        try:
            os.makedirs(path, exist_ok=True)
        except OSError:
            pass
        try:
            os.startfile(path)  # Windows: open in Explorer
        except (AttributeError, OSError) as e:
            messagebox.showinfo("알림", f"폴더를 열 수 없습니다:\n{path}\n{e}")

    def _resolve_output_dir(self, saved: Optional[str]) -> str:
        if isinstance(saved, str) and saved.strip():
            return os.path.normpath(saved)
        return OUTPUT_DIR

    def _load_settings(self) -> dict:
        try:
            if not os.path.isfile(WINDOW_STATE_PATH):
                return {}
            with open(WINDOW_STATE_PATH, "r", encoding="utf-8") as f:
                state = json.load(f)
            return state if isinstance(state, dict) else {}
        except (OSError, json.JSONDecodeError):
            return {}

    def _save_settings(self) -> None:
        self._split_save_after = None
        self._settings["geometry"] = self.geometry()
        self._settings["output_dir"] = self._output_dir
        self._settings["save_to_source"] = self._save_to_source
        self._settings["split_fraction"] = round(self._split_fraction, 4)
        self._settings["view"] = self._view
        self._settings["snap"] = self._snap
        try:
            with open(WINDOW_STATE_PATH, "w", encoding="utf-8") as f:
                json.dump(self._settings, f, ensure_ascii=False, indent=2)
        except OSError:
            pass

    def _on_close(self) -> None:
        for after_id in (self._split_save_after, self._save_after_id):
            if after_id is not None:
                try:
                    self.after_cancel(after_id)
                except Exception:
                    pass
        self._flush_pending_save()   # capture the last edit before backing up
        self._save_settings()
        self._gd_backup_on_close()   # one final backup to Drive (if linked/changed)
        try:
            self.video_panel.destroy_overlay()
        except Exception:
            pass
        try:
            self.video_panel.player.stop()
        except Exception:
            pass
        self.destroy()

    def _on_cut_all(self) -> None:
        if self.store is None:
            return
        self._run_cut(self.store.all_segments())

    def _on_cut_selected(self) -> None:
        if self.store is None:
            return
        checked = set(self.segment_panel.checked_ids())
        if not checked:
            messagebox.showinfo("알림", "체크된 항목이 없습니다.")
            return
        segs = [s for s in self.store.all_segments() if s.id in checked]
        self._run_cut(segs)

    def _on_edit_extract_export(self) -> None:
        """Cut the whole extract list straight from the editor's 추출 목록 tab."""
        if self.store is None:
            return
        segs = self.store.all_segments()
        if not segs:
            messagebox.showinfo("알림", "추출 목록이 비어 있습니다.")
            return
        reencode = self.edit_panel.is_precise_cut()
        include_sub = self.edit_panel.is_subtitle_extract()
        has_subs = (include_sub and self.subtitle_track is not None
                    and not self.subtitle_track.is_empty())
        passthrough = self._timeline_is_passthrough()
        # No encoding needed (no subtitle to burn AND no cut/join edit): cut
        # straight from the source — stream-copy (fast) or, if precise, re-encode
        # just the requested range. Otherwise encode each segment on its own.
        if not has_subs and passthrough:
            self._run_cut(segs, source="edit", reencode=reencode)
        else:
            self._run_edit_extract(segs, include_sub=include_sub)

    def _timeline_is_passthrough(self) -> bool:
        """True when the timeline is the whole source uncut (edited == original)."""
        tl = self.timeline
        if tl is None or len(tl.clips) != 1:
            return False
        c = tl.clips[0]
        dur = self.store.video_meta.duration_ms if self.store else 0
        return c.src_in_ms <= 0 and c.src_out_ms >= dur

    # --- editor extract: encode each extract segment on its own (whichever
    #     needs encoding because of subtitles or a cut/join edit) ---
    def _run_edit_extract(self, segments: List[Segment], include_sub: bool = True) -> None:
        if self._current_video_path is None or self.store is None:
            return
        if self.exporter.is_busy() or self.cutter.is_busy():
            messagebox.showinfo("알림", "이미 작업이 진행 중입니다.")
            return
        if self.timeline is None or self.timeline.is_empty():
            messagebox.showinfo("알림", "남은 클립이 없습니다.")
            return
        out_dir = self._effective_output_dir()
        try:
            os.makedirs(out_dir, exist_ok=True)
        except OSError as e:
            messagebox.showerror("오류", f"저장 폴더를 만들 수 없습니다:\n{e}")
            return

        has_subs = include_sub and not self.subtitle_track.is_empty()

        # Map each extract segment onto the current timeline. Single-piece only for
        # now; split/deleted ranges are skipped.
        pieces_jobs = []   # (segment, tl_start_ms, tl_end_ms)
        skipped = []
        for s in segments:
            pcs = self.timeline.source_range_to_timeline(s.start_ms, s.end_ms)
            if not pcs:
                skipped.append((s.title, "편집으로 삭제된 구간"))
                continue
            if len(pcs) > 1:
                skipped.append((s.title, "편집으로 나뉜 구간(이어붙이기 미지원)"))
                continue
            pieces_jobs.append((s, pcs[0][0], pcs[0][1]))
        if not pieces_jobs:
            self.edit_panel.show_cut_idle("추출할 구간이 없습니다")
            if skipped:
                messagebox.showwarning(
                    "건너뜀", "\n".join(f"- {t}: {why}" for t, why in skipped[:8]))
            return

        self._run_segmented_extract(pieces_jobs, skipped, out_dir, has_subs)

    # --- per-segment extract: encode each extracted piece on its own ---
    def _run_segmented_extract(self, pieces_jobs, skipped, out_dir, include_sub) -> None:
        self._seg_jobs = pieces_jobs
        self._seg_idx = 0
        self._seg_results = []
        self._seg_skipped = skipped
        self._seg_out_dir = out_dir
        self._seg_include_sub = include_sub
        self._seg_cancelled = False
        self.edit_panel.set_extract_busy(True)
        self._encode_next_segment()

    def _encode_next_segment(self) -> None:
        idx = self._seg_idx
        total = len(self._seg_jobs)
        if idx >= total:
            self._segmented_done()
            return
        seg, ps, pe = self._seg_jobs[idx]
        mini_tl = self._mini_timeline_for(seg)
        ass_path = None
        temp_fonts = None
        if self._seg_include_sub:
            # Cues are in source time; map them onto this segment's mini-timeline.
            sub = self._subtrack_to_timeline(self.subtitle_track, mini_tl)
            if not sub.is_empty():
                ass_path = self._build_ass_for(sub)
                fonts_dir, fonts_temp = self._build_subtitle_fonts_dir(self.subtitle_track)
                temp_fonts = fonts_dir if fonts_temp else None
            else:
                fonts_dir = None
        else:
            fonts_dir = None
        stem = self._sanitize_name(seg.title)
        out_path = self._unique_path(self._seg_out_dir, stem, ".mp4")
        req = ExportRequest(mini_tl, self._current_video_path, out_path,
                            ass_path=ass_path, fonts_dir=fonts_dir if ass_path else None)
        label = f"구간 {idx + 1}/{total} 인코딩"
        self.edit_panel.show_extract_encoding(0.0, label)

        def on_progress(frac: float, elapsed: float, eta: float) -> None:
            self.after(0, lambda: self.edit_panel.show_extract_encoding(frac, label))

        def on_done(ok: bool, err: str) -> None:
            self.after(0, lambda: self._after_segment(idx, ok, err, out_path,
                                                      ass_path, temp_fonts))

        self.exporter.export(req, on_done, on_progress)

    def _after_segment(self, idx, ok, err, out_path, ass_path, temp_fonts) -> None:
        self._cleanup_burn(ass_path, temp_fonts)
        seg = self._seg_jobs[idx][0]
        if err == "취소됨":
            self._safe_remove(out_path)
            self._seg_cancelled = True
            self._segmented_done()
            return
        if ok and os.path.isfile(out_path):
            self._seg_results.append((seg.title, True, ""))
            if self.store is not None:
                self.store.record_cut(seg.start_ms, seg.end_ms, out_path)
        else:
            self._safe_remove(out_path)
            self._seg_results.append((seg.title, False, err or "인코딩 실패"))
        self._seg_idx += 1
        self._encode_next_segment()

    def _segmented_done(self) -> None:
        ok = sum(1 for _, good, _ in self._seg_results if good)
        fail = len(self._seg_results) - ok
        cancelled = self._seg_cancelled
        self.edit_panel.show_cut_idle(
            f"취소됨 (성공 {ok}개)" if cancelled else f"완료: 성공 {ok} / 실패 {fail}")
        self.edit_panel.set_extract_busy(False)
        if self.store is not None:
            self._refresh_segments_ui()
        if not cancelled:
            msgs = [f"- {t}: {why}" for t, good, why in self._seg_results if not good]
            msgs += [f"- {t}: {why}" for t, why in self._seg_skipped]
            if msgs:
                messagebox.showwarning("일부 건너뜀/실패", "\n".join(msgs[:8]))
        self._seg_cancelled = False

    def _mini_timeline_for(self, seg):
        """A timeline covering just this segment's portion of the edit — the source
        clip pieces it overlaps, in timeline order — so a per-segment encode matches
        the full edit exactly (a deleted middle stays deleted)."""
        clips = []
        for c in self.timeline.clips:
            lo = max(seg.start_ms, c.src_in_ms)
            hi = min(seg.end_ms, c.src_out_ms)
            if hi > lo:
                clips.append(Clip(id=uuid.uuid4().hex, src_in_ms=lo, src_out_ms=hi,
                                  src_in_frame=0, src_out_frame=0))
        return Timeline(self.timeline.fps, clips)

    def _cleanup_burn(self, ass_path, temp_fonts) -> None:
        if ass_path and os.path.isfile(ass_path):
            try:
                os.remove(ass_path)
            except OSError:
                pass
        if temp_fonts and os.path.isdir(temp_fonts):
            import shutil
            shutil.rmtree(temp_fonts, ignore_errors=True)

    @staticmethod
    def _safe_remove(path) -> None:
        if path and os.path.isfile(path):
            try:
                os.remove(path)
            except OSError:
                pass

    # The cut runs the same either way; only the progress UI differs by source.
    def _cut_set_enabled(self, on: bool) -> None:
        if self._cut_source == "edit":
            self.edit_panel.set_extract_busy(not on)
        else:
            self.segment_panel.set_cut_enabled(on)

    # --- settings / google drive ---
    def _open_settings(self) -> None:
        from ui.settings_window import SettingsWindow
        from core import gdrive
        if self._settings_win is not None:
            try:
                self._settings_win.lift()
                self._settings_win.focus_set()
                return
            except Exception:
                self._settings_win = None
        win = SettingsWindow(self)
        self._settings_win = win
        win.on_login = self._gd_login
        win.on_logout = self._gd_logout
        win.on_backup_now = self._gd_backup_now
        win.on_refresh = self._gd_refresh_versions
        win.on_restore = self._gd_restore
        win.set_configured(gdrive.is_configured())
        win.set_linked(gdrive.is_linked())  # triggers a version refresh if linked

        # Reopen at its last position, else centered over the main window.
        pos = self._settings.get("settings_win_pos")
        if pos:
            try:
                win.geometry(pos)
            except Exception:
                self._center_over_self(win, 460, 560)
        else:
            self._center_over_self(win, 460, 560)

        def _closed():
            try:
                m = re.search(r"([+-]\d+)([+-]\d+)$", win.geometry())
                if m:
                    self._settings["settings_win_pos"] = m.group(1) + m.group(2)
            except Exception:
                pass
            self._settings_win = None
            try:
                win.destroy()
            except Exception:
                pass
        win.protocol("WM_DELETE_WINDOW", _closed)

    def _center_over_self(self, win, w: int, h: int) -> None:
        self.update_idletasks()
        try:
            px, py = self.winfo_rootx(), self.winfo_rooty()
            pw, ph = self.winfo_width(), self.winfo_height()
            x = px + max(0, (pw - w) // 2)
            y = py + max(0, (ph - h) // 2)
            win.geometry(f"+{x}+{y}")
        except Exception:
            pass

    def _gd_login(self) -> None:
        if self._settings_win is not None:
            self._settings_win.set_busy("로그인 창을 확인하세요…")

        def work():
            try:
                from core import gdrive
                gdrive.login()
                res = (True, "")
            except Exception as e:
                res = (False, str(e))
            self.after(0, lambda: self._gd_login_done(*res))
        threading.Thread(target=work, daemon=True).start()

    def _gd_login_done(self, ok: bool, err: str) -> None:
        if self._settings_win is not None:
            self._settings_win.set_busy("")
            self._settings_win.set_linked(ok)
        if ok:
            messagebox.showinfo("연동 완료",
                                "구글 드라이브 연동이 완료되었습니다.\n이제 작업이 자동으로 백업됩니다.")
            self._gd_backup_async()  # push current work right away
        else:
            messagebox.showerror("로그인 실패", (err or "")[:400])

    def _gd_logout(self) -> None:
        from core import gdrive
        gdrive.logout()
        if self._settings_win is not None:
            self._settings_win.set_linked(False)

    # --- backup history (settings window) ---
    def _gd_refresh_versions(self) -> None:
        if self._settings_win is not None:
            self._settings_win.set_backup_busy("불러오는 중…")

        def work():
            try:
                from core import gsync
                vers = gsync.list_versions()
            except Exception:
                vers = []
            self.after(0, lambda: self._gd_versions_loaded(vers))
        threading.Thread(target=work, daemon=True).start()

    def _gd_versions_loaded(self, vers) -> None:
        if self._settings_win is not None:
            self._settings_win.set_backup_busy("")
            self._settings_win.set_versions(vers)

    def _gd_backup_now(self) -> None:
        if self._settings_win is not None:
            self._settings_win.set_backup_busy("백업 중…")
        self._flush_pending_save()

        def work():
            try:
                from core import gsync
                result = gsync.backup()
            except Exception:
                result = False
            self.after(0, lambda: self._gd_backup_now_done(result))
        threading.Thread(target=work, daemon=True).start()

    def _gd_backup_now_done(self, result) -> None:
        if self._settings_win is not None:
            self._settings_win.set_backup_busy("")
            self._gd_refresh_versions()
        if result is False:
            messagebox.showwarning("백업", "백업에 실패했어요. 인터넷 연결을 확인해주세요.")
        elif result is None:
            messagebox.showinfo("백업", "변경된 내용이 없어 새로 백업하지 않았어요. (이미 최신 상태)")

    def _gd_restore(self, name: str) -> None:
        if not messagebox.askyesno(
                "복원", "이 시점의 작업 내역으로 되돌릴까요?\n"
                        "(현재 상태는 백업본으로 따로 보관됩니다)"):
            return
        if self._settings_win is not None:
            self._settings_win.set_backup_busy("복원 중…")

        def work():
            try:
                from core import gsync
                ok = gsync.restore(name)
            except Exception:
                ok = False
            self.after(0, lambda: self._gd_restore_done(ok, name))
        threading.Thread(target=work, daemon=True).start()

    def _gd_restore_done(self, ok: bool, name: str) -> None:
        if self._settings_win is not None:
            self._settings_win.set_backup_busy("")
            self._gd_refresh_versions()
        if not ok:
            messagebox.showerror("복원", "복원에 실패했어요.")
            return
        if messagebox.askyesno(
                "복원 완료", "복원했습니다.\n"
                            "이 내용을 모든 기기의 기본 작업 환경으로 설정할까요?"):
            def work():
                try:
                    from core import gsync
                    gsync.make_current(name)
                except Exception:
                    pass
            threading.Thread(target=work, daemon=True).start()
        messagebox.showinfo("복원", "복원된 내용은 영상을 다시 열면 반영됩니다.")

    # --- automatic sync ---
    def _gd_start_sync(self) -> None:
        """On startup: pull newer work from Drive (before a video is opened)."""
        from core import gdrive
        if not gdrive.is_linked():
            return

        def work():
            try:
                from core import gsync
                changed = gsync.sync_on_start()
            except Exception:
                changed = False
            self.after(0, lambda: self._gd_synced(changed))
        threading.Thread(target=work, daemon=True).start()

    def _gd_synced(self, changed: bool) -> None:
        # If a video is already open when newer work arrives, ask the user to
        # reopen it (we don't yank state out from under an in-progress edit).
        if changed and self._current_video_path is not None:
            messagebox.showinfo(
                "동기화", "다른 기기의 작업 내역을 받았어요.\n"
                          "해당 영상을 다시 열면 최신 내용이 반영됩니다.")

    def _gd_backup_async(self) -> None:
        from core import gdrive
        if not gdrive.is_linked():
            return

        def work():
            try:
                from core import gsync
                if gsync.local_changed():
                    gsync.backup()
            except Exception:
                pass
        threading.Thread(target=work, daemon=True).start()

    def _gd_periodic(self) -> None:
        self._gd_backup_async()
        self.after(AUTO_BACKUP_MS, self._gd_periodic)

    def _gd_backup_on_close(self) -> None:
        # Synchronous (it's the last thing before exit) so it actually finishes.
        try:
            from core import gdrive, gsync
            if gdrive.is_linked() and gsync.local_changed():
                gsync.backup()
        except Exception:
            pass

    def _on_extract_cancel(self) -> None:
        """Stop an in-progress edit-tab extract (encoding and/or cutting)."""
        if self.exporter.is_busy():
            self.exporter.cancel()
        if self.cutter.is_busy():
            self.cutter.cancel()
        self.edit_panel.show_cut_idle("취소 중…")

    def _cut_show_progress(self, done: int, total: int) -> None:
        if self._cut_source == "edit":
            self.edit_panel.show_cut_progress(done, total)
        else:
            self.segment_panel.show_progress(done, total)

    def _cut_show_idle(self, message: str = "") -> None:
        if self._cut_source == "edit":
            self.edit_panel.show_cut_idle(message)
        else:
            self.segment_panel.show_idle(message)

    def _run_cut(self, segments: List[Segment], source: str = "extract",
                 reencode: bool = False) -> None:
        if not segments or self._current_video_path is None:
            return
        if self.cutter.is_busy():
            messagebox.showinfo("알림", "이미 자르는 작업이 진행 중입니다.")
            return
        self._cut_source = source
        jobs = [
            CutJob(
                video_path=self._current_video_path,
                segment_id=s.id, title=s.title,
                start_ms=s.start_ms, end_ms=s.end_ms,
                reencode=reencode,
            )
            for s in segments
        ]
        self._cut_set_enabled(False)
        self._cut_show_progress(0, len(jobs))

        def on_progress(done: int, total: int) -> None:
            self.after(0, lambda: self._cut_show_progress(done, total))

        def on_result(r: CutResult) -> None:
            self.after(0, lambda: self._on_cut_result(r))

        def on_done(results: List[CutResult]) -> None:
            self.after(0, lambda: self._on_cut_done(results))

        out_dir = self._effective_output_dir()
        try:
            os.makedirs(out_dir, exist_ok=True)
        except OSError as e:
            self._cut_set_enabled(True)
            self._cut_show_idle("")
            messagebox.showerror("오류", f"저장 폴더를 만들 수 없습니다:\n{e}")
            return
        self.cutter.submit(jobs, out_dir, on_progress, on_result, on_done)

    def _on_cut_result(self, r: CutResult) -> None:
        if not r.success or self.store is None:
            print(f"[cut] FAILED: {r.job.title}: {r.error}")
            return
        self.store.record_cut(r.job.start_ms, r.job.end_ms, r.output_path)

    def _on_cut_done(self, results: List[CutResult]) -> None:
        ok = sum(1 for r in results if r.success)
        fail = len(results) - ok
        cancelled = any(not r.success and r.error == "취소됨" for r in results)
        self._cut_show_idle(
            f"취소됨 (성공 {ok}개)" if cancelled else f"완료: 성공 {ok} / 실패 {fail}")
        self._cut_set_enabled(True)
        if self.store is not None:
            self._refresh_segments_ui()
        if not cancelled and fail > 0:
            errs = [f"- {r.job.title}: {r.error}" for r in results if not r.success]
            messagebox.showerror("일부 자르기 실패", "\n".join(errs[:5]))

    def _schedule_save(self) -> None:
        if self._save_after_id is not None:
            try:
                self.after_cancel(self._save_after_id)
            except Exception:
                pass
        self._save_after_id = self.after(SAVE_DEBOUNCE_MS, self._flush_save)

    def _flush_save(self) -> None:
        self._save_after_id = None
        self._record_undo_point()
        if self.store is not None:
            self.store.undo_data = {"stack": self._undo_stack, "idx": self._undo_idx}
            self.store.save_now()

    # --- undo / redo ---

    def _capture_snapshot(self) -> Optional[dict]:
        """A full picture of the editable state: timeline + subtitles + extract
        list + current subtitle selection."""
        if self.store is None:
            return None
        return {
            "timeline": self.timeline.to_dict() if self.timeline else None,
            "subtitles": self.subtitle_track.to_dict() if self.subtitle_track else None,
            "segments": self.store.segments_snapshot(),
            "selected_sub": self._selected_sub_id,
        }

    @staticmethod
    def _snapshot_key(snap: dict) -> str:
        """Data-only identity (ignores selection) for de-duping undo points."""
        return json.dumps([snap["timeline"], snap["subtitles"], snap["segments"]],
                          sort_keys=True, ensure_ascii=False)

    def _reset_undo_history(self) -> None:
        """Restore a persisted undo history for this video if present; otherwise
        start a fresh stack with the current state as the baseline."""
        if self.store is not None and isinstance(self.store.undo_data, dict):
            stack = self.store.undo_data.get("stack")
            idx = self.store.undo_data.get("idx", -1)
            if isinstance(stack, list) and stack and isinstance(idx, int) \
                    and 0 <= idx < len(stack):
                self._undo_stack = stack
                self._undo_idx = idx
                self._update_undo_buttons()
                return
        self._undo_stack = []
        self._undo_idx = -1
        snap = self._capture_snapshot()
        if snap is not None:
            self._undo_stack.append(snap)
            self._undo_idx = 0
        self._update_undo_buttons()

    def _record_undo_point(self) -> None:
        if self._suppress_snapshot or self.store is None:
            return
        snap = self._capture_snapshot()
        if snap is None:
            return
        if (self._undo_idx >= 0
                and self._snapshot_key(self._undo_stack[self._undo_idx])
                == self._snapshot_key(snap)):
            return  # data unchanged since the last recorded point
        del self._undo_stack[self._undo_idx + 1:]  # drop any redo branch
        self._undo_stack.append(snap)
        if len(self._undo_stack) > UNDO_LIMIT:
            self._undo_stack.pop(0)
        self._undo_idx = len(self._undo_stack) - 1
        self._update_undo_buttons()

    def _flush_pending_save(self) -> None:
        """Force the debounced save (and thus its undo snapshot) to happen now,
        so the most recent edit is captured before an undo/redo moves the index."""
        if self._save_after_id is not None:
            try:
                self.after_cancel(self._save_after_id)
            except Exception:
                pass
            self._flush_save()

    def _do_undo(self) -> None:
        self._flush_pending_save()
        if self._undo_idx <= 0:
            return
        self._undo_idx -= 1
        self._restore_snapshot(self._undo_stack[self._undo_idx])
        self._update_undo_buttons()

    def _do_redo(self) -> None:
        self._flush_pending_save()
        if self._undo_idx >= len(self._undo_stack) - 1:
            return
        self._undo_idx += 1
        self._restore_snapshot(self._undo_stack[self._undo_idx])
        self._update_undo_buttons()

    def _restore_snapshot(self, snap: dict) -> None:
        if self.store is None:
            return
        # Deep-copy so the rebuilt model never shares dict objects (e.g. a cue's
        # box_style) with the stored snapshot — otherwise an in-place edit after
        # an undo would silently mutate the history.
        snap = copy.deepcopy(snap)
        self._suppress_snapshot = True
        try:
            m = self.store.video_meta
            self.timeline = Timeline.from_dict(snap["timeline"], m.duration_ms, m.fps)
            self.store.timeline_data = self.timeline.to_dict()

            self.subtitle_track = SubtitleTrack.from_dict(snap["subtitles"])
            self.store.subtitle_data = self.subtitle_track.to_dict()

            self.store.restore_segments(snap["segments"])

            sel = snap.get("selected_sub")
            self._selected_sub_id = sel if (
                sel is not None and self.subtitle_track.get(sel) is not None) else None

            self.store.undo_data = {"stack": self._undo_stack, "idx": self._undo_idx}
            self.store.save_now()
            if self._save_after_id is not None:  # restore_segments re-armed it
                try:
                    self.after_cancel(self._save_after_id)
                except Exception:
                    pass
                self._save_after_id = None
        finally:
            self._suppress_snapshot = False

        # Refresh every view from the restored model.
        self.video_panel.set_edit_timeline(self.timeline)
        self._refresh_edit_summary()
        self._refresh_segments_ui()
        if self._selected_sub_id is not None:
            self._load_selected_into_editor()
        else:
            self.edit_panel.subtitle_panel.set_selected(None)
        self._refresh_subtitles_ui()

    def _update_undo_buttons(self) -> None:
        can_undo = self._undo_idx > 0
        can_redo = 0 <= self._undo_idx < len(self._undo_stack) - 1
        self.undo_btn.configure(state="normal" if can_undo else "disabled")
        self.redo_btn.configure(state="normal" if can_redo else "disabled")

    def _on_key_undo(self, _ev):
        self._do_undo()
        return "break"

    def _on_key_redo(self, _ev):
        self._do_redo()
        return "break"
