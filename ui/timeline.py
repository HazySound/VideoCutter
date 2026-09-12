from typing import Callable, Optional

import tkinter as tk
import customtkinter as ctk


CANVAS_HEIGHT       = 48
TRACK_HEIGHT        = 10
HANDLE_RADIUS       = 7

BRACKET_HALF_HEIGHT = 14
BRACKET_LINE_W      = 3
BRACKET_ARM_LEN     = 8
BRACKET_ARM_THICK   = 2
BRACKET_HIT_TOL     = 7

COLOR_TRACK_BG     = "#3a3a3a"
COLOR_TRACK_PLAYED = "#7a7a7a"
COLOR_RANGE        = "#1f6aa5"
COLOR_HANDLE       = "white"
COLOR_HANDLE_RING  = "#222"
COLOR_MARKER_A     = "#3fb950"
COLOR_MARKER_B     = "#f85149"


class Timeline(ctk.CTkFrame):
    """Seek bar with optional A/B bracket-shaped markers.

    Markers are drawn BEHIND the playback handle so the white handle remains
    accessible. Marker A is "[" (arms extend right, into the range),
    marker B is "]" (arms extend left, into the range).
    """

    def __init__(
        self,
        master,
        on_seek: Callable[[int], None],
        on_marker_drag: Optional[Callable[[str, int], None]] = None,
        on_marker_release: Optional[Callable[[str], None]] = None,
        **kwargs,
    ):
        super().__init__(master, **kwargs)
        self._on_seek = on_seek
        self._on_marker_drag = on_marker_drag
        self._on_marker_release = on_marker_release

        self._duration_ms = 0
        self._current_ms = 0
        self._marker_a_ms: Optional[int] = None
        self._marker_b_ms: Optional[int] = None
        self._dragging: Optional[str] = None
        self._interactive = True

        self.canvas = tk.Canvas(self, height=CANVAS_HEIGHT, bg="#2b2b2b", highlightthickness=0)
        self.canvas.pack(fill="x", expand=True, padx=8, pady=6)

        self.canvas.bind("<Configure>", lambda _e: self._redraw())
        self.canvas.bind("<Button-1>", self._on_press)
        self.canvas.bind("<B1-Motion>", self._on_drag)
        self.canvas.bind("<ButtonRelease-1>", self._on_release)

    def set_interactive(self, enabled: bool) -> None:
        self._interactive = enabled

    def set_duration(self, ms: int) -> None:
        self._duration_ms = max(0, int(ms))
        self._redraw()

    def set_current(self, ms: int) -> None:
        new = max(0, int(ms))
        if new == self._current_ms:
            return
        self._current_ms = new
        self._redraw()

    def set_markers(self, a_ms: Optional[int], b_ms: Optional[int]) -> None:
        self._marker_a_ms = a_ms
        self._marker_b_ms = b_ms
        self._redraw()

    def _ms_to_x(self, ms: int) -> int:
        w = self.canvas.winfo_width()
        if self._duration_ms <= 0 or w <= 16:
            return 8
        return int(ms / self._duration_ms * (w - 16) + 8)

    def _x_to_ms(self, x: int) -> int:
        w = self.canvas.winfo_width()
        if self._duration_ms <= 0 or w <= 16:
            return 0
        ratio = max(0.0, min(1.0, (x - 8) / (w - 16)))
        return int(ratio * self._duration_ms)

    def _draw_bracket(self, x: int, cy: int, direction: str, color: str) -> None:
        """direction='left' => '[' (arms go RIGHT). direction='right' => ']' (arms go LEFT).

        Coordinates are built symmetrically around cy. Bottom edges use +1 to
        compensate for Tk's half-open rectangle fill so the shape is pixel-exact
        symmetric top/bottom.
        """
        c = self.canvas
        half = BRACKET_HALF_HEIGHT
        lw = BRACKET_LINE_W
        arm = BRACKET_ARM_LEN
        th = BRACKET_ARM_THICK
        top = cy - half
        bot = cy + half
        if direction == "left":
            c.create_rectangle(x, top, x + lw, bot + 1, fill=color, outline="")
            c.create_rectangle(x, top, x + arm, top + th, fill=color, outline="")
            c.create_rectangle(x, bot - th + 1, x + arm, bot + 1, fill=color, outline="")
        else:
            c.create_rectangle(x - lw, top, x, bot + 1, fill=color, outline="")
            c.create_rectangle(x - arm, top, x, top + th, fill=color, outline="")
            c.create_rectangle(x - arm, bot - th + 1, x, bot + 1, fill=color, outline="")

    def _redraw(self) -> None:
        c = self.canvas
        c.delete("all")
        w = c.winfo_width()
        h = c.winfo_height()
        if w <= 1 or h <= 1:
            return
        cy = h // 2
        track_top = cy - TRACK_HEIGHT // 2
        track_bot = cy + TRACK_HEIGHT // 2

        c.create_rectangle(8, track_top, w - 8, track_bot, fill=COLOR_TRACK_BG, outline="")
        if self._duration_ms <= 0:
            return

        a_x = self._ms_to_x(self._marker_a_ms) if self._marker_a_ms is not None else None
        b_x = self._ms_to_x(self._marker_b_ms) if self._marker_b_ms is not None else None
        if a_x is not None and b_x is not None:
            lo, hi = min(a_x, b_x), max(a_x, b_x)
            c.create_rectangle(lo, track_top, hi, track_bot, fill=COLOR_RANGE, outline="")

        cur_x = self._ms_to_x(self._current_ms)
        c.create_rectangle(8, track_top, cur_x, track_bot, fill=COLOR_TRACK_PLAYED, outline="")

        if a_x is not None:
            self._draw_bracket(a_x, cy, "left", COLOR_MARKER_A)
        if b_x is not None:
            self._draw_bracket(b_x, cy, "right", COLOR_MARKER_B)

        c.create_oval(
            cur_x - HANDLE_RADIUS - 1, cy - HANDLE_RADIUS - 1,
            cur_x + HANDLE_RADIUS + 1, cy + HANDLE_RADIUS + 1,
            fill=COLOR_HANDLE_RING, outline="",
        )
        c.create_oval(
            cur_x - HANDLE_RADIUS, cy - HANDLE_RADIUS,
            cur_x + HANDLE_RADIUS, cy + HANDLE_RADIUS,
            fill=COLOR_HANDLE, outline="",
        )

    def _on_marker(self, x: int) -> Optional[str]:
        if self._marker_a_ms is not None:
            ax = self._ms_to_x(self._marker_a_ms)
            if (ax - BRACKET_HIT_TOL) <= x <= (ax + BRACKET_ARM_LEN + BRACKET_HIT_TOL):
                return "a"
        if self._marker_b_ms is not None:
            bx = self._ms_to_x(self._marker_b_ms)
            if (bx - BRACKET_ARM_LEN - BRACKET_HIT_TOL) <= x <= (bx + BRACKET_HIT_TOL):
                return "b"
        return None

    def _which_target(self, x: int, y: int) -> str:
        """Decide what a click at (x, y) grabs.

        The playback toggle is a small circle at the center. A marker is grabbed
        anywhere near its x over the FULL canvas height (the whole track-bar
        area, above/below the visible bracket) — except inside the tight toggle
        circle, which always wins so the playhead stays reachable.
        """
        cy = self.canvas.winfo_height() // 2
        cur_x = self._ms_to_x(self._current_ms)

        toggle_r = HANDLE_RADIUS + 1
        if (x - cur_x) ** 2 + (y - cy) ** 2 <= toggle_r ** 2:
            return "play"

        m = self._on_marker(x)
        if m is not None:
            return m

        return "play"

    def _on_press(self, ev) -> None:
        if self._duration_ms <= 0 or not self._interactive:
            return
        target = self._which_target(ev.x, ev.y)
        self._dragging = target
        ms = self._x_to_ms(ev.x)
        if target == "play":
            self._on_seek(ms)
        else:
            if self._on_marker_drag:
                self._on_marker_drag(target, ms)

    def _on_drag(self, ev) -> None:
        if not self._dragging or self._duration_ms <= 0:
            return
        ms = self._x_to_ms(ev.x)
        if self._dragging == "play":
            self._on_seek(ms)
        else:
            if self._on_marker_drag:
                self._on_marker_drag(self._dragging, ms)

    def _on_release(self, _ev) -> None:
        if self._dragging in ("a", "b") and self._on_marker_release is not None:
            self._on_marker_release(self._dragging)
        self._dragging = None
