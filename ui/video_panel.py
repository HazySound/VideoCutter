import time
from typing import Callable, Optional

import tkinter as tk
from tkinter import filedialog, messagebox
import customtkinter as ctk

from config import (
    FONT_FAMILY,
    FONT_SIZE_NORMAL,
    FONT_SIZE_LARGE,
    SEEK_STEP_OPTIONS_S,
    DEFAULT_SEEK_STEP_S,
)
from core.video_player import VideoPlayer, VideoMeta
from core.edit_project import Timeline
from ui.timeline import Timeline as RangeTimeline
from ui.clip_timeline import ClipTimeline
from ui.subtitle_overlay import SubtitleOverlay
from ui.utils import format_ms, parse_time_string


TICK_INTERVAL_MS = 16
PRIME_WARMUP_MS = 120  # just enough for VLC to render the first frame before pausing

MODE_IDLE = "idle"
MODE_PENDING = "pending"
MODE_EDITING = "editing"

# Top-level panel modes.
VIEW_EXTRACT = "extract"
VIEW_EDIT = "edit"
VIEW_ENCODE = "encode"   # imported subtitles burned over the whole (uncut) video

# Views that show the draggable subtitle overlay. Edit uses the cut timeline
# position; encode uses the whole-video position — both via _edit_playhead_ms.
_SUBTITLE_VIEWS = (VIEW_EDIT, VIEW_ENCODE)


