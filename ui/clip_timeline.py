"""Clip-track timeline for the non-destructive editor (Premiere-like).

Layout: a time ruler on top (drag to scrub the playhead) and a clip track
below (blocks = the exported result; click selects + seeks, drag reorders).
Mouse wheel zooms in/out around the cursor for precise selection; a horizontal
scrollbar pans when zoomed. The widget never mutates the model — it calls back
and the app reapplies + refreshes.
"""
from typing import Callable, List, Optional

import tkinter as tk
import customtkinter as ctk

from core.edit_project import Timeline
from ui.utils import format_ms, format_ms_short

CANVAS_HEIGHT = 92
RULER_H = 22
PAD = 6
GAP = 2                # visual separator between clips
DRAG_THRESHOLD = 6     # px before a clip press becomes a reorder drag
SNAP_PX = 10           # playhead snaps to a clip edge within this distance
MAX_ZOOM = 80.0

COLOR_BG       = "#2b2b2b"
COLOR_RULER_BG = "#232323"
COLOR_TICK     = "#666"
COLOR_TICK_TXT = "#9aa0a6"
COLOR_CLIP     = "#345a7a"
COLOR_CLIP_ALT = "#3d6a90"
COLOR_CLIP_SEL = "#2b6fa0"
COLOR_CLIP_BORDER = "#e6f0fa"
COLOR_CLIP_TXT = "#dfe8f0"
COLOR_PLAYHEAD = "#f0f0f0"
COLOR_INSERT   = "#f5a623"
COLOR_SUBTITLE = "#c77dff"   # purple/pink band marking where subtitles are

_TICK_STEPS = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000,
               30000, 60000, 120000, 300000, 600000, 1800000, 3600000]


