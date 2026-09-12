import threading
import customtkinter as ctk

from config import (
    FONT_FAMILY,
    FONT_SIZE_NORMAL,
    FONT_SIZE_TITLE,
    apply_window_icon,
    load_fonts,
)
from core.vlc_bootstrap import ensure_vlc_available, is_vlc_installed


class _BootstrapWindow(ctk.CTk):
    def __init__(self):
        super().__init__()
        load_fonts()
        self.title("VLC 런타임 준비")
        w, h = 520, 220
        sw = self.winfo_screenwidth()
        sh = self.winfo_screenheight()
        self.geometry(f"{w}x{h}+{(sw - w) // 2}+{(sh - h) // 2}")
        self.resizable(False, False)
        apply_window_icon(self)

        title = ctk.CTkLabel(
            self,
            text="VLC 런타임을 다운로드합니다",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_TITLE, weight="bold"),
        )
        title.pack(pady=(30, 6))

        hint = ctk.CTkLabel(
            self,
            text="첫 실행에 한 번만 필요합니다",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
        )
        hint.pack()

        self.progress = ctk.CTkProgressBar(self, width=440)
        self.progress.set(0)
        self.progress.pack(pady=(20, 10))

        self.status = ctk.CTkLabel(
            self,
            text="준비 중...",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
        )
        self.status.pack()

        self.success = False
        self._working = True
        self.protocol("WM_DELETE_WINDOW", self._on_close)
        threading.Thread(target=self._run, daemon=True).start()

    def _on_close(self):
        if not self._working:
            self.destroy()

    def _on_progress(self, downloaded: int, total: int, stage: str) -> None:
        def update():
            if total > 0:
                ratio = downloaded / total
                self.progress.set(ratio)
                mb_d = downloaded / (1024 * 1024)
                mb_t = total / (1024 * 1024)
                self.status.configure(text=f"{stage} — {mb_d:.1f} / {mb_t:.1f} MB")
            else:
                self.status.configure(text=stage)
        try:
            self.after(0, update)
        except Exception:
            pass

    def _run(self):
        ok = ensure_vlc_available(self._on_progress)
        self._working = False
        self.success = ok

        def finish():
            if ok:
                self.status.configure(text="완료. 앱을 시작합니다.")
                self.progress.set(1.0)
                self.after(700, self.destroy)
            else:
                self.status.configure(text="다운로드 실패. 인터넷 연결을 확인하고 다시 실행해 주세요.")
        try:
            self.after(0, finish)
        except Exception:
            pass


def run_bootstrap_if_needed() -> bool:
    if is_vlc_installed():
        return True
    win = _BootstrapWindow()
    win.mainloop()
    return win.success
