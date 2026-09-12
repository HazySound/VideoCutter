"""A lightweight CTk-styled tooltip: a dark rounded bubble shown on hover."""
import customtkinter as ctk

from config import FONT_FAMILY, FONT_SIZE_NORMAL


class Tooltip:
    def __init__(self, widget, text: str, delay: int = 450, wraplength: int = 280):
        self.widget = widget
        self.text = text
        self.delay = delay
        self.wraplength = wraplength
        self._after = None
        self._tip = None
        widget.bind("<Enter>", self._schedule, add="+")
        widget.bind("<Leave>", self._hide, add="+")
        widget.bind("<ButtonPress>", self._hide, add="+")

    def _schedule(self, _e=None) -> None:
        self._cancel()
        self._after = self.widget.after(self.delay, self._show)

    def _cancel(self) -> None:
        if self._after is not None:
            try:
                self.widget.after_cancel(self._after)
            except Exception:
                pass
            self._after = None

    def _show(self) -> None:
        if self._tip is not None:
            return
        try:
            x = self.widget.winfo_rootx() + 18
            y = self.widget.winfo_rooty() + self.widget.winfo_height() + 6
        except Exception:
            return
        tip = ctk.CTkToplevel(self.widget)
        tip.overrideredirect(True)
        try:
            tip.attributes("-topmost", True)
        except Exception:
            pass
        frame = ctk.CTkFrame(tip, fg_color="#2b2b2b", corner_radius=8,
                             border_width=1, border_color="#555")
        frame.pack(fill="both", expand=True)
        ctk.CTkLabel(
            frame, text=self.text, justify="left", wraplength=self.wraplength,
            text_color="#e6e6e6",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL - 1),
        ).pack(padx=12, pady=9)
        tip.geometry(f"+{x}+{y}")
        self._tip = tip

    def _hide(self, _e=None) -> None:
        self._cancel()
        if self._tip is not None:
            try:
                self._tip.destroy()
            except Exception:
                pass
            self._tip = None
