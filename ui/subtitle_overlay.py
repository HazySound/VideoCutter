"""Transparent on-video subtitle overlay (display only).

VLC paints the video on its own native surface, so a normal Tk widget over it
would be hidden (airspace). We float a borderless color-keyed Toplevel exactly
over the video frame and make it fully click-through (WS_EX_TRANSPARENT) — it
only DISPLAYS the subtitle; all interaction (select / drag) is handled by the
video frame via geometric hit-testing.

The background box is a SECOND borderless window floated just behind the text,
sized to the box rectangle and filled with the box colour at a real constant
alpha (Tk's `-alpha`, i.e. SetLayeredWindowAttributes / LWA_ALPHA). That gives a
solid, smoothly adjustable (1% steps) semi-transparent box over the live video —
no stipple mesh, no stepped opacity. Windows-only.
"""
import sys
import tkinter as tk

from PIL import ImageTk

from ui.sub_render import render_runs

KEY = "#010203"
ACCENT = "#3b82f6"
GUIDE = "#f5a623"
SNAP_FRAC = 0.02
BOX_PAD = 6


class SubtitleOverlay:
    def __init__(self, panel):
        self.panel = panel
        self.top = None
        self.canvas = None
        self.box_top = None          # separate translucent window for the box
        self._cue = None
        self._style = {}
        self._selected = False
        self._photo = None
        self._rect = (0, 0, 1, 1)
        self._origin = (0, 0)        # video-frame top-left in screen coords
        self._win_wh = (1, 1)        # text window size (= video-frame size)
        self._draw_offset = (0, 0)   # canvas correction if the window mis-placed
        self._img_bbox = (0, 0, 0, 0)
        self._drag = None
        self._resize = None          # (cx, cy, start_dist, start_font_size)
        self._snap = True
        self._visible = False

    # --- lifecycle ---
    def _ensure(self):
        if self.top is not None:
            return
        self.top = tk.Toplevel(self.panel)
        self.top.overrideredirect(True)
        self.top.configure(bg=KEY)
        try:
            self.top.attributes("-transparentcolor", KEY)
        except Exception:
            pass
        try:
            self.top.transient(self.panel.winfo_toplevel())
        except Exception:
            pass
        self.canvas = tk.Canvas(self.top, bg=KEY, highlightthickness=0, bd=0)
        self.canvas.pack(fill="both", expand=True)
        self.top.update_idletasks()
        self._make_clickthrough(self.top)
        self.top.withdraw()

    def _ensure_box(self):
        if self.box_top is not None:
            return
        self.box_top = tk.Toplevel(self.panel)
        self.box_top.overrideredirect(True)
        try:
            self.box_top.transient(self.panel.winfo_toplevel())
        except Exception:
            pass
        self.box_top.update_idletasks()
        self._make_clickthrough(self.box_top)  # WS_EX_LAYERED | WS_EX_TRANSPARENT
        self._set_box_alpha(60)
        self.box_top.withdraw()

    def _set_box_alpha(self, op):
        """Set the box window's constant alpha WITHOUT touching its extended
        style — Tk's `-alpha` re-writes GWL_EXSTYLE and would drop the click-
        through bit, so we call SetLayeredWindowAttributes directly instead."""
        if self.box_top is None:
            return
        op = max(0, min(100, int(op)))
        if sys.platform.startswith("win"):
            try:
                import ctypes
                from ctypes import wintypes
                u = ctypes.windll.user32
                u.GetAncestor.restype = wintypes.HWND
                u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
                u.SetLayeredWindowAttributes.argtypes = [
                    wintypes.HWND, wintypes.COLORREF, ctypes.c_ubyte, wintypes.DWORD]
                hwnd = u.GetAncestor(self.box_top.winfo_id(), 2)  # GA_ROOT
                a = int(round(op / 100 * 255))
                u.SetLayeredWindowAttributes(hwnd, 0, a, 0x2)  # LWA_ALPHA
                return
            except Exception:
                pass
        try:
            self.box_top.attributes("-alpha", op / 100.0)
        except Exception:
            pass

    def _make_clickthrough(self, top):
        if not sys.platform.startswith("win"):
            return
        try:
            import ctypes
            from ctypes import wintypes
            u = ctypes.windll.user32
            u.GetAncestor.restype = wintypes.HWND
            u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
            u.GetWindowLongW.restype = wintypes.LONG
            u.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
            u.SetWindowLongW.restype = wintypes.LONG
            u.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.LONG]
            hwnd = u.GetAncestor(top.winfo_id(), 2)  # GA_ROOT
            GWL_EXSTYLE, WS_EX_LAYERED, WS_EX_TRANSPARENT = -20, 0x80000, 0x20
            cur = u.GetWindowLongW(hwnd, GWL_EXSTYLE)
            u.SetWindowLongW(hwnd, GWL_EXSTYLE, cur | WS_EX_LAYERED | WS_EX_TRANSPARENT)
        except Exception:
            pass

    def _hide_box(self):
        if self.box_top is not None:
            try:
                self.box_top.withdraw()
            except Exception:
                pass

    def set_box_opacity_live(self, op):
        """Retune only the box window's alpha — no text re-render, no flicker."""
        op = max(0, min(100, int(op)))
        self._style["box_opacity"] = op
        if self.box_top is not None and self._visible and self._style.get("box"):
            self._set_box_alpha(op)

    def set_snap(self, on):
        self._snap = bool(on)

    def set_cue(self, cue, style):
        if cue is None:
            if self._cue is None and not self._visible:
                return  # already hidden — avoid redundant window churn
            self._cue = None
            self._style = {}
            self.hide()
            return
        self._cue = dict(cue)
        self._style = dict(style) if style else {}
        self._ensure()
        self.reposition()
        self.show()

    def set_selected(self, on):
        self._selected = bool(on)
        if self._visible:
            self._render()

    def current_cue_id(self):
        return self._cue["id"] if self._cue else None

    def show(self):
        if self.top is None or self._cue is None:
            return
        self._visible = True
        try:
            self.top.deiconify()
            self.top.lift()
        except Exception:
            pass
        self._render()

    def hide(self):
        self._visible = False
        self._hide_box()
        if self.top is not None:
            try:
                self.top.withdraw()
            except Exception:
                pass

    def lift_overlay(self):
        if self.top is not None and self._visible:
            try:
                if self.box_top is not None and self._style.get("box"):
                    self.box_top.lift()
                self.top.lift()
            except Exception:
                pass

    def reposition(self):
        if self.top is None or self._cue is None:
            return
        f = self.panel.video_frame
        try:
            if not f.winfo_ismapped():
                self.hide()
                return
            w, h = f.winfo_width(), f.winfo_height()
            x, y = f.winfo_rootx(), f.winfo_rooty()
        except Exception:
            return
        if w <= 1 or h <= 1:
            return
        self._origin = (x, y)
        self._win_wh = (w, h)
        self.top.geometry(f"{w}x{h}+{x}+{y}")
        self._make_clickthrough(self.top)  # resize can strip the click-through bit
        # Fullscreen can refuse to place a large window where we asked; read where
        # it actually landed and correct the canvas drawing by the difference, so
        # the text lands at the same screen point as the (absolute) box window.
        try:
            self.top.update_idletasks()
            ax, ay = self.top.winfo_rootx(), self.top.winfo_rooty()
            self._draw_offset = (x - ax, y - ay)
        except Exception:
            self._draw_offset = (0, 0)
        vw, vh = self.panel.video_size()
        if vw > 0 and vh > 0:
            s = min(w / vw, h / vh)
            dw, dh = vw * s, vh * s
            self._rect = ((w - dw) / 2, (h - dh) / 2, dw, dh)
        else:
            self._rect = (0, 0, w, h)
        if self._visible:
            self._render()

    # --- geometry ---
    def _xy(self):
        x = self._cue.get("x")
        y = self._cue.get("y")
        return (0.5 if x is None else x, 0.88 if y is None else y)

    def _scale(self):
        _, _, dw, dh = self._rect
        vw, vh = self.panel.video_size()
        return (dh / vh) if vh > 0 else 1.0

    # --- render ---
    def _render(self, gx=False, gy=False):
        c = self.canvas
        if c is None or self._cue is None:
            return
        c.delete("all")
        ox, oy, dw, dh = self._rect
        scale = self._scale()
        # Render text (+ outline) only; the box is a separate translucent window
        # floated behind so its alpha shows the live video through it.
        text_style = dict(self._style)
        text_style["box"] = False
        try:
            runs = self._cue.get("runs") or [(self._cue.get("text", ""), None)]
            img = render_runs(runs, text_style, scale)
        except Exception:
            return
        self._photo = ImageTk.PhotoImage(img)
        x, y = self._xy()
        cx, cy = ox + x * dw, oy + y * dh
        iw, ih = self._photo.width(), self._photo.height()
        self._img_bbox = (cx - iw / 2, cy - ih / 2, cx + iw / 2, cy + ih / 2)

        self._render_box(scale)
        dox, doy = self._draw_offset  # corrects a mis-placed text window
        c.create_image(cx + dox, cy + doy, image=self._photo)
        if self._selected:
            bx0, by0, bx1, by1 = self._img_bbox
            c.create_rectangle(bx0 - 4 + dox, by0 - 4 + doy, bx1 + 4 + dox, by1 + 4 + doy,
                               outline=ACCENT, width=2, dash=(4, 2))
            for hx, hy in ((bx0 - 4, by0 - 4), (bx1 + 4, by0 - 4),
                           (bx0 - 4, by1 + 4), (bx1 + 4, by1 + 4)):
                c.create_rectangle(hx - 3 + dox, hy - 3 + doy, hx + 3 + dox, hy + 3 + doy,
                                   fill=ACCENT, outline="")
        if gx:
            c.create_line(ox + 0.5 * dw + dox, oy + doy, ox + 0.5 * dw + dox, oy + dh + doy,
                          fill=GUIDE, dash=(3, 2))
        if gy:
            c.create_line(ox + dox, oy + 0.5 * dh + doy, ox + dw + dox, oy + 0.5 * dh + doy,
                          fill=GUIDE, dash=(3, 2))

    def _render_box(self, scale):
        """Float the translucent box window behind the text (or hide it)."""
        if not self._style.get("box"):
            self._hide_box()
            return
        self._ensure_box()
        pad = max(4, int(BOX_PAD * scale))
        bx0, by0, bx1, by1 = self._img_bbox
        sx, sy = self._origin
        gx = int(sx + bx0 - pad)
        gy = int(sy + by0 - pad)
        gw = max(1, int((bx1 - bx0) + pad * 2))
        gh = max(1, int((by1 - by0) + pad * 2))
        op = max(0, min(100, self._style.get("box_opacity", 60)))
        try:
            self.box_top.configure(bg=self._style.get("box_color", "#000000"))
            self.box_top.geometry(f"{gw}x{gh}+{gx}+{gy}")
            self.box_top.deiconify()
            # Re-assert layered + click-through EVERY time: Tk doesn't know this
            # window is layered, so a resize/geometry change can silently strip
            # those extended-style bits (-> opaque box + dead clicks).
            self._make_clickthrough(self.box_top)
            self._set_box_alpha(op)
            self.box_top.lift()
            self.top.lift()  # keep the text (and selection chrome) above the box
        except Exception:
            pass

    # --- geometric interaction (driven by the video frame) ---
    def hit(self, px, py):
        if self._cue is None or not self._visible:
            return False
        x0, y0, x1, y1 = self._img_bbox
        return x0 - 4 <= px <= x1 + 4 and y0 - 4 <= py <= y1 + 4

    def begin_drag(self, px, py):
        if self._cue is None:
            return
        ox, oy, dw, dh = self._rect
        x, y = self._xy()
        self._drag = (px - (ox + x * dw), py - (oy + y * dh))

    def drag_to(self, px, py):
        if self._drag is None or self._cue is None:
            return
        ox, oy, dw, dh = self._rect
        cx, cy = px - self._drag[0], py - self._drag[1]
        x = max(0.0, min(1.0, (cx - ox) / dw)) if dw else 0.5
        y = max(0.0, min(1.0, (cy - oy) / dh)) if dh else 0.5
        gx = gy = False
        if self._snap:
            if abs(x - 0.5) < SNAP_FRAC:
                x, gx = 0.5, True
            if abs(y - 0.5) < SNAP_FRAC:
                y, gy = 0.5, True
        self._cue["x"], self._cue["y"] = x, y
        self._render(gx, gy)

    def end_drag(self):
        if self._drag is None:
            return None
        self._drag = None
        if self._cue is None:
            return None
        return self._cue["x"], self._cue["y"]

    def is_dragging(self):
        return self._drag is not None

    # --- resize via corner handles (driven by the video frame) ---
    def hit_handle(self, px, py):
        if not self._selected or not self._visible or self._cue is None:
            return False
        x0, y0, x1, y1 = self._img_bbox
        R = 9
        for hx, hy in ((x0 - 4, y0 - 4), (x1 + 4, y0 - 4),
                       (x0 - 4, y1 + 4), (x1 + 4, y1 + 4)):
            if abs(px - hx) <= R and abs(py - hy) <= R:
                return True
        return False

    def begin_resize(self, px, py):
        if self._cue is None:
            return
        x0, y0, x1, y1 = self._img_bbox
        cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
        d0 = max(8.0, ((px - cx) ** 2 + (py - cy) ** 2) ** 0.5)
        self._resize = (cx, cy, d0, self._style.get("font_size", 36))

    def resize_to(self, px, py):
        """Scale font size by how far the cursor is vs. where the drag began."""
        if self._resize is None or self._cue is None:
            return None
        cx, cy, d0, fs0 = self._resize
        d = ((px - cx) ** 2 + (py - cy) ** 2) ** 0.5
        new = max(8, min(300, int(round(fs0 * (d / d0)))))
        self._style["font_size"] = new
        self._render()
        return new

    def end_resize(self):
        if self._resize is None:
            return None
        self._resize = None
        return int(self._style.get("font_size", 36))

    def is_resizing(self):
        return self._resize is not None

    def destroy(self):
        for attr in ("box_top", "top"):
            w = getattr(self, attr)
            if w is not None:
                try:
                    w.destroy()
                except Exception:
                    pass
                setattr(self, attr, None)