class ClipTimeline(ctk.CTkFrame):
    def __init__(
        self,
        master,
        on_seek: Callable[[int], None],
        on_select: Callable[[Optional[str]], None],
        on_reorder: Callable[[str, int], None],
        **kwargs,
    ):
        super().__init__(master, **kwargs)
        self._on_seek = on_seek
        self._on_select = on_select
        self._on_reorder = on_reorder
        # Set by the host (video_panel) for the right-click context menu.
        self.on_send_to_extract: Optional[Callable[[str], None]] = None
        self.on_delete: Optional[Callable[[str], None]] = None

        # Lightweight view model: per-clip (id, start_ms, dur_ms).
        self._clips: List[dict] = []
        self._total_ms = 0
        self._current_ms = 0
        self._selected_id: Optional[str] = None
        self._sub_spans: List[tuple] = []   # [(start_ms, end_ms)] in timeline time
        self._snap = True
        self._zoom = 1.0

        # interaction state
        self._press_x: Optional[int] = None   # content x at press
        self._press_id: Optional[str] = None
        self._dragging = False
        self._scrubbing = False
        self._insert_index: Optional[int] = None
        self._ph_ids: Optional[tuple] = None

        self.canvas = tk.Canvas(self, height=CANVAS_HEIGHT, bg=COLOR_BG, highlightthickness=0)
        self.canvas.pack(fill="x", expand=True, padx=8, pady=(6, 0))
        self.hbar = ctk.CTkScrollbar(self, orientation="horizontal", command=self.canvas.xview)
        self.hbar.pack(fill="x", padx=8, pady=(0, 6))
        self.canvas.configure(xscrollcommand=self.hbar.set)

        self.canvas.bind("<Configure>", lambda _e: self._redraw())
        self.canvas.bind("<Button-1>", self._on_press)
        self.canvas.bind("<B1-Motion>", self._on_drag)
        self.canvas.bind("<ButtonRelease-1>", self._on_release)
        self.canvas.bind("<MouseWheel>", self._on_wheel)
        self.canvas.bind("<Button-3>", self._on_right_click)

    # --- state ---

    def set_timeline(self, timeline: Optional[Timeline]) -> None:
        self._clips = []
        acc = 0
        if timeline is not None:
            for c in timeline.clips:
                self._clips.append({"id": c.id, "start": acc, "dur": c.duration_ms})
                acc += c.duration_ms
        self._total_ms = acc
        if self._selected_id is not None and not any(
            c["id"] == self._selected_id for c in self._clips
        ):
            self._selected_id = None
        self._redraw()

    def set_playhead(self, ms: int) -> None:
        new = max(0, min(int(ms), self._total_ms))
        if new == self._current_ms:
            return
        self._current_ms = new
        if self._ph_ids is not None:
            self._move_playhead()
        else:
            self._redraw()

    def set_selected(self, clip_id: Optional[str]) -> None:
        self._selected_id = clip_id
        self._redraw()

    def set_subtitles(self, spans) -> None:
        """spans: [(start_ms, end_ms)] in timeline (edited) time — drawn as a band
        and added to the snap points."""
        self._sub_spans = [(int(s), int(e)) for s, e in (spans or []) if e > s]
        self._redraw()

    def selected_id(self) -> Optional[str]:
        return self._selected_id

    def set_snap(self, enabled: bool) -> None:
        self._snap = bool(enabled)

    def is_scrubbing(self) -> bool:
        return self._scrubbing

    # --- coordinate mapping (content coords; canvas handles the scroll offset) ---

    def _inner_w(self) -> int:
        return max(1, self.canvas.winfo_width())

    def _content_w(self) -> int:
        return max(self._inner_w(), int(self._inner_w() * self._zoom))

    def _draw_w(self) -> int:
        return max(1, self._content_w() - 2 * PAD)

    def _ms_to_x(self, ms: int) -> float:
        if self._total_ms <= 0:
            return PAD
        return PAD + ms / self._total_ms * self._draw_w()

    def _x_to_ms(self, xc: float) -> int:
        if self._total_ms <= 0:
            return 0
        ratio = max(0.0, min(1.0, (xc - PAD) / self._draw_w()))
        return int(ratio * self._total_ms)

    def _clip_at_ms(self, ms: int) -> Optional[dict]:
        for c in self._clips:
            if c["start"] <= ms < c["start"] + c["dur"]:
                return c
        return self._clips[-1] if self._clips else None

    def _snap_ms(self, ms: int) -> int:
        if not self._snap or self._total_ms <= 0:
            return ms
        x = self._ms_to_x(ms)
        edges = [0, self._total_ms] + [c["start"] for c in self._clips]
        for ss, se in self._sub_spans:  # snap to subtitle starts/ends too
            edges.append(ss)
            edges.append(se)
        best, best_d = ms, SNAP_PX + 1
        for e in edges:
            d = abs(self._ms_to_x(e) - x)
            if d < best_d:
                best_d, best = d, e
        return best

    def _insert_index_at_ms(self, ms: int) -> int:
        idx = 0
        for c in self._clips:
            if ms > c["start"] + c["dur"] // 2:
                idx += 1
        return idx

    # --- drawing ---

    def _tick_interval_ms(self, pps: float) -> int:
        raw = 90.0 / pps if pps > 0 else self._total_ms
        for step in _TICK_STEPS:
            if step >= raw:
                return step
        return _TICK_STEPS[-1]

    def _redraw(self) -> None:
        c = self.canvas
        c.delete("all")
        self._ph_ids = None
        h = c.winfo_height()
        cw = self._content_w()
        if self._inner_w() <= 1 or h <= 1:
            return
        c.configure(scrollregion=(0, 0, cw, h))

        # ruler background
        c.create_rectangle(0, 0, cw, RULER_H, fill=COLOR_RULER_BG, outline="")

        if not self._clips:
            c.create_text(self._inner_w() // 2, h // 2, text="(클립 없음)", fill="#777")
            return

        # ruler ticks
        pps = self._draw_w() / max(1, self._total_ms)
        interval = self._tick_interval_ms(pps)
        t = 0
        while t <= self._total_ms:
            x = self._ms_to_x(t)
            c.create_line(x, RULER_H - 6, x, RULER_H, fill=COLOR_TICK)
            label = format_ms_short(t) if interval >= 1000 else format_ms(t)
            c.create_text(x + 3, RULER_H // 2 - 1, text=label, anchor="w",
                          fill=COLOR_TICK_TXT, font=("Consolas", 8))
            t += interval

        # clip blocks
        top, bot = RULER_H + 6, h - 8
        for i, clip in enumerate(self._clips):
            x0 = self._ms_to_x(clip["start"]) + (GAP if i > 0 else 0)
            x1 = self._ms_to_x(clip["start"] + clip["dur"])
            if clip["id"] == self._selected_id:
                c.create_rectangle(x0, top, x1, bot, fill=COLOR_CLIP_SEL,
                                   outline=COLOR_CLIP_BORDER, width=2)
            else:
                fill = COLOR_CLIP if i % 2 == 0 else COLOR_CLIP_ALT
                c.create_rectangle(x0, top, x1, bot, fill=fill, outline="")
            if x1 - x0 > 34:
                c.create_text((x0 + x1) / 2, (top + bot) / 2,
                              text=format_ms_short(clip["dur"]),
                              fill=COLOR_CLIP_TXT, font=("Consolas", 10))

        # subtitle band over the full clip height (solid, like a clip block)
        for ss, se in self._sub_spans:
            sx0 = self._ms_to_x(ss)
            sx1 = max(sx0 + 1, self._ms_to_x(se))
            c.create_rectangle(sx0, top, sx1, bot, fill=COLOR_SUBTITLE, outline="")

        # insertion indicator while reordering
        if self._dragging and self._insert_index is not None:
            ix = self._insert_index
            if ix >= len(self._clips):
                px = self._ms_to_x(self._total_ms)
            else:
                px = self._ms_to_x(self._clips[ix]["start"])
            c.create_rectangle(px - 1, top - 3, px + 1, bot + 3, fill=COLOR_INSERT, outline="")

        self._draw_playhead()

    def _draw_playhead(self) -> None:
        c = self.canvas
        h = c.winfo_height()
        px = self._ms_to_x(self._current_ms)
        line = c.create_rectangle(px - 1, 0, px + 1, h, fill=COLOR_PLAYHEAD, outline="")
        tri = c.create_polygon(px - 5, 0, px + 5, 0, px, 9, fill=COLOR_PLAYHEAD, outline="")
        self._ph_ids = (line, tri)

    def _move_playhead(self) -> None:
        c = self.canvas
        h = c.winfo_height()
        px = self._ms_to_x(self._current_ms)
        line, tri = self._ph_ids
        c.coords(line, px - 1, 0, px + 1, h)
        c.coords(tri, px - 5, 0, px + 5, 0, px, 9)
        self._ensure_visible(px)

    def _ensure_visible(self, px: float) -> None:
        cw = self._content_w()
        if cw <= self._inner_w():
            return
        left = self.canvas.canvasx(0)
        right = left + self._inner_w()
        if px < left or px > right:
            self.canvas.xview_moveto(max(0.0, min(1.0, (px - self._inner_w() * 0.1) / cw)))

    # --- interaction ---

    def _on_press(self, ev) -> None:
        if not self._clips:
            return
        cx = self.canvas.canvasx(ev.x)
        # ruler area (or near the playhead) -> scrub
        if ev.y <= RULER_H or abs(cx - self._ms_to_x(self._current_ms)) <= 5:
            self._scrubbing = True
            self._seek_to(cx)
            return
        self._press_x = cx
        clip = self._clip_at_ms(self._x_to_ms(cx))
        self._press_id = clip["id"] if clip else None
        self._dragging = False
        self._insert_index = None
        # Selecting a clip is its own action — it does NOT move the playhead.
        # Give instant feedback by selecting on press.
        if self._press_id is not None and self._press_id != self._selected_id:
            self._selected_id = self._press_id
            self._on_select(self._press_id)
            self._redraw()

    def _on_drag(self, ev) -> None:
        cx = self.canvas.canvasx(ev.x)
        if self._scrubbing:
            self._seek_to(cx)
            return
        if self._press_x is None or self._press_id is None:
            return
        if not self._dragging and abs(cx - self._press_x) >= DRAG_THRESHOLD:
            self._dragging = True
        if self._dragging:
            self._insert_index = self._insert_index_at_ms(self._x_to_ms(cx))
            self._redraw()

    def _on_release(self, ev) -> None:
        cx = self.canvas.canvasx(ev.x)
        if self._scrubbing:
            self._scrubbing = False
            self._seek_to(cx)  # final, exact position
            return
        if self._press_x is None:
            return
        if self._dragging and self._press_id is not None and self._insert_index is not None:
            cur = next((i for i, c in enumerate(self._clips) if c["id"] == self._press_id), None)
            target = self._insert_index
            if cur is not None and target > cur:
                target -= 1
            if cur is not None and target != cur:
                self._on_reorder(self._press_id, target)
        # A plain click only selects (already done on press); the playhead is
        # moved exclusively via the ruler / playhead drag.
        self._press_x = None
        self._press_id = None
        self._dragging = False
        self._insert_index = None

    def _seek_to(self, cx: float) -> None:
        ms = self._snap_ms(self._x_to_ms(cx))
        self._current_ms = ms
        if self._ph_ids is not None:
            self._move_playhead()
        else:
            self._redraw()
        self._on_seek(ms)

    def _on_right_click(self, ev) -> None:
        if not self._clips or ev.y <= RULER_H:
            return
        cx = self.canvas.canvasx(ev.x)
        clip = self._clip_at_ms(self._x_to_ms(cx))
        if clip is None:
            return
        cid = clip["id"]
        self._selected_id = cid
        self._on_select(cid)
        self._redraw()
        menu = tk.Menu(self, tearoff=0)
        menu.add_command(label="추출 목록에 추가",
                         command=lambda: self._fire(self.on_send_to_extract, cid))
        menu.add_separator()
        menu.add_command(label="클립 삭제",
                         command=lambda: self._fire(self.on_delete, cid))
        try:
            menu.tk_popup(ev.x_root, ev.y_root)
        finally:
            menu.grab_release()

    @staticmethod
    def _fire(cb, cid) -> None:
        if cb is not None:
            cb(cid)

    def _on_wheel(self, ev) -> None:
        if self._total_ms <= 0:
            return
        cx = self.canvas.canvasx(ev.x)
        ms_under = self._x_to_ms(cx)
        factor = 1.2 if ev.delta > 0 else 1 / 1.2
        new_zoom = min(max(self._zoom * factor, 1.0), MAX_ZOOM)
        if abs(new_zoom - self._zoom) < 1e-6:
            return
        self._zoom = new_zoom
        self._redraw()
        # keep the time under the cursor pinned to the cursor
        new_xc = self._ms_to_x(ms_under)
        frac = (new_xc - ev.x) / self._content_w()
        self.canvas.xview_moveto(max(0.0, min(1.0, frac)))
