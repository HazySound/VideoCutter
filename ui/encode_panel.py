"""Encode-tab panel: import an external subtitle file, restyle it (font/size/
bold/color/box/outline) as a single global style, preview, and burn it over the
whole video. No text/timing editing — that's the edit tab's job. Kept separate
from SubtitlePanel so the edit tab is never affected.
"""
from typing import Callable, Optional

import customtkinter as ctk
from tkinter import colorchooser

from config import FONT_FAMILY, FONT_SIZE_NORMAL, FONT_SIZE_TITLE
from ui.font_picker import FontPicker


def _fmt_dur(sec: float) -> str:
    sec = max(0, int(round(sec)))
    m, s = divmod(sec, 60)
    if m >= 60:
        h, m = divmod(m, 60)
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


class EncodePanel(ctk.CTkFrame):
    def __init__(self, master, **kwargs):
        super().__init__(master, corner_radius=8, **kwargs)

        # callbacks (wired by the app)
        self.on_import: Optional[Callable[[], None]] = None
        self.on_seek: Optional[Callable[[str], None]] = None
        self.on_style_change: Optional[Callable[[dict], None]] = None  # global style
        self.on_box_opacity: Optional[Callable[[int], None]] = None    # live alpha
        self.on_export: Optional[Callable[[], None]] = None
        self.on_change_output: Optional[Callable[[], None]] = None
        self.on_open_output: Optional[Callable[[], None]] = None
        self.on_save_to_source_toggle: Optional[Callable[[bool], None]] = None
        # library callbacks
        self.on_lib_add_manual: Optional[Callable[[], None]] = None
        self.on_lib_load_edit: Optional[Callable[[str], None]] = None
        self.on_lib_load_extract: Optional[Callable[[str], None]] = None
        self.on_lib_open_folder: Optional[Callable[[str], None]] = None
        self.on_lib_remove: Optional[Callable[[str], None]] = None

        # style state
        self._bold = False
        self._text_color = "#FFFFFF"
        self._box_color = "#000000"
        self._outline_color = "#000000"
        self._selected_id = None
        self._suspend = False
        self._op_after = None
        self._ol_after = None
        self._progress_visible = False

        def F(size=FONT_SIZE_NORMAL, bold=False):
            return ctk.CTkFont(family=FONT_FAMILY, size=size,
                               weight="bold" if bold else "normal")
        self._F = F

        self.header = ctk.CTkLabel(
            self, text="인코딩 · 자막 입히기", font=F(FONT_SIZE_TITLE, bold=True))
        self.header.pack(pady=(12, 2))
        self.summary_label = ctk.CTkLabel(
            self, text="영상을 불러오세요.", font=F(), text_color="#aaa")
        self.summary_label.pack(pady=(0, 4))

        # Two sub-tabs: subtitle authoring vs the encoded-results library.
        self.tabs = ctk.CTkTabview(self)
        self.tabs.pack(fill="both", expand=True, padx=4, pady=(2, 4))
        self.tabs.add("자막 작업")
        self.tabs.add("내보낸 영상")
        work = self.tabs.tab("자막 작업")
        self._lib_rows = []
        self._build_footer(F, work)   # bottom-pinned export footer
        self._build_body(F, work)     # import + list + style
        self._build_library(F, self.tabs.tab("내보낸 영상"))

    # ---------------------------------------------------------------- footer
    def _build_footer(self, F, parent):
        footer = ctk.CTkFrame(parent, fg_color="transparent")
        footer.pack(side="bottom", fill="x", padx=8, pady=(4, 12))

        out_box = ctk.CTkFrame(footer, fg_color="transparent")
        out_box.pack(fill="x", pady=(0, 8))
        self.save_to_source_var = ctk.BooleanVar(value=False)
        self.save_to_source_check = ctk.CTkCheckBox(
            out_box, text="원본 영상과 같은 폴더에 저장", variable=self.save_to_source_var,
            font=F(), command=self._on_save_to_source_click)
        self.save_to_source_check.pack(anchor="w", pady=(0, 6))

        out_row = ctk.CTkFrame(out_box, fg_color="transparent")
        out_row.pack(fill="x")
        ctk.CTkLabel(out_row, text="저장 위치", font=F(bold=True)).pack(side="left")
        self.output_change_btn = ctk.CTkButton(
            out_row, text="변경", width=64, height=30, font=F(),
            command=self._on_change_output_click)
        self.output_change_btn.pack(side="right")
        self.output_open_btn = ctk.CTkButton(
            out_row, text="열기", width=64, height=30, font=F(),
            command=self._on_open_output_click)
        self.output_open_btn.pack(side="right", padx=(0, 6))
        self.output_label = ctk.CTkLabel(out_row, text="", font=F(), anchor="w")
        self.output_label.pack(side="left", fill="x", expand=True, padx=(8, 8))

        self.export_btn = ctk.CTkButton(
            footer, text="자막 입혀 내보내기", font=F(bold=True), height=40,
            command=self._on_export_click)
        self.export_btn.pack(fill="x")
        self.status_label = ctk.CTkLabel(footer, text="", font=F(), anchor="w")
        self.status_label.pack(fill="x", pady=(8, 0))
        self.progress = ctk.CTkProgressBar(footer)
        self.progress.set(0)

    # ------------------------------------------------------------------ body
    def _build_body(self, F, parent):
        body = ctk.CTkScrollableFrame(parent, fg_color="transparent")
        body.pack(fill="both", expand=True, padx=6, pady=(2, 2))

        self.import_btn = ctk.CTkButton(
            body, text="📂 자막파일 불러오기 (.srt .smi .ass)", height=36, font=F(bold=True),
            command=lambda: self._fire(self.on_import))
        self.import_btn.pack(fill="x", pady=(0, 2))
        ctk.CTkLabel(body, text="영상을 불러오면 같은 이름의 자막을 자동으로 찾습니다.",
                     font=F(FONT_SIZE_NORMAL - 3), text_color="#777", anchor="w").pack(fill="x")

        self.list_header = ctk.CTkLabel(body, text="불러온 자막 없음", anchor="w", font=F())
        self.list_header.pack(fill="x", pady=(8, 6))

        ctk.CTkLabel(body, text="자막 스타일 (전체 공통)", anchor="w",
                     font=F(bold=True)).pack(fill="x", pady=(6, 2))
        fontrow = ctk.CTkFrame(body, fg_color="transparent"); fontrow.pack(fill="x", pady=2)
        ctk.CTkLabel(fontrow, text="폰트", font=F()).pack(side="left")
        self.font_picker = FontPicker(fontrow, on_change=lambda _f: self._emit_style())
        self.font_picker.button.pack(side="left", fill="x", expand=True, padx=(8, 0))

        r1 = ctk.CTkFrame(body, fg_color="transparent"); r1.pack(fill="x", pady=2)
        ctk.CTkLabel(r1, text="크기", font=F()).pack(side="left")
        self.size_entry = ctk.CTkEntry(r1, width=46, font=F(), justify="center")
        self.size_entry.pack(side="left", padx=(4, 8))
        self.size_entry.bind("<Return>", lambda _e: self._emit_style())
        self.size_entry.bind("<FocusOut>", lambda _e: self._emit_style())
        self.bold_btn = ctk.CTkButton(r1, text="B", width=34,
                                      font=F(bold=True), command=self._toggle_bold)
        self.bold_btn.pack(side="left", padx=(0, 6))
        self.color_btn = ctk.CTkButton(r1, text="가", width=40, font=F(bold=True),
                                       command=self._pick_text_color)
        self.color_btn.pack(side="left")

        r2 = ctk.CTkFrame(body, fg_color="transparent"); r2.pack(fill="x", pady=2)
        self.outline_sw = ctk.CTkSwitch(r2, text="테두리", width=44, font=F(), command=self._emit_style)
        self.outline_sw.pack(side="left")
        self.outline_color_btn = ctk.CTkButton(r2, text="색", width=40, font=F(),
                                               command=lambda: self._pick_box_color("outline_color"))
        self.outline_color_btn.pack(side="right")
        ctk.CTkLabel(r2, text="두께", font=F()).pack(side="left", padx=(8, 2))
        self.outline_w = ctk.CTkEntry(r2, width=36, font=F(), justify="center")
        self.outline_w.pack(side="left")
        self.outline_w.bind("<Return>", lambda _e: self._emit_style())
        self.outline_w.bind("<FocusOut>", lambda _e: self._emit_style())
        self.outline_slider = ctk.CTkSlider(r2, from_=0, to=10, number_of_steps=10,
                                            command=self._on_outline_slider)
        self.outline_slider.pack(side="left", fill="x", expand=True, padx=(6, 8))

        r3 = ctk.CTkFrame(body, fg_color="transparent"); r3.pack(fill="x", pady=2)
        self.box_sw = ctk.CTkSwitch(r3, text="배경", width=44, font=F(), command=self._emit_style)
        self.box_sw.pack(side="left")
        self.box_color_btn = ctk.CTkButton(r3, text="색", width=40, font=F(),
                                           command=lambda: self._pick_box_color("box_color"))
        self.box_color_btn.pack(side="right")
        ctk.CTkLabel(r3, text="투명도", font=F()).pack(side="left", padx=(8, 2))
        self.box_op = ctk.CTkEntry(r3, width=36, font=F(), justify="center")
        self.box_op.pack(side="left")
        self.box_op.bind("<Return>", lambda _e: self._emit_style())
        self.box_op.bind("<FocusOut>", lambda _e: self._emit_style())
        self.box_op_slider = ctk.CTkSlider(r3, from_=0, to=100, number_of_steps=100,
                                           command=self._on_op_slider)
        self.box_op_slider.pack(side="left", fill="x", expand=True, padx=(6, 8))

        # Volume boost (audio amplification), as a multiplier 1.0x–4.0x.
        ctk.CTkLabel(body, text="음량 증폭", anchor="w", font=F(bold=True)).pack(
            fill="x", pady=(12, 2))
        rv = ctk.CTkFrame(body, fg_color="transparent"); rv.pack(fill="x", pady=2)
        self.vol_entry = ctk.CTkEntry(rv, width=52, font=F(), justify="center")
        self.vol_entry.insert(0, "1.0")
        self.vol_entry.pack(side="left")
        self.vol_entry.bind("<Return>", lambda _e: self._commit_vol())
        self.vol_entry.bind("<FocusOut>", lambda _e: self._commit_vol())
        ctk.CTkLabel(rv, text="배 (1.0=원본, 2.0=2배 크게)", font=F(FONT_SIZE_NORMAL - 2),
                     text_color="#888").pack(side="left", padx=(4, 6))
        self.vol_slider = ctk.CTkSlider(rv, from_=1.0, to=4.0, number_of_steps=30,
                                        command=self._on_vol_slider)
        self.vol_slider.set(1.0)
        self.vol_slider.pack(side="left", fill="x", expand=True, padx=(2, 0))

    # --------------------------------------------------------------- library
    def _build_library(self, F, parent):
        self.lib_add_btn = ctk.CTkButton(
            parent, text="＋ 영상 수동 추가", height=34, font=F(bold=True),
            command=lambda: self._fire(self.on_lib_add_manual))
        self.lib_add_btn.pack(fill="x", padx=4, pady=(4, 4))
        ctk.CTkLabel(
            parent, text="인코딩 결과 + 직접 추가한 영상 목록. 편집·자르기 탭으로 불러올 수 있어요.",
            font=F(FONT_SIZE_NORMAL - 2), text_color="#888", anchor="w",
            justify="left", wraplength=300).pack(fill="x", padx=4, pady=(0, 6))
        self.lib_frame = ctk.CTkScrollableFrame(parent, fg_color=("gray85", "gray17"))
        self.lib_frame.pack(fill="both", expand=True, padx=4, pady=(0, 4))

    def set_library(self, entries) -> None:
        """entries: [{id, title, exists(bool), info(str)}], newest first."""
        for w in self._lib_rows:
            w.destroy()
        self._lib_rows = []
        try:
            self.tabs.tab("내보낸 영상")  # ensure built
        except Exception:
            return
        if not entries:
            lbl = ctk.CTkLabel(self.lib_frame, text="(아직 내보낸 영상이 없습니다)",
                               text_color="#888", font=self._F())
            lbl.pack(fill="x", padx=6, pady=6)
            self._lib_rows.append(lbl)
            return
        for e in entries:
            self._make_lib_row(e)

    def _make_lib_row(self, e) -> None:
        eid = e["id"]
        ok = e.get("exists", True)
        row = ctk.CTkFrame(self.lib_frame, fg_color=("gray80", "gray22"), corner_radius=6)
        row.pack(fill="x", padx=2, pady=3)
        top = ctk.CTkFrame(row, fg_color="transparent"); top.pack(fill="x", padx=6, pady=(4, 0))
        title = e.get("title", "")
        if not ok:
            title = "⚠ " + title + "  (파일 없음)"
        ctk.CTkLabel(top, text=title, anchor="w",
                     text_color=("gray10", "gray90") if ok else "#e06a63",
                     font=self._F(bold=True)).pack(side="left", fill="x", expand=True)
        ctk.CTkButton(top, text="✕", width=26, height=24, fg_color="#933",
                      hover_color="#a44", font=self._F(),
                      command=lambda i=eid: self._fire_arg(self.on_lib_remove, i)).pack(side="right")
        info = e.get("info", "")
        if info:
            ctk.CTkLabel(row, text=info, anchor="w", text_color="#888",
                         font=self._F(FONT_SIZE_NORMAL - 3)).pack(fill="x", padx=6)
        btns = ctk.CTkFrame(row, fg_color="transparent"); btns.pack(fill="x", padx=6, pady=(2, 6))
        ctk.CTkButton(btns, text="편집 탭으로", height=26, font=self._F(),
                      state="normal" if ok else "disabled",
                      command=lambda i=eid: self._fire_arg(self.on_lib_load_edit, i)).pack(side="left", padx=(0, 4))
        ctk.CTkButton(btns, text="자르기 탭으로", height=26, font=self._F(),
                      state="normal" if ok else "disabled",
                      command=lambda i=eid: self._fire_arg(self.on_lib_load_extract, i)).pack(side="left")
        ctk.CTkButton(btns, text="폴더", width=50, height=26, font=self._F(),
                      fg_color="#666", hover_color="#555",
                      command=lambda i=eid: self._fire_arg(self.on_lib_open_folder, i)).pack(side="right")
        self._lib_rows.append(row)

    # ------------------------------------------------------------- list / api
    def set_summary(self, cue_count: int) -> None:
        if cue_count <= 0:
            self.summary_label.configure(text="자막파일을 불러오면 영상에 입힐 수 있습니다.")
        else:
            self.summary_label.configure(text=f"자막 {cue_count}개")

    def set_cues(self, cues) -> None:
        n = len(cues)
        self.list_header.configure(text=f"불러온 자막: {n}개" if n else "불러온 자막 없음")

    def set_style(self, style: dict) -> None:
        """Reflect the track's global style onto the controls (no callback)."""
        self._suspend = True
        self.size_entry.delete(0, "end"); self.size_entry.insert(0, str(style.get("font_size", 36)))
        self.font_picker.set_current(style.get("font_family", FONT_FAMILY))
        self._bold = bool(style.get("bold"))
        self._paint_bold()
        self._text_color = style.get("color", "#FFFFFF")
        self._paint(self.color_btn, self._text_color)

        ow = max(0, min(10, int(style.get("outline_width", 0))))
        (self.outline_sw.select if ow > 0 else self.outline_sw.deselect)()
        self.outline_w.delete(0, "end"); self.outline_w.insert(0, str(ow))
        self.outline_slider.set(ow)
        (self.box_sw.select if style.get("box") else self.box_sw.deselect)()
        op = max(0, min(100, int(style.get("box_opacity", 60))))
        self.box_op.delete(0, "end"); self.box_op.insert(0, str(op))
        self.box_op_slider.set(op)
        self._outline_color = style.get("outline_color", "#000000")
        self._box_color = style.get("box_color", "#000000")
        self._paint(self.outline_color_btn, self._outline_color)
        self._paint(self.box_color_btn, self._box_color)
        self._suspend = False

    def get_style(self) -> dict:
        def _int(entry, default, hi):
            try:
                return max(0, min(hi, int(float(entry.get().strip()))))
            except (ValueError, TypeError):
                return default
        size = max(8, _int(self.size_entry, 36, 300))
        return {
            "font_family": self.font_picker.current(),
            "font_size": size,
            "color": self._text_color,
            "bold": self._bold,
            "outline_width": _int(self.outline_w, 0, 10) if self.outline_sw.get() else 0,
            "outline_color": self._outline_color,
            "box": bool(self.box_sw.get()),
            "box_color": self._box_color,
            "box_opacity": _int(self.box_op, 60, 100),
        }

    # ----------------------------------------------------------------- volume
    def _on_vol_slider(self, val):
        v = round(float(val), 1)
        self.vol_entry.delete(0, "end")
        self.vol_entry.insert(0, f"{v:.1f}")

    def _commit_vol(self):
        v = self.get_volume()
        self.vol_slider.set(v)
        self.vol_entry.delete(0, "end")
        self.vol_entry.insert(0, f"{v:.1f}")

    def get_volume(self) -> float:
        try:
            return max(1.0, min(4.0, float(self.vol_entry.get().strip())))
        except (ValueError, TypeError):
            return 1.0

    # ------------------------------------------------------------- style emit
    def _emit_style(self):
        if self._suspend or self.on_style_change is None:
            return
        self.on_style_change(self.get_style())

    def _toggle_bold(self):
        self._bold = not self._bold
        self._paint_bold()
        self._emit_style()

    def _pick_text_color(self):
        res = colorchooser.askcolor(color=self._text_color, parent=self.winfo_toplevel())
        if res and res[1]:
            self._text_color = res[1].upper()
            self._paint(self.color_btn, self._text_color)
            self._emit_style()

    def _pick_box_color(self, key):
        cur = self._outline_color if key == "outline_color" else self._box_color
        res = colorchooser.askcolor(color=cur, parent=self.winfo_toplevel())
        if res and res[1]:
            val = res[1].upper()
            if key == "outline_color":
                self._outline_color = val
                self._paint(self.outline_color_btn, val)
            else:
                self._box_color = val
                self._paint(self.box_color_btn, val)
            self._emit_style()

    def _on_op_slider(self, val):
        if self._suspend:
            return
        v = int(round(val))
        self.box_op.delete(0, "end"); self.box_op.insert(0, str(v))
        if self.on_box_opacity is not None:
            self.on_box_opacity(v)  # instant alpha
        if self._op_after is not None:
            try:
                self.after_cancel(self._op_after)
            except Exception:
                pass
        self._op_after = self.after(250, self._emit_style)

    def _on_outline_slider(self, val):
        if self._suspend:
            return
        v = int(round(val))
        self.outline_w.delete(0, "end"); self.outline_w.insert(0, str(v))
        if self._ol_after is not None:
            try:
                self.after_cancel(self._ol_after)
            except Exception:
                pass
        self._ol_after = self.after(80, self._emit_style)

    # ---------------------------------------------------------------- output
    def set_output_state(self, save_to_source: bool, path_text: str) -> None:
        self.save_to_source_var.set(save_to_source)
        self.output_label.configure(text=path_text)
        self.output_change_btn.configure(state="disabled" if save_to_source else "normal")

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

    # ----------------------------------------------------------- small utils
    def _paint_bold(self):
        try:
            self.bold_btn.configure(fg_color="#3b6fb5" if self._bold else "#444",
                                    hover_color="#3b6fb5" if self._bold else "#555")
        except Exception:
            pass

    def _paint(self, btn, hex_color):
        try:
            btn.configure(fg_color=hex_color, text_color="#000" if self._is_light(hex_color) else "#fff")
        except Exception:
            pass

    @staticmethod
    def _is_light(hex_color):
        h = (hex_color or "#000000").lstrip("#")
        if len(h) != 6:
            return False
        r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
        return (r * 299 + g * 587 + b * 114) / 1000 > 140

    @staticmethod
    def _fire(cb):
        if cb is not None:
            cb()

    @staticmethod
    def _fire_arg(cb, arg):
        if cb is not None:
            cb(arg)

    def _on_export_click(self):
        self._fire(self.on_export); self._defocus()

    def _on_change_output_click(self):
        self._fire(self.on_change_output); self._defocus()

    def _on_open_output_click(self):
        self._fire(self.on_open_output); self._defocus()

    def _on_save_to_source_click(self):
        self._fire_arg(self.on_save_to_source_toggle, bool(self.save_to_source_var.get()))
        self._defocus()

    def _defocus(self):
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass
