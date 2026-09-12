"""A reusable font-selection control, shared by the edit and encode panels.

A button that opens a searchable popup. Each font name renders in its own font,
and a sample at the top previews the hovered font live. Font objects are cached
so hovering many fonts stays smooth.
"""
import threading

import customtkinter as ctk

from config import FONT_FAMILY, FONT_SIZE_NORMAL


class FontPicker:
    def __init__(self, master, on_change, sample_provider=None):
        self.on_change = on_change                 # callback(family) on pick
        self.sample_provider = sample_provider     # () -> preview text (optional)
        self._current = FONT_FAMILY
        self._names = [FONT_FAMILY]
        self._fonts = {}                           # (family, size) -> CTkFont cache
        self._pop = None

        self.button = ctk.CTkButton(master, text=FONT_FAMILY, anchor="w",
                                    font=self._F(), command=self.open)
        self._load_async()

    @staticmethod
    def _F(size=FONT_SIZE_NORMAL):
        return ctk.CTkFont(family=FONT_FAMILY, size=size)

    def set_current(self, family):
        self._current = family or FONT_FAMILY
        try:
            self.button.configure(text=self._current)
        except Exception:
            pass

    def current(self):
        return self._current

    def _font(self, family, size):
        key = (family, size)
        f = self._fonts.get(key)
        if f is None:
            try:
                f = ctk.CTkFont(family=family, size=size)
            except Exception:
                f = self._F(size)
            self._fonts[key] = f
        return f

    def _load_async(self):
        """Scan system fonts off the UI thread (~1.5s), then cache the list."""
        def work():
            try:
                from core.fonts import available_fonts
                names = available_fonts()
            except Exception:
                names = [FONT_FAMILY]
            try:
                self.button.after(0, lambda: setattr(self, "_names", names or [FONT_FAMILY]))
            except Exception:
                pass
        threading.Thread(target=work, daemon=True).start()

    def _center(self, pop, w, h):
        """Center over the main window, clamped to the screen so it isn't cut off
        (the old button-relative placement landed off-screen on dual monitors)."""
        try:
            root = self.button.winfo_toplevel()
            root.update_idletasks()
            rx, ry = root.winfo_rootx(), root.winfo_rooty()
            rw, rh = root.winfo_width(), root.winfo_height()
            x = rx + (rw - w) // 2
            y = ry + (rh - h) // 2
            sw, sh = pop.winfo_screenwidth(), pop.winfo_screenheight()
            x = max(0, min(x, sw - w))
            y = max(0, min(y, sh - h))
            pop.geometry(f"{w}x{h}+{x}+{y}")
        except Exception:
            pass

    def open(self):
        if self._pop is not None:
            self._close()
        pop = ctk.CTkToplevel(self.button)
        self._pop = pop
        pop.title("폰트 선택")
        pop.geometry("320x460")
        try:
            pop.transient(self.button.winfo_toplevel())
        except Exception:
            pass
        self._center(pop, 320, 460)

        # Live preview: the current cue's text (first line, clipped) or a generic
        # sample. wraplength keeps a longer line inside the window.
        sample = ""
        if self.sample_provider is not None:
            try:
                sample = (self.sample_provider() or "").strip().split("\n")[0][:18]
            except Exception:
                sample = ""
        sample = sample or "가나다라 ABCabc 0123"
        preview = ctk.CTkLabel(
            pop, text=sample, height=58, wraplength=290,
            fg_color=("gray85", "gray25"), corner_radius=6,
            font=self._font(self._current, 26))
        preview.pack(fill="x", padx=8, pady=(8, 2))

        search = ctk.CTkEntry(pop, placeholder_text="폰트 이름 검색…", font=self._F())
        search.pack(fill="x", padx=8, pady=(4, 4))
        listf = ctk.CTkScrollableFrame(pop)
        listf.pack(fill="both", expand=True, padx=8, pady=(0, 8))

        def pick(name):
            self.set_current(name)
            self._close()
            if self.on_change is not None:
                self.on_change(name)

        def populate(_e=None):
            for w in listf.winfo_children():
                w.destroy()
            ft = search.get().strip().lower()
            for name in self._names:
                if ft and ft not in name.lower():
                    continue
                sel = (name == self._current)
                btn = ctk.CTkButton(
                    listf, text=name, anchor="w", height=32, font=self._font(name, 17),
                    fg_color="#3b6fb5" if sel else "transparent",
                    text_color=("#fff" if sel else ("gray10", "gray90")),
                    hover_color="#345", command=lambda n=name: pick(n))
                btn.pack(fill="x", pady=1)
                btn.bind("<Enter>",
                         lambda _e, n=name: preview.configure(font=self._font(n, 26)), add="+")

        search.bind("<KeyRelease>", populate)
        pop.bind("<Escape>", lambda _e: self._close())
        pop.protocol("WM_DELETE_WINDOW", self._close)
        populate()
        try:
            pop.after(120, lambda: (pop.lift(), search.focus_set()))
        except Exception:
            pass

    def _close(self):
        if self._pop is not None:
            try:
                self._pop.destroy()
            except Exception:
                pass
            self._pop = None