class VideoPanel(ctk.CTkFrame):
    def __init__(self, master, **kwargs):
        super().__init__(master, **kwargs)
        self.player = VideoPlayer()
        self._attached = False
        self._loaded_path: Optional[str] = None  # what's currently in the player
        self._prime_after_id: Optional[str] = None

        self._mode = MODE_IDLE
        self._pending_start_ms: Optional[int] = None
        self._pending_end_ms: Optional[int] = None
        self._active_segment_id: Optional[str] = None

        self._anchor_vlc_ms = 0
        self._anchor_real_t = time.monotonic()

        # Editor (cut & join) state.
        self._view = VIEW_EXTRACT
        self._timeline: Optional[Timeline] = None
        self._edit_clip_index = 0
        self._edit_playhead_ms = 0
        # Throttle VLC seeks during scrubbing: VLC seeks asynchronously, so a
        # flood of set_time calls coalesces and lags. We send only the latest
        # target at a steady rate, plus a final one on release.
        self._pending_seek_src: Optional[int] = None
        self._seek_cooldown_id: Optional[str] = None

        # Extract callbacks.
        self.on_video_loaded: Optional[Callable[[str, VideoMeta], None]] = None
        self.on_add_segment: Optional[Callable[[int, int, int, int], None]] = None
        self.on_apply_segment_edit: Optional[Callable[[str, int, int, int, int], None]] = None
        self.on_active_cleared: Optional[Callable[[], None]] = None
        # Editor callbacks.
        self.on_split: Optional[Callable[[], None]] = None
        self.on_delete_clip: Optional[Callable[[str], None]] = None
        self.on_reorder_clip: Optional[Callable[[str, int], None]] = None
        self.on_snap_toggle: Optional[Callable[[bool], None]] = None
        self.on_clip_to_extract: Optional[Callable[[str], None]] = None
        self.on_reset_timeline: Optional[Callable[[], None]] = None
        self.on_restore_timeline: Optional[Callable[[], None]] = None
        self.on_subtitle_move: Optional[Callable[[str, float, float], None]] = None
        self.on_subtitle_select: Optional[Callable[[str], None]] = None
        self.on_subtitle_resize: Optional[Callable[[str, int], None]] = None        # live
        self.on_subtitle_resize_commit: Optional[Callable[[str, int], None]] = None
        self.on_subtitle_deselect: Optional[Callable[[], None]] = None
        self._sub_overlay = SubtitleOverlay(self)
        self._sub_dragging = False
        self._sub_resizing = False
        self._cur_cursor = ""             # video_frame cursor (avoid redundant sets)
        self._sub_cues = []
        self._sub_selected_id = None
        self._overlay_shown_id = None
        self._overlay_deselected = False  # video clicked off the box (border only)
        self._resize_after = None         # debounce for window/frame resize
        self._last_frame_geo = None       # last (w, h, rootx, rooty) acted on
        self._last_overlay_geo = None     # last frame (w, h) the overlay rendered at
        self._video_wh = (0, 0)           # authoritative resolution (from app)

        top = ctk.CTkFrame(self, fg_color="transparent")
        top.pack(fill="x", padx=12, pady=(12, 6))

        self.load_btn = ctk.CTkButton(
            top, text="영상 로드",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=120, height=36,
            command=self._on_load_click,
        )
        self.load_btn.pack(side="left")

        self.path_label = ctk.CTkLabel(
            top, text="(영상이 로드되지 않음)",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            anchor="w",
        )
        self.path_label.pack(side="left", padx=12, fill="x", expand=True)

        self.video_frame = tk.Frame(self, bg="black", highlightthickness=0)
        self.video_frame.pack(fill="both", expand=True, padx=12, pady=6)
        self.video_frame.bind("<Map>", self._on_video_frame_mapped, add="+")

        # --- timeline host: holds either the single-range bar (extract) or the
        # clip track (editor); only one is packed at a time. ---
        self.timeline_host = ctk.CTkFrame(self, fg_color="transparent")
        self.timeline_host.pack(fill="x", padx=12, pady=(0, 4))

        self.timeline = RangeTimeline(
            self.timeline_host,
            on_seek=self._on_timeline_seek,
            on_marker_drag=self._on_marker_drag,
            on_marker_release=self._on_marker_release,
        )
        self.clip_timeline = ClipTimeline(
            self.timeline_host,
            on_seek=self._on_clip_seek,
            on_select=self._on_clip_select,
            on_reorder=self._on_clip_reorder,
        )
        self.clip_timeline.on_send_to_extract = self._on_clip_send_to_extract
        self.clip_timeline.on_delete = self._on_clip_ctx_delete

        # --- shared transport row: play / time / seek-step ---
        transport = ctk.CTkFrame(self, fg_color="transparent")
        transport.pack(fill="x", padx=12, pady=(6, 0))
        transport.grid_columnconfigure(1, weight=1)

        self.play_btn = ctk.CTkButton(
            transport, text="▶  재생",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=120, height=36,
            command=self._on_play_click,
        )
        self.play_btn.grid(row=0, column=0, sticky="w")

        self.time_label = ctk.CTkLabel(
            transport, text="00:00.000 / 00:00.000",
            font=ctk.CTkFont(family="Consolas", size=FONT_SIZE_LARGE),
            anchor="w",
        )
        self.time_label.grid(row=0, column=1, sticky="ew", padx=16)

        self.step_var = ctk.StringVar(value=f"{DEFAULT_SEEK_STEP_S}초")
        step_hint = ctk.CTkLabel(
            transport, text="이동 단위",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
        )
        step_hint.grid(row=0, column=2, padx=(0, 8))

        self.step_menu = ctk.CTkOptionMenu(
            transport,
            variable=self.step_var,
            values=[f"{s}초" for s in SEEK_STEP_OPTIONS_S],
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            dropdown_font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            width=84, height=36,
        )
        self.step_menu.grid(row=0, column=3, sticky="e")

        # --- controls host: extract controls vs editor controls ---
        self.controls_host = ctk.CTkFrame(self, fg_color="transparent")
        self.controls_host.pack(fill="x", padx=12, pady=(16, 12))

        self._build_extract_controls()
        self._build_edit_controls()

        self.keys_hint = ctk.CTkLabel(
            self,
            text="",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            text_color="#888",
            anchor="w",
            justify="left",
            wraplength=440,
        )
        self.keys_hint.pack(fill="x", padx=12, pady=(0, 10))

        self.set_view(VIEW_EXTRACT)
        self.video_frame.bind("<Configure>", lambda _e: self._on_resize_event(), add="+")
        try:
            top = self.winfo_toplevel()
            top.bind("<Configure>", lambda _e: self._on_resize_event(), add="+")
            # Re-lift the overlay above the video whenever the app regains focus
            # (it is transient, not topmost, so it sits behind other apps).
            top.bind("<FocusIn>", lambda _e: self._sub_overlay.lift_overlay(), add="+")
        except Exception:
            pass
        self._tick()

    # ------------------------------------------------------------------ build
    def _build_extract_controls(self) -> None:
        self.extract_controls = ctk.CTkFrame(self.controls_host, fg_color="transparent")

        row2 = ctk.CTkFrame(self.extract_controls, fg_color="transparent")
        row2.pack(fill="x")
        row2.grid_columnconfigure(1, weight=1)
        row2.grid_columnconfigure(3, weight=1)

        self.set_start_btn = ctk.CTkButton(
            row2, text="구간 시작",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=110, height=36, fg_color="#2d8a3e", hover_color="#256e32",
            command=self._on_set_start,
        )
        self.set_start_btn.grid(row=0, column=0, sticky="w")

        self.start_entry = ctk.CTkEntry(
            row2, font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            width=110, height=36, placeholder_text="—", justify="center",
        )
        self.start_entry.grid(row=0, column=1, sticky="ew", padx=(8, 16))
        self.start_entry.bind("<Return>", self._on_start_entry_commit)
        self.start_entry.bind("<FocusOut>", self._on_start_entry_commit)

        self.set_end_btn = ctk.CTkButton(
            row2, text="구간 끝",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=110, height=36, fg_color="#c2362f", hover_color="#9c2a25",
            command=self._on_set_end,
        )
        self.set_end_btn.grid(row=0, column=2, sticky="w")

        self.end_entry = ctk.CTkEntry(
            row2, font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            width=110, height=36, placeholder_text="—", justify="center",
        )
        self.end_entry.grid(row=0, column=3, sticky="ew", padx=(8, 0))
        self.end_entry.bind("<Return>", self._on_end_entry_commit)
        self.end_entry.bind("<FocusOut>", self._on_end_entry_commit)

        row3 = ctk.CTkFrame(self.extract_controls, fg_color="transparent")
        row3.pack(fill="x", pady=(10, 0))
        row3.grid_columnconfigure(0, weight=1)

        self.confirm_btn = ctk.CTkButton(
            row3, text="목록에 추가",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=130, height=36, command=self._on_confirm_click, state="disabled",
        )
        self.confirm_btn.grid(row=0, column=1, sticky="e", padx=(0, 8))

        self.cancel_btn = ctk.CTkButton(
            row3, text="취소",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=100, height=36, fg_color="#666", hover_color="#555",
            command=self._on_cancel_click, state="disabled",
        )
        self.cancel_btn.grid(row=0, column=2, sticky="e")

    def _build_edit_controls(self) -> None:
        self.edit_controls = ctk.CTkFrame(self.controls_host, fg_color="transparent")
        row = ctk.CTkFrame(self.edit_controls, fg_color="transparent")
        row.pack(fill="x")

        self.split_btn = ctk.CTkButton(
            row, text="✂  현재 위치 자르기",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=160, height=36, command=self._on_split_click,
        )
        self.split_btn.pack(side="left")

        self.delete_clip_btn = ctk.CTkButton(
            row, text="🗑  선택 클립 삭제",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=150, height=36, fg_color="#c2362f", hover_color="#9c2a25",
            command=self._on_delete_clip_click,
        )
        self.delete_clip_btn.pack(side="left", padx=(8, 0))

        self.snap_var = ctk.BooleanVar(value=True)
        self.snap_switch = ctk.CTkSwitch(
            row, text="스냅", variable=self.snap_var,
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_snap_switch,
        )
        self.snap_switch.pack(side="left", padx=(16, 0))

        # Timeline work-history controls live here (left), so the right panel
        # stays a pure content panel.
        self.restore_btn = ctk.CTkButton(
            row, text="복원", width=64, height=36, fg_color="#666", hover_color="#555",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_restore_timeline_click,
        )
        self.restore_btn.pack(side="right")
        self.reset_btn = ctk.CTkButton(
            row, text="작업 초기화", width=104, height=36, fg_color="#666", hover_color="#555",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_reset_timeline_click,
        )
        self.reset_btn.pack(side="right", padx=(0, 8))

    # ------------------------------------------------------------------ view
    def set_view(self, view: str) -> None:
        prev = self._view
        self._view = view
        if view != prev:
            # Tab changed: drop the previous tab's subtitle data + overlay window
            # immediately so it can't linger over the next tab. The incoming tab's
            # cues are re-pushed by the app's refresh right after this.
            self._sub_cues = []
            self._sub_overlay.hide()
            self._overlay_shown_id = None
        self.timeline.pack_forget()
        self.clip_timeline.pack_forget()
        self.extract_controls.pack_forget()
        self.edit_controls.pack_forget()
        if view == VIEW_EDIT:
            self.clip_timeline.pack(fill="x")
            self.edit_controls.pack(fill="x")
            self.keys_hint.configure(
                text="Space 재생/일시정지   눈금 드래그=재생위치 이동   휠=확대/축소   "
                     "클립 클릭=선택   클립 드래그=순서 변경   Del=선택 클립 삭제"
            )
            if self._timeline is not None:
                self._edit_seek(self._edit_playhead_ms)
        elif view == VIEW_ENCODE:
            # Whole-video preview + subtitle overlay; no cut/trim controls.
            self.timeline.pack(fill="x")
            self.timeline.set_markers(None, None)
            self.keys_hint.configure(
                text="Space 재생/일시정지   눈금 클릭/드래그=재생위치 이동   "
                     "자막 박스 드래그=위치, 모서리 드래그=크기"
            )
            self._edit_playhead_ms = self.player.get_time_ms() or 0
            self._update_overlay(force=True)
        else:
            self.timeline.pack(fill="x")
            self.extract_controls.pack(fill="x")
            # Restore extract markers the encode view cleared off the shared bar.
            self.timeline.set_markers(self._pending_start_ms, self._pending_end_ms)
            self.keys_hint.configure(
                text="Space 재생/일시정지   ← / → ±이동단위   , / . ±1프레임   [ / ] 구간 시작/끝"
            )
            self._sub_overlay.hide()

    # ------------------------------------------------------------- editor api
    def set_edit_timeline(self, timeline: Optional[Timeline]) -> None:
        self._timeline = timeline
        self.clip_timeline.set_timeline(timeline)
        if timeline is not None:
            self._edit_clip_index = min(self._edit_clip_index, max(0, len(timeline.clips) - 1))
            self._edit_playhead_ms = min(self._edit_playhead_ms, timeline.total_duration_ms())
            if self._view == VIEW_EDIT:
                self._edit_seek(self._edit_playhead_ms)

    def get_edit_playhead_ms(self) -> int:
        return self._edit_playhead_ms

    def selected_clip_id(self) -> Optional[str]:
        return self.clip_timeline.selected_id()

    def _edit_seek(self, timeline_ms: int) -> None:
        if self._timeline is None or self._timeline.is_empty():
            return
        loc = self._timeline.locate(timeline_ms)
        if loc is None:
            return
        idx, src_ms = loc
        self._edit_clip_index = idx
        self._edit_playhead_ms = max(0, min(timeline_ms, self._timeline.total_duration_ms()))
        self._request_seek(src_ms)
        self.clip_timeline.set_playhead(self._edit_playhead_ms)
        self._update_overlay()

    def _request_seek(self, src_ms: int) -> None:
        """Rate-limited seek: apply immediately, then at most once per interval
        with the most recent target (trailing). Keeps preview responsive
        without flooding VLC."""
        self._pending_seek_src = int(src_ms)
        if self._seek_cooldown_id is None:
            self._flush_seek()

    def _flush_seek(self) -> None:
        if self._pending_seek_src is None:
            self._seek_cooldown_id = None
            return
        ms = self._pending_seek_src
        self._pending_seek_src = None
        self.player.set_time_ms(ms)
        self._seek_cooldown_id = self.after(33, self._flush_seek)

    def _on_clip_seek(self, timeline_ms: int) -> None:
        if self.player.meta() is None:
            return
        self._edit_seek(timeline_ms)

    def _on_clip_select(self, clip_id: Optional[str]) -> None:
        pass  # selection is tracked inside ClipTimeline; delete reads it

    def _on_clip_reorder(self, clip_id: str, new_index: int) -> None:
        if self.on_reorder_clip is not None:
            self.on_reorder_clip(clip_id, new_index)

    def _on_split_click(self) -> None:
        if self.on_split is not None:
            self.on_split()
        self._defocus()

    def _on_delete_clip_click(self) -> None:
        cid = self.clip_timeline.selected_id()
        if cid is None:
            messagebox.showinfo("알림", "삭제할 클립을 먼저 선택하세요.")
            return
        if self.on_delete_clip is not None:
            self.on_delete_clip(cid)
        self._defocus()

    def _on_clip_send_to_extract(self, clip_id: str) -> None:
        if self.on_clip_to_extract is not None:
            self.on_clip_to_extract(clip_id)

    def _on_clip_ctx_delete(self, clip_id: str) -> None:
        if self.on_delete_clip is not None:
            self.on_delete_clip(clip_id)

    def _on_reset_timeline_click(self) -> None:
        if self.on_reset_timeline is not None:
            self.on_reset_timeline()
        self._defocus()

    def _on_restore_timeline_click(self) -> None:
        if self.on_restore_timeline is not None:
            self.on_restore_timeline()
        self._defocus()

    def seek_edit(self, timeline_ms: int) -> None:
        """Public seek used by a subtitle list. Encode tab = whole-video position;
        edit tab = into the cut timeline."""
        if self._view == VIEW_ENCODE:
            ms = max(0, int(timeline_ms))
            dur = self.player.get_duration_ms()
            if dur > 0:
                ms = min(ms, dur)
            self.player.set_time_ms(ms)
            self._edit_playhead_ms = ms
            self.timeline.set_current(ms)
            self._anchor_vlc_ms = ms
            self._anchor_real_t = time.monotonic()
            self._update_overlay()
            return
        self._edit_seek(timeline_ms)

    def _on_snap_switch(self) -> None:
        on = bool(self.snap_var.get())
        self.clip_timeline.set_snap(on)
        if self.on_snap_toggle is not None:
            self.on_snap_toggle(on)
        self._defocus()

    def set_snap(self, on: bool) -> None:
        self.snap_var.set(on)
        self.clip_timeline.set_snap(on)
        self._sub_overlay.set_snap(on)

    # --- subtitle overlay ---
    def set_video_size(self, w, h) -> None:
        """Authoritative resolution from the app (same source as burn-in). Used
        when the player's own meta is unavailable (it often is for the editor
        player), so the subtitle overlay can scale correctly."""
        if w and h and w > 0 and h > 0:
            self._video_wh = (int(w), int(h))

    def video_size(self):
        m = self.player.meta()
        if m is not None and m.width > 0 and m.height > 0:
            return m.width, m.height
        return self._video_wh

    def set_subtitles(self, cues, selected_id) -> None:
        # each cue carries rich-text "runs" + its own "base" (box) style.
        self._sub_cues = cues or []
        self._sub_selected_id = selected_id
        self._overlay_deselected = False  # a fresh push re-asserts the border
        self._update_overlay(force=True)
        # Edit tab: mark where subtitles are on the clip bar (cue times are in
        # the edited timeline here), and let the playhead snap to their edges.
        if self._view == VIEW_EDIT:
            self.clip_timeline.set_subtitles(
                [(c["start"], c["end"]) for c in self._sub_cues])

    def _update_overlay(self, force=False) -> None:
        """Show the cue active at the current playhead (live). The selected cue
        gets a draggable border; others are display-only; none -> hidden."""
        if self._view not in _SUBTITLE_VIEWS or self.player.meta() is None or not self._sub_cues:
            # Hide only if currently shown — re-hiding on every forced refresh
            # churned the overlay window and crashed (0xC0000005).
            if self._overlay_shown_id is not None:
                self._sub_overlay.set_cue(None, None)
                self._overlay_shown_id = None
            return
        # Follow video-frame resizes even when the active cue is unchanged: the
        # overlay's scale is derived from the frame size, so a size change must
        # force a re-place/re-render (catches Configure events the debounce
        # might miss — e.g. shrinking the window).
        try:
            geo = (self.video_frame.winfo_width(), self.video_frame.winfo_height())
        except Exception:
            geo = self._last_overlay_geo
        size_changed = geo != self._last_overlay_geo
        self._last_overlay_geo = geo
        t = self._edit_playhead_ms
        sel = next((c for c in self._sub_cues if c["id"] == self._sub_selected_id), None)
        if sel is not None and sel["start"] <= t < sel["end"]:
            active = sel
        else:
            active = next((c for c in self._sub_cues if c["start"] <= t < c["end"]), None)
        if active is None:
            if self._overlay_shown_id is not None:
                self._sub_overlay.set_cue(None, None)
                self._overlay_shown_id = None
            return
        selected = (active["id"] == self._sub_selected_id) and not self._overlay_deselected
        if active["id"] != self._overlay_shown_id or force or size_changed:
            self._sub_overlay.set_cue(
                {"id": active["id"], "text": active["text"], "runs": active.get("runs"),
                 "x": active["x"], "y": active["y"]}, active.get("base", {}))
            self._sub_overlay.set_selected(selected)
            self._overlay_shown_id = active["id"]

    def set_box_opacity_live(self, op) -> None:
        """Instant box-alpha retune during a slider drag (no re-render)."""
        for c in self._sub_cues:
            if c["id"] == self._sub_selected_id and isinstance(c.get("base"), dict):
                c["base"]["box_opacity"] = op
        self._sub_overlay.set_box_opacity_live(op)

    def _on_resize_event(self) -> None:
        """Coalesce the Configure flood from a window/frame resize or move.

        We DON'T touch the overlay mid-resize — we just debounce and reposition
        it once, after motion settles. (Hiding it mid-resize risked leaving it
        stuck hidden if Configure events kept arriving and starved the settle.)
        The heavy re-render runs once, not per intermediate frame."""
        if self._view not in _SUBTITLE_VIEWS:
            return
        f = self.video_frame
        try:
            geo = (f.winfo_width(), f.winfo_height(), f.winfo_rootx(), f.winfo_rooty())
        except Exception:
            return
        if geo == self._last_frame_geo:
            return  # a redundant Configure with no real geometry change
        self._last_frame_geo = geo
        if self._resize_after is not None:
            try:
                self.after_cancel(self._resize_after)
            except Exception:
                pass
        self._resize_after = self.after(120, self._resize_settle)

    def _resize_settle(self) -> None:
        self._resize_after = None
        try:
            self.update_idletasks()  # ensure final, settled geometry
        except Exception:
            pass
        self._update_overlay(force=True)  # re-place + re-render at the final size

    def destroy_overlay(self) -> None:
        self._sub_overlay.destroy()

    # ----------------------------------------------------------------- shared
    def _defocus(self) -> None:
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    def set_timeline_enabled(self, enabled: bool) -> None:
        self.timeline.set_interactive(enabled)

    def _on_video_frame_mapped(self, _event) -> None:
        if self._attached:
            return
        hwnd = self.video_frame.winfo_id()
        if hwnd:
            self.player.attach_to_hwnd(hwnd)
            self.player.disable_native_input()  # so video clicks reach us
            self.video_frame.bind("<Button-1>", self._on_video_press, add="+")
            self.video_frame.bind("<B1-Motion>", self._on_video_drag, add="+")
            self.video_frame.bind("<ButtonRelease-1>", self._on_video_release, add="+")
            self.video_frame.bind("<Motion>", self._on_video_hover, add="+")
            self._attached = True

    def _on_video_hover(self, e) -> None:
        # Cursor affordance: resize arrow over a corner handle, move cursor inside
        # the box. (Skipped mid-drag so the cursor stays put.)
        # Drag/resize interaction is edit-tab only; the encode tab just shows the
        # overlay (styling is done in its panel).
        if self._view != VIEW_EDIT or self._sub_resizing or self._sub_dragging:
            return
        if self._sub_overlay.hit_handle(e.x, e.y):
            cur = "sizing"
        elif self._sub_overlay.hit(e.x, e.y):
            cur = "fleur"
        else:
            cur = ""
        if cur != self._cur_cursor:
            self._cur_cursor = cur
            try:
                self.video_frame.configure(cursor=cur)
            except Exception:
                pass

    def _on_video_press(self, e) -> None:
        # The overlay is fully click-through; subtitle interaction is geometric
        # and handled here. Edit tab only — the encode tab's overlay is view-only.
        if self._view != VIEW_EDIT:
            return
        # A corner handle (only on the selected cue) starts a resize; inside the
        # box starts a move; outside drops the selection.
        if self._sub_overlay.hit_handle(e.x, e.y):
            self._sub_resizing = True
            self._sub_overlay.begin_resize(e.x, e.y)
            return
        if self._sub_overlay.hit(e.x, e.y):
            self._overlay_deselected = False
            cid = self._sub_overlay.current_cue_id()
            self._sub_overlay.set_selected(True)
            self._sub_overlay.begin_drag(e.x, e.y)
            self._sub_dragging = True
            if cid is not None and self.on_subtitle_select is not None:
                self.on_subtitle_select(cid)
        else:
            # clicking the video off the box just drops the border (keeps editing)
            self._overlay_deselected = True
            self._sub_overlay.set_selected(False)

    def _on_video_drag(self, e) -> None:
        if self._sub_resizing:
            new = self._sub_overlay.resize_to(e.x, e.y)
            cid = self._sub_overlay.current_cue_id()
            if new is not None and cid is not None and self.on_subtitle_resize is not None:
                self.on_subtitle_resize(cid, new)
        elif self._sub_dragging:
            self._sub_overlay.drag_to(e.x, e.y)

    def _on_video_release(self, _e) -> None:
        if self._sub_resizing:
            self._sub_resizing = False
            final = self._sub_overlay.end_resize()
            cid = self._sub_overlay.current_cue_id()
            if final is not None and cid is not None and self.on_subtitle_resize_commit is not None:
                self.on_subtitle_resize_commit(cid, final)
            return
        if not self._sub_dragging:
            return
        self._sub_dragging = False
        res = self._sub_overlay.end_drag()
        cid = self._sub_overlay.current_cue_id()
        if res is not None and cid is not None and self.on_subtitle_move is not None:
            self.on_subtitle_move(cid, res[0], res[1])

    def _on_load_click(self) -> None:
        path = filedialog.askopenfilename(
            title="영상 파일 선택",
            filetypes=[
                ("Video files", "*.mp4 *.mkv *.mov *.avi *.flv *.webm *.wmv *.m4v *.ts *.mpg *.mpeg"),
                ("All files", "*.*"),
            ],
        )
        if not path:
            self._defocus()
            return
        self.open_video(path)

    def open_video(self, path: str):
        """Load a specific video as if the user picked it (fires on_video_loaded
        so the app builds that tab's data). Used by the encoded-library list."""
        meta = self.load_path(path)
        if self.on_video_loaded is not None:
            self.on_video_loaded(path, meta)
        self._defocus()

    def pause_for_switch(self) -> None:
        """Called right before leaving a tab: cancel any in-flight warm-up/seek
        callbacks and pause, so the outgoing tab's warm-up playback doesn't keep
        running on the shared player after we've switched away."""
        self._cancel_pending_player_jobs()
        try:
            if self.player.is_playing():
                self.player.pause()
        except Exception:
            pass

    def _cancel_pending_player_jobs(self) -> None:
        """Cancel scheduled prime/seek 'after' callbacks before replacing or
        stopping the video. A stale callback touching a stopped/replaced VLC
        player causes an access-violation crash (0xC0000005)."""
        for attr in ("_prime_after_id", "_seek_cooldown_id"):
            aid = getattr(self, attr, None)
            if aid is not None:
                try:
                    self.after_cancel(aid)
                except Exception:
                    pass
                setattr(self, attr, None)
        self._pending_seek_src = None

    def load_path(self, path: str, start_ms: int = 0):
        """Load a video into the shared player. Used both by the load button and
        by session restore on tab switch (the latter passes start_ms and does NOT
        fire on_video_loaded — the app restores that tab's data itself)."""
        # Same video already in the player (e.g. another tab uses it): just move
        # the playhead instead of reloading (no flash, no re-prime).
        if path == self._loaded_path and self.player.meta() is not None:
            self.path_label.configure(text=path)
            self._edit_clip_index = 0
            self._edit_playhead_ms = int(start_ms)
            self._enter_idle(notify=False)
            self.player.pause()
            self.player.set_time_ms(int(start_ms))
            self.timeline.set_current(int(start_ms))
            self._anchor_vlc_ms = int(start_ms)
            self._anchor_real_t = time.monotonic()
            return self.player.meta()
        self._loaded_path = path
        meta = self.player.load(path)
        self.path_label.configure(text=path)
        self.timeline.set_duration(meta.duration_ms)
        self._edit_clip_index = 0
        self._edit_playhead_ms = int(start_ms)
        self._enter_idle(notify=False)
        self._prime_player(int(start_ms))
        return meta

    def current_position_ms(self) -> int:
        """Where the playhead is now (for saving a session)."""
        if self.player.meta() is None:
            return 0
        if self._view in _SUBTITLE_VIEWS:
            return self._edit_playhead_ms
        return self.player.get_time_ms()

    def clear_video(self) -> None:
        """Empty the preview (a tab with no video loaded yet)."""
        try:
            self.player.stop()
        except Exception:
            pass
        self._loaded_path = None
        self.path_label.configure(text="(영상이 로드되지 않음)")
        self.timeline.set_duration(0)
        self.timeline.set_markers(None, None)
        self._edit_playhead_ms = 0
        self._sub_cues = []
        self._sub_overlay.hide()

    def _prime_player(self, start_ms: int = 0) -> None:
        """VLC can't seek or render a frame until playback has started once.
        Briefly start (muted) and pause at start_ms so clicking a list item or
        moving the slider works immediately, without pressing play first."""
        self._prime_start_ms = int(start_ms)
        if self._prime_after_id is not None:
            try:
                self.after_cancel(self._prime_after_id)
            except Exception:
                pass
            self._prime_after_id = None
        self.player.mute(True)
        self.player.play()
        self._prime_poll(0)

    def _prime_poll(self, tries: int) -> None:
        if self.player.meta() is None:
            self.player.mute(False)
            self._prime_after_id = None
            return
        if self.player.is_playing():
            # Don't pause on the very first playing frame — the decoder/video
            # output isn't fully warmed up yet, which makes rapid scrubbing janky
            # until the user plays once manually. Let it actually play briefly
            # (like a real play→pause) so seeking is smooth right after load.
            self._prime_after_id = self.after(PRIME_WARMUP_MS, self._prime_settle)
            return
        if tries < 60:  # poll up to ~1.2s for playback to actually start
            self._prime_after_id = self.after(20, lambda: self._prime_poll(tries + 1))
        else:
            self.player.mute(False)
            self._prime_after_id = None

    def _prime_settle(self) -> None:
        if self.player.meta() is None:
            self.player.mute(False)
            self._prime_after_id = None
            return
        start = getattr(self, "_prime_start_ms", 0)
        self.player.pause()
        self.player.set_time_ms(start)
        self.player.mute(False)
        self.timeline.set_current(start)
        self._anchor_vlc_ms = start
        self._anchor_real_t = time.monotonic()
        self._prime_after_id = None
        # Snap the playhead back to where it was BEFORE the warm-up nudged it
        # forward — otherwise each tab switch drifts a little.
        self._edit_playhead_ms = start
        # In the editor, render the current clip's frame too, so scrubbing or
        # selecting works before the user presses play.
        if (self._view == VIEW_EDIT and self._timeline is not None
                and not self._timeline.is_empty()):
            self._edit_seek(start)
        elif self._view == VIEW_ENCODE:
            self._update_overlay(force=True)
        # VLC can ignore a pause issued right after play (still buffering), leaving
        # it stuck playing. Re-check a few times and pause again if needed.
        self._prime_after_id = self.after(80, lambda: self._verify_paused(0))

    def _verify_paused(self, tries: int) -> None:
        self._prime_after_id = None
        if self.player.meta() is None:
            return
        if self.player.is_playing():
            self.player.pause()
            self.player.set_time_ms(getattr(self, "_prime_start_ms", 0))
            if tries < 5:
                self._prime_after_id = self.after(80, lambda: self._verify_paused(tries + 1))

    def _on_timeline_seek(self, ms: int) -> None:
        if self.player.meta() is None:
            return
        self.player.set_time_ms(ms)
        self.timeline.set_current(ms)
        self._anchor_vlc_ms = ms
        self._anchor_real_t = time.monotonic()
        if self._view == VIEW_ENCODE:
            self._edit_playhead_ms = ms  # subtitle preview follows the whole-video pos
            self._update_overlay()

    def _on_play_click(self) -> None:
        if self.player.meta() is None:
            self._defocus()
            return
        self.player.toggle_play()
        self._defocus()

    def toggle_play_external(self) -> None:
        if self.player.meta() is None:
            return
        self.player.toggle_play()

    def trigger_set_start(self) -> None:
        if self.player.meta() is None or self._view != VIEW_EXTRACT:
            return
        self._on_set_start()

    def trigger_set_end(self) -> None:
        if self.player.meta() is None or self._view != VIEW_EXTRACT:
            return
        self._on_set_end()

    def get_seek_step_ms(self) -> int:
        s = self.step_var.get().replace("초", "").strip()
        try:
            return max(1, int(s)) * 1000
        except ValueError:
            return DEFAULT_SEEK_STEP_S * 1000

    def seek_relative(self, delta_ms: int) -> None:
        if self.player.meta() is None:
            return
        if self._view == VIEW_EDIT:
            if self._timeline is not None and not self._timeline.is_empty():
                self._edit_seek(self._edit_playhead_ms + delta_ms)
            return
        if self._view == VIEW_ENCODE:
            dur = self.player.get_duration_ms()
            new = max(0, min(self._edit_playhead_ms + delta_ms, dur))
            self.player.set_time_ms(new)
            self.timeline.set_current(new)
            self._edit_playhead_ms = new
            self._anchor_vlc_ms = new
            self._anchor_real_t = time.monotonic()
            self._update_overlay()
            return
        cur = self.player.get_time_ms()
        dur = self.player.get_duration_ms()
        new = max(0, min(cur + delta_ms, dur))
        self.player.set_time_ms(new)
        self.timeline.set_current(new)
        self._anchor_vlc_ms = new
        self._anchor_real_t = time.monotonic()

    def seek_frame_relative(self, delta_frames: int) -> None:
        if self.player.meta() is None:
            return
        fps = self.player.get_fps()
        delta_ms = int(round(delta_frames * 1000.0 / max(1e-6, fps)))
        if delta_ms == 0:
            delta_ms = 1 if delta_frames > 0 else -1
        self.seek_relative(delta_ms)

    def _on_set_start(self) -> None:
        if self.player.meta() is None:
            self._defocus()
            return
        ms = self.player.get_time_ms()
        if self._pending_end_ms is not None and ms >= self._pending_end_ms:
            ms = max(0, self._pending_end_ms - 1)
        self._pending_start_ms = ms
        self._update_time_entries()
        self.timeline.set_markers(self._pending_start_ms, self._pending_end_ms)
        if self._mode == MODE_IDLE:
            self._mode = MODE_PENDING
        self._update_mode_ui()
        self._defocus()

    def _on_set_end(self) -> None:
        if self.player.meta() is None:
            self._defocus()
            return
        ms = self.player.get_time_ms()
        if self._pending_start_ms is not None and ms <= self._pending_start_ms:
            dur = self.player.get_duration_ms()
            ms = min(dur if dur > 0 else ms + 1, self._pending_start_ms + 1)
        self._pending_end_ms = ms
        self._update_time_entries()
        self.timeline.set_markers(self._pending_start_ms, self._pending_end_ms)
        if self._mode == MODE_IDLE:
            self._mode = MODE_PENDING
        self._update_mode_ui()
        self._defocus()

    def _on_start_entry_commit(self, _ev=None) -> None:
        text = self.start_entry.get().strip()
        if not text:
            return
        ms = parse_time_string(text)
        if ms is None:
            self._update_time_entries()
            return
        dur = self.player.get_duration_ms()
        if dur > 0:
            ms = min(ms, dur)
        if self._pending_end_ms is not None and ms >= self._pending_end_ms:
            messagebox.showinfo("알림", "시작 시간이 끝 시간보다 작아야 합니다.")
            self._update_time_entries()
            return
        self._pending_start_ms = ms
        if self._mode == MODE_IDLE:
            self._mode = MODE_PENDING
        self._update_time_entries()
        self.timeline.set_markers(self._pending_start_ms, self._pending_end_ms)
        self._seek_preview(ms)
        self._update_mode_ui()
        self._defocus()

    def _on_end_entry_commit(self, _ev=None) -> None:
        text = self.end_entry.get().strip()
        if not text:
            return
        ms = parse_time_string(text)
        if ms is None:
            self._update_time_entries()
            return
        dur = self.player.get_duration_ms()
        if dur > 0:
            ms = min(ms, dur)
        if self._pending_start_ms is not None and ms <= self._pending_start_ms:
            messagebox.showinfo("알림", "끝 시간이 시작 시간보다 커야 합니다.")
            self._update_time_entries()
            return
        self._pending_end_ms = ms
        if self._mode == MODE_IDLE:
            self._mode = MODE_PENDING
        self._update_time_entries()
        self.timeline.set_markers(self._pending_start_ms, self._pending_end_ms)
        self._seek_preview(ms)
        self._update_mode_ui()
        self._defocus()

    def _seek_preview(self, ms: int) -> None:
        """Move the video to ms for preview. The exact ms stays in _pending_*;
        VLC may snap the visible frame to a keyframe, but cutting uses the
        precise value."""
        self.player.set_time_ms(ms)
        self.timeline.set_current(ms)
        self._anchor_vlc_ms = ms
        self._anchor_real_t = time.monotonic()

    def _update_time_entries(self) -> None:
        self.start_entry.delete(0, "end")
        if self._pending_start_ms is not None:
            self.start_entry.insert(0, format_ms(self._pending_start_ms))
        self.end_entry.delete(0, "end")
        if self._pending_end_ms is not None:
            self.end_entry.insert(0, format_ms(self._pending_end_ms))

    def show_segment(self, segment) -> None:
        if self.player.meta() is None:
            return
        self._mode = MODE_EDITING
        self._active_segment_id = segment.id
        self._pending_start_ms = segment.start_ms
        self._pending_end_ms = segment.end_ms
        self._update_time_entries()
        self.player.set_time_ms(segment.start_ms)
        self.timeline.set_current(segment.start_ms)
        self.timeline.set_markers(segment.start_ms, segment.end_ms)
        self._anchor_vlc_ms = segment.start_ms
        self._anchor_real_t = time.monotonic()
        self._update_mode_ui()

    def clear_to_idle(self) -> None:
        self._enter_idle(notify=False)

    def _on_confirm_click(self) -> None:
        if self._mode == MODE_PENDING:
            self._do_add()
        elif self._mode == MODE_EDITING:
            self._do_apply_edit()
        self._defocus()

    def _on_cancel_click(self) -> None:
        self._enter_idle()
        self._defocus()

    def _do_add(self) -> None:
        s = self._pending_start_ms
        e = self._pending_end_ms
        if s is None or e is None:
            return
        if s == e:
            messagebox.showinfo("알림", "시작과 끝이 같습니다.")
            return
        if s > e:
            s, e = e, s
        sf = self.player.time_to_frame(s)
        ef = self.player.time_to_frame(e)
        if self.on_add_segment is not None:
            self.on_add_segment(s, e, sf, ef)
        self._enter_idle()

    def _do_apply_edit(self) -> None:
        if self._active_segment_id is None:
            return
        s = self._pending_start_ms
        e = self._pending_end_ms
        if s is None or e is None:
            return
        if s == e:
            messagebox.showinfo("알림", "시작과 끝이 같습니다.")
            return
        if s > e:
            s, e = e, s
        sf = self.player.time_to_frame(s)
        ef = self.player.time_to_frame(e)
        if self.on_apply_segment_edit is not None:
            self.on_apply_segment_edit(self._active_segment_id, s, e, sf, ef)
        self._enter_idle()

    def _enter_idle(self, notify: bool = True) -> None:
        if self._mode == MODE_IDLE:
            return
        self._mode = MODE_IDLE
        self._pending_start_ms = None
        self._pending_end_ms = None
        self._active_segment_id = None
        self._update_time_entries()
        self.timeline.set_markers(None, None)
        self._update_mode_ui()
        if notify and self.on_active_cleared is not None:
            self.on_active_cleared()

    def _update_mode_ui(self) -> None:
        if self._mode == MODE_IDLE:
            self.confirm_btn.configure(text="목록에 추가", state="disabled")
            self.cancel_btn.configure(state="disabled")
        elif self._mode == MODE_PENDING:
            both = self._pending_start_ms is not None and self._pending_end_ms is not None
            self.confirm_btn.configure(
                text="목록에 추가",
                state="normal" if both else "disabled",
            )
            self.cancel_btn.configure(state="normal")
        elif self._mode == MODE_EDITING:
            self.confirm_btn.configure(text="적용", state="normal")
            self.cancel_btn.configure(state="normal")

    def _on_marker_drag(self, which: str, ms: int) -> None:
        if self.player.meta() is None:
            return
        if which == "a":
            if self._pending_end_ms is not None:
                ms = min(ms, self._pending_end_ms - 1)
            ms = max(0, ms)
            self._pending_start_ms = ms
        else:
            if self._pending_start_ms is not None:
                ms = max(ms, self._pending_start_ms + 1)
            dur = self.player.get_duration_ms()
            if dur > 0:
                ms = min(ms, dur)
            self._pending_end_ms = ms
        self._update_time_entries()
        self.timeline.set_markers(self._pending_start_ms, self._pending_end_ms)
        self.player.set_time_ms(ms)
        self.timeline.set_current(ms)
        self._anchor_vlc_ms = ms
        self._anchor_real_t = time.monotonic()
        self._update_mode_ui()

    def _on_marker_release(self, _which: str) -> None:
        pass

    # ------------------------------------------------------------------ tick
    def _tick(self) -> None:
        try:
            if self._view == VIEW_ENCODE:
                self._tick_encode()
            elif (self._view == VIEW_EDIT and self._timeline is not None
                    and not self._timeline.is_empty()):
                self._tick_edit()
            else:
                self._tick_normal()
        finally:
            self.after(TICK_INTERVAL_MS, self._tick)

    def _tick_encode(self) -> None:
        """Whole-video playback for the encode (subtitle burn-in) tab. Drives the
        shared _edit_playhead_ms so the existing overlay/sync logic works as-is;
        here it just means 'position in the whole video' (the burn-in reference)."""
        dur = self.player.get_duration_ms()
        is_playing = self.player.is_playing()
        if not is_playing:
            display = self._edit_playhead_ms
            if dur > 0:
                display = min(display, dur)
            self.time_label.configure(text=f"{format_ms(display)} / {format_ms(dur)}")
            self.play_btn.configure(text="▶  재생")
            self.timeline.set_current(display)
            self._update_overlay()
            return
        actual = self.player.get_time_ms()
        now = time.monotonic()
        if actual != self._anchor_vlc_ms:
            self._anchor_vlc_ms = actual
            self._anchor_real_t = now
        display = self._anchor_vlc_ms + int((now - self._anchor_real_t) * 1000)
        if dur > 0:
            display = min(display, dur)
        self._edit_playhead_ms = display
        self.time_label.configure(text=f"{format_ms(display)} / {format_ms(dur)}")
        self.play_btn.configure(text="⏸  일시정지")
        self.timeline.set_current(display)
        self._update_overlay()

    def _tick_normal(self) -> None:
        actual = self.player.get_time_ms()
        now = time.monotonic()
        dur = self.player.get_duration_ms()
        is_playing = self.player.is_playing()

        if actual != self._anchor_vlc_ms:
            self._anchor_vlc_ms = actual
            self._anchor_real_t = now

        if is_playing:
            display = self._anchor_vlc_ms + int((now - self._anchor_real_t) * 1000)
        else:
            display = actual

        if dur > 0:
            display = min(display, dur)

        self.time_label.configure(text=f"{format_ms(display)} / {format_ms(dur)}")
        self.play_btn.configure(text="⏸  일시정지" if is_playing else "▶  재생")
        self.timeline.set_current(display)

    def _tick_edit(self) -> None:
        tl = self._timeline
        is_playing = self.player.is_playing()
        total = tl.total_duration_ms()

        # While the user is scrubbing, the ClipTimeline owns the playhead and the
        # VLC seek is throttled (player time lags). Don't fight it — just follow
        # the scrub target so the readout stays in sync.
        if self.clip_timeline.is_scrubbing():
            self.time_label.configure(
                text=f"{format_ms(self._edit_playhead_ms)} / {format_ms(total)}")
            self.play_btn.configure(text="⏸  일시정지" if is_playing else "▶  재생")
            self._update_overlay()
            return

        if not is_playing:
            # Paused: hold the precise authored position instead of following
            # VLC's frame-quantized (and jittery) time. This keeps the readout
            # stable and ms-exact for subtitle sync — the shown frame is the
            # nearest one, but the position value stays where the user put it.
            display = self._edit_playhead_ms
            loc = tl.locate(display)
            if loc is not None:
                self._edit_clip_index = loc[0]
            self.time_label.configure(text=f"{format_ms(display)} / {format_ms(total)}")
            self.play_btn.configure(text="▶  재생")
            self.clip_timeline.set_playhead(display)
            self._update_overlay()
            return

        actual = self.player.get_time_ms()
        now = time.monotonic()
        if actual != self._anchor_vlc_ms:
            self._anchor_vlc_ms = actual
            self._anchor_real_t = now
        idx = min(self._edit_clip_index, len(tl.clips) - 1)
        clip = tl.clips[idx]
        src_t = actual

        # Reached the end of this clip: jump to the next clip's in-point
        # (which may be elsewhere in the source if reordered/cut).
        if actual >= clip.src_out_ms - 1:
            if idx + 1 < len(tl.clips):
                idx += 1
                self._edit_clip_index = idx
                nxt = tl.clips[idx].src_in_ms
                self.player.set_time_ms(nxt)
                self._anchor_vlc_ms = nxt
                self._anchor_real_t = now
                src_t = nxt
            else:
                self.player.pause()
                src_t = clip.src_out_ms
        else:
            # Interpolate between VLC's frame-quantized updates so the ms
            # readout moves smoothly instead of stepping per frame.
            src_t = self._anchor_vlc_ms + int((now - self._anchor_real_t) * 1000)
            src_t = max(clip.src_in_ms, min(src_t, clip.src_out_ms))

        display = tl.source_to_timeline(self._edit_clip_index, src_t)
        self._edit_playhead_ms = display
        self.time_label.configure(text=f"{format_ms(display)} / {format_ms(total)}")
        self.play_btn.configure(text="⏸  일시정지" if is_playing else "▶  재생")
        self.clip_timeline.set_playhead(display)
        self._update_overlay()
