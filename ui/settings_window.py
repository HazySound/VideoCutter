"""Settings window (⚙): Google Drive backup link + backup history."""
import customtkinter as ctk

from config import FONT_FAMILY, FONT_SIZE_NORMAL, FONT_SIZE_TITLE


def _F(size=FONT_SIZE_NORMAL, bold=False):
    return ctk.CTkFont(family=FONT_FAMILY, size=size, weight="bold" if bold else "normal")


class SettingsWindow(ctk.CTkToplevel):
    def __init__(self, master):
        super().__init__(master)
        self.title("설정")
        self.geometry("460x560")
        self.resizable(False, False)
        try:
            self.transient(master.winfo_toplevel())
        except Exception:
            pass

        # callbacks wired by the app
        self.on_login = None
        self.on_logout = None
        self.on_backup_now = None
        self.on_refresh = None
        self.on_restore = None

        ctk.CTkLabel(self, text="설정", font=_F(FONT_SIZE_TITLE, True)).pack(pady=(14, 8))

        # --- Google link ---
        g = ctk.CTkFrame(self)
        g.pack(fill="x", padx=16, pady=6)
        ctk.CTkLabel(g, text="구글 드라이브 백업", font=_F(bold=True), anchor="w").pack(
            fill="x", padx=12, pady=(10, 2))
        ctk.CTkLabel(
            g, text="한 번 로그인하면 모든 PC에서 작업 내역이 자동으로 동기화됩니다.\n"
                    "(영상 파일은 백업하지 않고, 작업 기록만 동기화돼요)",
            font=_F(FONT_SIZE_NORMAL - 2), text_color="#888", anchor="w",
            justify="left", wraplength=410).pack(fill="x", padx=12)
        row = ctk.CTkFrame(g, fg_color="transparent")
        row.pack(fill="x", padx=12, pady=(10, 12))
        self.status_lbl = ctk.CTkLabel(row, text="○ 연동 안 됨", font=_F(), anchor="w")
        self.status_lbl.pack(side="left")
        self.login_btn = ctk.CTkButton(row, text="구글 로그인", width=110, font=_F(),
                                       command=self._login)
        self.logout_btn = ctk.CTkButton(row, text="로그아웃", width=90, font=_F(),
                                        fg_color="#666", hover_color="#555",
                                        command=self._logout)
        self.login_btn.pack(side="right")

        self._not_configured_hint = ctk.CTkLabel(
            self, text="", font=_F(FONT_SIZE_NORMAL - 2), text_color="#c66",
            wraplength=420, justify="left")
        self._not_configured_hint.pack(fill="x", padx=16)

        # --- backup history ---
        b = ctk.CTkFrame(self)
        b.pack(fill="both", expand=True, padx=16, pady=(6, 12))
        hdr = ctk.CTkFrame(b, fg_color="transparent")
        hdr.pack(fill="x", padx=12, pady=(10, 4))
        ctk.CTkLabel(hdr, text="백업 내역", font=_F(bold=True)).pack(side="left")
        self.backup_now_btn = ctk.CTkButton(hdr, text="지금 백업", width=90, font=_F(),
                                            command=self._backup_now)
        self.backup_now_btn.pack(side="right")
        self.refresh_btn = ctk.CTkButton(hdr, text="새로고침", width=80, font=_F(),
                                         fg_color="#666", hover_color="#555",
                                         command=self._refresh)
        self.refresh_btn.pack(side="right", padx=(0, 6))
        ctk.CTkLabel(b, text="원하는 시점으로 되돌릴 수 있어요. 복원해도 현재 상태는 백업본으로 보관됩니다.",
                     font=_F(FONT_SIZE_NORMAL - 3), text_color="#888", anchor="w",
                     justify="left", wraplength=410).pack(fill="x", padx=12)
        self.backup_status = ctk.CTkLabel(b, text="", font=_F(FONT_SIZE_NORMAL - 2),
                                          text_color="#888", anchor="w")
        self.backup_status.pack(fill="x", padx=12, pady=(2, 0))
        self.version_list = ctk.CTkScrollableFrame(b, fg_color=("gray85", "gray17"))
        self.version_list.pack(fill="both", expand=True, padx=12, pady=(4, 12))
        self._ver_rows = []

        self.set_linked(False)

    # --- state shown by the app ---
    def set_configured(self, configured: bool) -> None:
        if not configured:
            self.login_btn.configure(state="disabled")
            self._not_configured_hint.configure(
                text="⚠ 구글 연동 설정 파일이 없어 로그인할 수 없습니다 "
                     "(assets/google_oauth.json).")

    def set_linked(self, linked: bool) -> None:
        if linked:
            self.status_lbl.configure(text="● 연동됨", text_color="#3a3")
            self.login_btn.pack_forget()
            self.logout_btn.pack(side="right")
        else:
            self.status_lbl.configure(text="○ 연동 안 됨", text_color="#888")
            self.logout_btn.pack_forget()
            self.login_btn.pack(side="right")
        state = "normal" if linked else "disabled"
        self.backup_now_btn.configure(state=state)
        self.refresh_btn.configure(state=state)
        if linked:
            if self.on_refresh is not None:
                self.on_refresh()
        else:
            self.set_versions([])

    def set_busy(self, msg: str = "") -> None:
        state = "disabled" if msg else "normal"
        self.login_btn.configure(state=state)
        self.logout_btn.configure(state=state)
        if msg:
            self.status_lbl.configure(text=msg, text_color="#888")

    def set_backup_busy(self, msg: str = "") -> None:
        state = "disabled" if msg else "normal"
        self.backup_now_btn.configure(state=state)
        self.refresh_btn.configure(state=state)
        self.backup_status.configure(text=msg)

    def set_versions(self, versions) -> None:
        for w in self._ver_rows:
            w.destroy()
        self._ver_rows = []
        if not versions:
            lbl = ctk.CTkLabel(self.version_list, text="(백업 없음)",
                               text_color="#888", font=_F())
            lbl.pack(fill="x", padx=6, pady=4)
            self._ver_rows.append(lbl)
            return
        for i, (name, _mt) in enumerate(versions):
            r = ctk.CTkFrame(self.version_list, fg_color="transparent")
            r.pack(fill="x", pady=1)
            tag = "  (최신)" if i == 0 else ""
            ctk.CTkLabel(r, text=self._fmt_version(name) + tag, font=_F(),
                         anchor="w").pack(side="left", fill="x", expand=True)
            ctk.CTkButton(r, text="복원", width=56, height=26, font=_F(),
                          command=lambda n=name: self._restore(n)).pack(side="right")
            self._ver_rows.append(r)

    @staticmethod
    def _fmt_version(name: str) -> str:
        try:
            from datetime import datetime, timezone
            ts = name[len("backup_"):-len(".zip")]
            dt = datetime.strptime(ts, "%Y%m%dT%H%M%SZ").replace(
                tzinfo=timezone.utc).astimezone()
            return dt.strftime("%Y-%m-%d %H:%M")
        except Exception:
            return name

    # --- button handlers ---
    def _login(self):
        if self.on_login is not None:
            self.on_login()

    def _logout(self):
        if self.on_logout is not None:
            self.on_logout()

    def _backup_now(self):
        if self.on_backup_now is not None:
            self.on_backup_now()

    def _refresh(self):
        if self.on_refresh is not None:
            self.on_refresh()

    def _restore(self, name):
        if self.on_restore is not None:
            self.on_restore(name)
