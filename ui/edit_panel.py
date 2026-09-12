from typing import Callable, Optional

import customtkinter as ctk

from config import FONT_FAMILY, FONT_SIZE_TITLE, FONT_SIZE_NORMAL
from ui.subtitle_panel import SubtitlePanel
from ui.extract_row import ExtractRow
from ui.tooltip import Tooltip


def _fmt_dur(sec: float) -> str:
    sec = max(0, int(round(sec)))
    m, s = divmod(sec, 60)
    if m >= 60:
        h, m = divmod(m, 60)
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


class EditPanel(ctk.CTkFrame):
    """Right-side panel for the editor: tabs (자막 / 추출 목록) + export footer."""

    def __init__(self, master, **kwargs):
        super().__init__(master, corner_radius=8, **kwargs)

        self.header = ctk.CTkLabel(
            self, text="자르고 붙이기",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_TITLE, weight="bold"),
        )
        self.header.pack(pady=(12, 2))

        self.summary_label = ctk.CTkLabel(
            self, text="영상을 불러오세요.",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            text_color="#aaa",
        )
        self.summary_label.pack(pady=(0, 4))

        # Shared output-folder state (one set of vars, mirrored UI in two places).
        self.save_to_source_var = ctk.BooleanVar(value=False)

        # --- footer (full export) pinned to the bottom; build first so the
        #     tabview above gets the remaining space. Hidden on the 추출 목록 tab. ---
        self.footer = ctk.CTkFrame(self, fg_color="transparent")
        self.footer.pack(side="bottom", fill="x", padx=8, pady=(4, 12))

        out_box, self.output_change_btn, self.output_label = self._build_output_box(self.footer)
        out_box.pack(fill="x", pady=(0, 8))

        self.export_btn = ctk.CTkButton(
            self.footer, text="전체 내보내기",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            height=40, command=self._on_export_click,
        )
        self.export_btn.pack(fill="x")

        self.status_label = ctk.CTkLabel(
            self.footer, text="",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL), anchor="w",
        )
        self.status_label.pack(fill="x", pady=(8, 0))
        self.progress = ctk.CTkProgressBar(self.footer)
        self.progress.set(0)
        self._progress_visible = False

        # --- tabs: 자막 / 추출 목록 ---
        self.tabs = ctk.CTkTabview(self, command=self._on_tab_change)
        self.tabs.pack(fill="both", expand=True, padx=6, pady=(2, 2))
        self.tabs.add("자막")
        self.tabs.add("추출 목록")

        self.subtitle_panel = SubtitlePanel(self.tabs.tab("자막"))
        self.subtitle_panel.pack(fill="both", expand=True)

        ext = self.tabs.tab("추출 목록")
        self.list_header = ctk.CTkLabel(
            ext, text="추출 목록 (0개)", anchor="w",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
        )
        self.list_header.pack(fill="x", pady=(2, 0))
        ctk.CTkLabel(
            ext, text="이름 변경은 '구간 추출' 탭에서", anchor="w",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL - 3),
            text_color="#777",
        ).pack(fill="x")
        self.extract_list = ctk.CTkScrollableFrame(ext, fg_color=("gray85", "gray17"))
        self.extract_list.pack(fill="both", expand=True, pady=(4, 4))
        self._row_widgets = []
        self._editing_row: Optional[ExtractRow] = None
        self._prev_count: Optional[int] = None
        self._flash_after: Optional[str] = None

        # Frame-accurate (re-encode) vs fast (-c copy, keyframe-snapped) cut.
        self.precise_cut_var = ctk.BooleanVar(value=False)
        self.precise_cut_check = ctk.CTkCheckBox(
            ext, text="정확하게 자르기", variable=self.precise_cut_var,
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
        )
        self.precise_cut_check.pack(anchor="w", pady=(4, 2))
        Tooltip(
            self.precise_cut_check,
            "설정한 시간에 정확히 맞춰 자릅니다.\n\n"
            "• 끄면(기본): 아주 빠르지만, 시작점이 근처 장면 경계로 "
            "조금 앞당겨질 수 있어요.\n"
            "• 켜면: 프레임 단위로 정확합니다. 다만 영상을 다시 인코딩하므로 "
            "시간이 조금 더 걸려요(화질은 거의 그대로).",
        )

        self.subtitle_extract_var = ctk.BooleanVar(value=False)
        self.subtitle_extract_check = ctk.CTkCheckBox(
            ext, text="자막 포함", variable=self.subtitle_extract_var,
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
        )
        self.subtitle_extract_check.pack(anchor="w", pady=(2, 2))
        Tooltip(
            self.subtitle_extract_check,
            "편집 탭에서 만든 자막을 영상에 입혀서 추출합니다.\n\n"
            "• 켜면: 자막이 화면에 박힌 결과물로 잘립니다. 자막을 입히려면 "
            "구간마다 인코딩이 필요해 시간이 조금 더 걸려요.\n"
            "• 끄면(기본): 자막 없이 잘립니다.",
        )

        # Output folder, mirrored here so the 추출 목록 save path is obvious
        # without looking at the (hidden-on-this-tab) footer.
        ext_out_box, self.extract_output_change_btn, self.extract_output_label = \
            self._build_output_box(ext)
        ext_out_box.pack(fill="x", pady=(6, 4))

        # Cut the whole extract list into individual files, right here (no need to
        # switch to the '구간 추출' tab). Disabled while the list is empty.
        self.extract_export_btn = ctk.CTkButton(
            ext, text="추출 목록 내보내기", height=38, state="disabled",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            command=self._on_extract_export_click,
        )
        self.extract_export_btn.pack(fill="x", pady=(2, 2))
        # Shown in place of the export button while a job runs.
        self.extract_cancel_btn = ctk.CTkButton(
            ext, text="취소", height=38, fg_color="#a3331d", hover_color="#7d2615",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            command=self._on_extract_cancel_click,
        )
        self.extract_status = ctk.CTkLabel(
            ext, text="", anchor="w",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
        )
        self.extract_status.pack(fill="x")
        self.extract_progress = ctk.CTkProgressBar(ext)
        self.extract_progress.set(0)
        self._extract_progress_visible = False

        self.on_export: Optional[Callable[[], None]] = None
        self.on_extract_export: Optional[Callable[[], None]] = None
        self.on_extract_cancel: Optional[Callable[[], None]] = None
        self.on_extract_rename: Optional[Callable[[str, str], None]] = None
        self.on_extract_delete: Optional[Callable[[str], None]] = None
        self.on_change_output: Optional[Callable[[], None]] = None
        self.on_open_output: Optional[Callable[[], None]] = None
        self.on_save_to_source_toggle: Optional[Callable[[bool], None]] = None

    def _build_output_box(self, parent):
        """Build a save-location box (checkbox + label + 변경/열기). Returns
        (box, change_btn, label) so the caller can wire/sync state. The two
        instances (footer + 추출 목록 tab) share save_to_source_var and callbacks."""
        def F(bold=False):
            return ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL,
                               weight="bold" if bold else "normal")
        box = ctk.CTkFrame(parent, fg_color="transparent")
        ctk.CTkCheckBox(
            box, text="원본 영상과 같은 폴더에 저장", variable=self.save_to_source_var,
            font=F(), command=self._on_save_to_source_click,
        ).pack(anchor="w", pady=(0, 6))
        row = ctk.CTkFrame(box, fg_color="transparent")
        row.pack(fill="x")
        ctk.CTkLabel(row, text="저장 위치", font=F(True)).pack(side="left")
        change = ctk.CTkButton(row, text="변경", width=64, height=30, font=F(),
                               command=self._on_change_output_click)
        change.pack(side="right")
        ctk.CTkButton(row, text="열기", width=64, height=30, font=F(),
                      command=self._on_open_output_click).pack(side="right", padx=(0, 6))
        label = ctk.CTkLabel(row, text="", font=F(), anchor="w")
        label.pack(side="left", fill="x", expand=True, padx=(8, 8))
        return box, change, label

    def set_summary(self, clip_count: int, total_ms: int) -> None:
        from ui.utils import format_ms_short
        if clip_count <= 0:
            self.summary_label.configure(text="영상을 불러오세요.")
        else:
            self.summary_label.configure(
                text=f"클립 {clip_count}개 · 총 {format_ms_short(total_ms)}")

    # --- extract list mirror (in the 추출 목록 tab) ---
    def set_extract_list(self, rows: list) -> None:
        n = len(rows)
        self.list_header.configure(text=f"추출 목록 ({n}개)")
        self.set_extract_export_enabled(n > 0)
        self._editing_row = None
        for w in self._row_widgets:
            w.destroy()
        self._row_widgets = []
        if not rows:
            lbl = ctk.CTkLabel(
                self.extract_list,
                text="(아직 없음 — 클립 우클릭 → '추출 목록에 추가')",
                font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
                text_color="#888", anchor="w",
            )
            lbl.pack(fill="x", padx=4, pady=4)
            self._row_widgets.append(lbl)
        else:
            for r in rows:
                row = ExtractRow(
                    self.extract_list, seg_id=r["id"], title=r["title"],
                    range_text=r["range"],
                    on_rename=self._on_row_rename,
                    on_delete=self._on_row_delete,
                    on_edit_begin=self._on_row_edit_begin,
                )
                row.pack(fill="x", padx=2, pady=2)
                self._row_widgets.append(row)
        if self._prev_count is not None and n > self._prev_count:
            self._flash_header()
        self._prev_count = n

    def _on_row_edit_begin(self, row: ExtractRow) -> None:
        # Only one row edits at a time: cancel any previous in-progress rename.
        if self._editing_row is not None and self._editing_row is not row:
            try:
                self._editing_row.exit_edit()
            except Exception:
                pass
        self._editing_row = row

    def _on_row_rename(self, seg_id: str, new_title: str) -> None:
        self._editing_row = None
        if self.on_extract_rename is not None:
            self.on_extract_rename(seg_id, new_title)

    def _on_row_delete(self, seg_id: str) -> None:
        if self.on_extract_delete is not None:
            self.on_extract_delete(seg_id)

    def _flash_header(self) -> None:
        if self._flash_after is not None:
            try:
                self.after_cancel(self._flash_after)
            except Exception:
                pass
        self.list_header.configure(fg_color="#2d8a3e", corner_radius=6, text_color="#fff")
        self._flash_after = self.after(900, self._unflash_header)

    def _unflash_header(self) -> None:
        self._flash_after = None
        try:
            self.list_header.configure(fg_color="transparent", text_color=("gray10", "gray90"))
        except Exception:
            pass

    # --- extract list self-export (cut into individual files) ---
    def is_precise_cut(self) -> bool:
        return bool(self.precise_cut_var.get())

    def is_subtitle_extract(self) -> bool:
        return bool(self.subtitle_extract_var.get())

    def set_extract_export_enabled(self, enabled: bool) -> None:
        self.extract_export_btn.configure(state="normal" if enabled else "disabled")

    def set_extract_busy(self, busy: bool) -> None:
        """While a job runs: swap the export button for a 취소 button and lock the
        options so they can't change mid-export."""
        state = "disabled" if busy else "normal"
        self.precise_cut_check.configure(state=state)
        self.subtitle_extract_check.configure(state=state)
        if busy:
            self.extract_export_btn.pack_forget()
            self.extract_cancel_btn.pack(fill="x", pady=(2, 2), before=self.extract_status)
        else:
            self.extract_cancel_btn.pack_forget()
            self.extract_export_btn.pack(fill="x", pady=(2, 2), before=self.extract_status)

    def _on_extract_cancel_click(self) -> None:
        if self.on_extract_cancel is not None:
            self.on_extract_cancel()
        self._defocus()

    def show_extract_encoding(self, frac: float, label: str = "자막 굽는 중") -> None:
        if not self._extract_progress_visible:
            self.extract_progress.pack(fill="x", pady=(4, 0))
            self._extract_progress_visible = True
        self.extract_progress.set(max(0.0, min(1.0, frac)))
        self.extract_status.configure(text=f"{label}… {int(round(frac * 100))}%")

    def show_cut_progress(self, done: int, total: int) -> None:
        if not self._extract_progress_visible:
            self.extract_progress.pack(fill="x", pady=(4, 0))
            self._extract_progress_visible = True
        self.extract_progress.set(done / total if total else 0)
        self.extract_status.configure(text=f"자르는 중: {done} / {total}")

    def show_cut_idle(self, message: str = "") -> None:
        self.extract_status.configure(text=message)
        self.extract_progress.set(0)
        if self._extract_progress_visible:
            self.extract_progress.pack_forget()
            self._extract_progress_visible = False

    def _on_extract_export_click(self) -> None:
        if self.on_extract_export is not None:
            self.on_extract_export()
        self._defocus()

    # --- output / export ---
    def set_output_state(self, save_to_source: bool, path_text: str) -> None:
        self.save_to_source_var.set(save_to_source)
        for lbl in (self.output_label, self.extract_output_label):
            lbl.configure(text=path_text)
        state = "disabled" if save_to_source else "normal"
        for btn in (self.output_change_btn, self.extract_output_change_btn):
            btn.configure(state=state)

    def set_export_enabled(self, enabled: bool) -> None:
        self.export_btn.configure(state="normal" if enabled else "disabled")

    def show_busy(self, message: str) -> None:
        self.status_label.configure(text=message)
        if not self._progress_visible:
            self.progress.configure(mode="determinate")
            self.progress.set(0)
            self.progress.pack(fill="x", pady=(6, 0))
            self._progress_visible = True

    def set_progress(self, frac: float, elapsed: float, eta: float) -> None:
        if not self._progress_visible:
            return
        self.progress.set(max(0.0, min(1.0, frac)))
        pct = int(round(frac * 100))
        self.status_label.configure(
            text=f"{pct}%   ·   경과 {_fmt_dur(elapsed)}   ·   남은 시간 {_fmt_dur(eta)}")

    def show_idle(self, message: str = "") -> None:
        self.status_label.configure(text=message)
        if self._progress_visible:
            self.progress.pack_forget()
            self._progress_visible = False

    def _on_tab_change(self) -> None:
        # The 추출 목록 tab has its own export button + save-location, so hide the
        # bottom "전체 내보내기" footer there to avoid confusion about paths.
        if self.tabs.get() == "추출 목록":
            self.footer.pack_forget()
        else:
            self.footer.pack(side="bottom", fill="x", padx=8, pady=(4, 12))

    def _on_export_click(self) -> None:
        if self.on_export is not None:
            self.on_export()
        self._defocus()

    def _on_change_output_click(self) -> None:
        if self.on_change_output is not None:
            self.on_change_output()
        self._defocus()

    def _on_open_output_click(self) -> None:
        if self.on_open_output is not None:
            self.on_open_output()
        self._defocus()

    def _on_save_to_source_click(self) -> None:
        if self.on_save_to_source_toggle is not None:
            self.on_save_to_source_toggle(bool(self.save_to_source_var.get()))
        self._defocus()

    def _defocus(self) -> None:
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass
