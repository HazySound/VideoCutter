"""Subtitle authoring panel (the '자막' sub-tab).

Top (fixed): add button + cue list. Below: the per-cue editor, shown only while
a cue is selected (so a long list never pushes the controls around).

Rich text: drag-select characters and change size/color/weight to style just
those characters (override, top priority). Changing a control with NO selection
applies to the cue's base ("box") style (lower priority). "전체 자막에 일괄 적용"
copies the cue's base to every cue.
"""
import tkinter as tk
import tkinter.font as tkfont
from typing import Callable, Optional

import customtkinter as ctk
from tkinter import colorchooser

from config import FONT_FAMILY, FONT_SIZE_NORMAL
from ui.font_picker import FontPicker
from ui.utils import format_ms, format_ms_short

TAG_PREFIX = "vcstyle_"
EDITOR_FONT_PX = 16

# Responsive layout: switch to a 2-column [list | editor] layout once the panel
# is wide enough; drop back to 1 column below the off threshold (hysteresis).
TWO_COL_ON = 560
TWO_COL_OFF = 520
LIST_COL_W = 230


class SubtitlePanel(ctk.CTkFrame):
    def __init__(self, master, **kwargs):
        super().__init__(master, fg_color="transparent", **kwargs)

        self.on_add = None
        self.on_seek = None
        self.on_delete = None
        self.on_grab = None
        self.on_nudge = None
        self.on_set_start_end = None
        self.on_set_duration = None
        self.on_runs_changed: Optional[Callable[[str, object], None]] = None
        self.on_base_text_style: Optional[Callable[[dict], None]] = None
        self.on_box_style: Optional[Callable[[dict], None]] = None
        self.on_box_opacity: Optional[Callable[[int], None]] = None  # live, no-delay
        self.on_bulk_apply = None
        self.on_export_ass = None

        self._selected_id: Optional[str] = None
        self._row_widgets = {}   # row_key -> frame (a cue may have several rows)
        self._row_cue = {}       # row_key -> cue id
        self._suspend = False
        self._text_after = None
        self._op_after = None
        self._ol_after = None
        self._last_sel = None
        self._style_tags = {}
        self._tag_style = {}
        self._text_color = "#FFFFFF"
        self._box_color = "#000000"
        self._outline_color = "#000000"
        self._bold = False

        def F(size=FONT_SIZE_NORMAL, bold=False):
            return ctk.CTkFont(family=FONT_FAMILY, size=size,
                               weight="bold" if bold else "normal")
        self._F = F

        # --- list column: add + cue list (left in 2-col, top in 1-col) ---
        self.list_col = ctk.CTkFrame(self, fg_color="transparent")
        self.add_btn = ctk.CTkButton(self.list_col, text="＋ 현재 위치에 자막 추가", height=36,
                                     font=F(bold=True), command=lambda: self._fire(self.on_add))
        self.add_btn.pack(fill="x", pady=(0, 6))
        hdr = ctk.CTkFrame(self.list_col, fg_color="transparent")
        hdr.pack(fill="x")
        self.list_header = ctk.CTkLabel(hdr, text="자막 목록 (0개)", anchor="w", font=F(bold=True))
        self.list_header.pack(side="left", fill="x", expand=True)
        # Saves the WHOLE list to .ass (not selection-based). Disabled when empty.
        self.save_ass_btn = ctk.CTkButton(hdr, text="자막 파일로 저장", width=120, height=26,
                                          font=F(), fg_color="#666", hover_color="#555",
                                          state="disabled",
                                          command=lambda: self._fire(self.on_export_ass))
        self.save_ass_btn.pack(side="right")
        self.list_frame = ctk.CTkScrollableFrame(self.list_col, fg_color=("gray85", "gray17"), height=150)
        self.list_frame.pack(fill="both", expand=True, pady=(2, 8))

        # --- editor (shown only when a cue is selected) ---
        self.no_sel_hint = ctk.CTkLabel(self, text="자막을 추가하거나 목록에서 선택하면\n편집 패널이 열립니다",
                                        font=F(), text_color="#888", justify="center")
        self.editor = ctk.CTkScrollableFrame(self, fg_color="transparent")
        self._build_editor(self.editor, F)

        # responsive layout: 1 column (narrow) vs 2 columns (wide)
        self._two_col = False
        self._editor_shown = False
        self._relayout()
        self.bind("<Configure>", self._on_panel_configure)

    def _build_editor(self, body, F):
        ctk.CTkLabel(body, text="텍스트", anchor="w", font=F(bold=True)).pack(fill="x")
        self.text_box = tk.Text(body, height=3, wrap="word", relief="flat", exportselection=0,
                                bg="#2b2b2b", fg="#e6e6e6", insertbackground="#ffffff",
                                font=(FONT_FAMILY, EDITOR_FONT_PX), bd=6,
                                highlightthickness=1, highlightbackground="#444")
        self.text_box.pack(fill="x", pady=(2, 2))
        self.text_box.bind("<<Modified>>", self._on_text_modified)
        self.text_box.bind("<<Selection>>", self._on_sel_change)
        ctk.CTkLabel(body, text="글자를 드래그 선택 후 크기·색·굵기를 바꾸면 그 글자만 적용",
                     font=F(FONT_SIZE_NORMAL - 3), text_color="#777", anchor="w",
                     justify="left", wraplength=240).pack(fill="x")

        self.start_entry = self._time_row(body, "시작", "start", F)
        self.end_entry = self._time_row(body, "끝", "end", F)
        dr = ctk.CTkFrame(body, fg_color="transparent"); dr.pack(fill="x", pady=1)
        ctk.CTkLabel(dr, text="지속", width=34, font=F()).pack(side="left")
        ctk.CTkButton(dr, text="▶", width=28, font=F(),
                      command=lambda: self._nudge("end", 1)).pack(side="right")
        ctk.CTkButton(dr, text="◀", width=28, font=F(),
                      command=lambda: self._nudge("end", -1)).pack(side="right", padx=(0, 4))
        ctk.CTkLabel(dr, text="초", font=F()).pack(side="right", padx=(4, 6))
        self.dur_entry = ctk.CTkEntry(dr, width=80, font=F(), justify="center")
        self.dur_entry.pack(side="left", padx=(6, 0))
        self.dur_entry.bind("<Return>", lambda _e: self._commit_duration())
        self.dur_entry.bind("<FocusOut>", lambda _e: self._commit_duration())
        ctk.CTkLabel(body, text="💡 미리보기에서 자막을 드래그해 위치 조정",
                     font=F(FONT_SIZE_NORMAL - 2), text_color="#888", anchor="w").pack(fill="x", pady=(4, 0))

        ctk.CTkLabel(body, text="글자 스타일 (선택 글자 / 전체)", anchor="w",
                     font=F(bold=True)).pack(fill="x", pady=(12, 2))
        fontrow = ctk.CTkFrame(body, fg_color="transparent"); fontrow.pack(fill="x", pady=2)
        ctk.CTkLabel(fontrow, text="폰트", font=F()).pack(side="left")
        self.font_picker = FontPicker(
            fontrow, on_change=self._on_base_font,
            sample_provider=lambda: self.text_box.get("1.0", "end-1c"))
        self.font_picker.button.pack(side="left", fill="x", expand=True, padx=(8, 0))
        r1 = ctk.CTkFrame(body, fg_color="transparent"); r1.pack(fill="x", pady=2)
        ctk.CTkLabel(r1, text="크기", font=F()).pack(side="left")
        self.size_entry = ctk.CTkEntry(r1, width=46, font=F(), justify="center")
        self.size_entry.pack(side="left", padx=(4, 8))
        self.size_entry.bind("<Return>", lambda _e: self._apply_text_style())
        self.size_entry.bind("<FocusOut>", lambda _e: self._apply_text_style())
        self.bold_btn = ctk.CTkButton(r1, text="B", width=34,
                                      font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
                                      command=self._toggle_bold)
        self.bold_btn.pack(side="left", padx=(0, 6))
        self.color_btn = ctk.CTkButton(r1, text="가", width=40, font=F(bold=True),
                                       command=self._pick_text_color)
        self.color_btn.pack(side="left")

        br = ctk.CTkFrame(body, fg_color="transparent"); br.pack(fill="x", pady=(6, 2))
        self.apply_all_btn = ctk.CTkButton(br, text="전체 자막에 일괄 적용", height=30, font=F(),
                                           command=lambda: self._fire(self.on_bulk_apply))
        self.apply_all_btn.pack(side="left")
        self.clear_runs_btn = ctk.CTkButton(br, text="선택 글자 기본값", height=30, font=F(),
                                            fg_color="#666", hover_color="#555", command=self._clear_runs)
        self.clear_runs_btn.pack(side="right")

        ctk.CTkLabel(body, text="박스 스타일 (자막 단위)", anchor="w",
                     font=F(bold=True)).pack(fill="x", pady=(12, 2))
        r2 = ctk.CTkFrame(body, fg_color="transparent"); r2.pack(fill="x", pady=2)
        self.outline_sw = ctk.CTkSwitch(r2, text="테두리", width=44, font=F(), command=self._emit_box)
        self.outline_sw.pack(side="left")
        self.outline_color_btn = ctk.CTkButton(r2, text="색", width=40, font=F(),
                                               command=lambda: self._pick_box_color("outline_color"))
        self.outline_color_btn.pack(side="right")
        ctk.CTkLabel(r2, text="두께", font=F()).pack(side="left", padx=(8, 2))
        self.outline_w = ctk.CTkEntry(r2, width=36, font=F(), justify="center")
        self.outline_w.pack(side="left")
        self.outline_w.bind("<Return>", lambda _e: self._commit_outline())
        self.outline_w.bind("<FocusOut>", lambda _e: self._commit_outline())
        self.outline_slider = ctk.CTkSlider(r2, from_=0, to=10, number_of_steps=10,
                                            command=self._on_outline_slider)
        self.outline_slider.pack(side="left", fill="x", expand=True, padx=(6, 8))

        r3 = ctk.CTkFrame(body, fg_color="transparent"); r3.pack(fill="x", pady=2)
        self.box_sw = ctk.CTkSwitch(r3, text="배경", width=44, font=F(), command=self._emit_box)
        self.box_sw.pack(side="left")
        self.box_color_btn = ctk.CTkButton(r3, text="색", width=40, font=F(),
                                           command=lambda: self._pick_box_color("box_color"))
        self.box_color_btn.pack(side="right")
        ctk.CTkLabel(r3, text="투명도", font=F()).pack(side="left", padx=(8, 2))
        self.box_op = ctk.CTkEntry(r3, width=36, font=F(), justify="center")
        self.box_op.pack(side="left")
        self.box_op.bind("<Return>", lambda _e: self._commit_op())
        self.box_op.bind("<FocusOut>", lambda _e: self._commit_op())
        self.box_op_slider = ctk.CTkSlider(r3, from_=0, to=100, number_of_steps=100,
                                           command=self._on_op_slider)
        self.box_op_slider.pack(side="left", fill="x", expand=True, padx=(6, 8))

    # --- responsive layout (1 col when narrow, 2 cols when wide) ---
    def _show_editor(self, on):
        self._editor_shown = on
        self._relayout()

    def _on_panel_configure(self, e):
        # Hysteresis so the layout doesn't flip-flop right at the threshold.
        if self._two_col and e.width < TWO_COL_OFF:
            self._two_col = False
            self._relayout()
        elif not self._two_col and e.width >= TWO_COL_ON:
            self._two_col = True
            self._relayout()

    def _relayout(self):
        for w in (self.list_col, self.editor, self.no_sel_hint):
            w.grid_forget()
        slot = self.editor if self._editor_shown else self.no_sel_hint
        if self._two_col:
            # [ list | editor ] side by side
            self.grid_rowconfigure(0, weight=1)
            self.grid_rowconfigure(1, weight=0)
            self.grid_columnconfigure(0, weight=0, minsize=LIST_COL_W)
            self.grid_columnconfigure(1, weight=1)
            self.list_col.grid(row=0, column=0, sticky="nsew", padx=(0, 8))
            slot.grid(row=0, column=1, sticky="nsew")
        else:
            # [ list ] over [ editor ]
            self.grid_columnconfigure(0, weight=1)
            self.grid_columnconfigure(1, weight=0)
            self.grid_rowconfigure(0, weight=0)
            self.grid_rowconfigure(1, weight=1)
            self.list_col.grid(row=0, column=0, sticky="ew")
            slot.grid(row=1, column=0, sticky="nsew", pady=(2, 0))

    # --- helpers ---
    @staticmethod
    def _fire(cb):
        if cb is not None:
            cb()

    @staticmethod
    def _fire_arg(cb, arg):
        if cb is not None:
            cb(arg)

    def _defocus(self):
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    # --- cue list ---
    def set_cues(self, cues):
        # cues may contain several rows per cue (one per timeline piece when a cue
        # is scattered by reordering); count distinct cues for the header.
        n = len({c["id"] for c in cues})
        self.list_header.configure(text=f"자막 목록 ({n}개)")
        try:
            self.save_ass_btn.configure(state="normal" if cues else "disabled")
        except Exception:
            pass
        for w in self._row_widgets.values():
            w.destroy()
        self._row_widgets = {}
        self._row_cue = {}
        if not cues:
            lbl = ctk.CTkLabel(self.list_frame, text="(자막 없음)", text_color="#888", font=self._F())
            lbl.pack(fill="x", padx=6, pady=4)
            self._row_widgets["__empty__"] = lbl
            return
        for c in cues:
            self._make_row(c)
        if self._selected_id in self._row_cue.values():
            self._highlight(self._selected_id)

    def _make_row(self, c):
        cid = c["id"]
        rkey = c.get("row_key", cid)
        seek_ms = c.get("seek_ms")
        row = ctk.CTkFrame(self.list_frame, fg_color="transparent")
        row.pack(fill="x", padx=2, pady=1)
        preview = (c["text"] or "").replace("\n", " ")
        if len(preview) > 16:
            preview = preview[:16] + "…"
        rng = f"{format_ms_short(c['start_ms'])}→{format_ms_short(c['end_ms'])}"
        badge = "● " if c.get("individual") else ""
        part = c.get("part")  # e.g. "1/2" when a cue is split across the timeline
        tag = f" ({part})" if part else ""
        lbl = ctk.CTkLabel(row, text=f"{badge}{rng}{tag}  {preview}", anchor="w",
                           text_color=("#5aa0e0" if c.get("individual") else ("gray10", "gray90")),
                           font=self._F())
        lbl.pack(side="left", fill="x", expand=True)
        lbl.bind("<Button-1>", lambda _e, i=cid, s=seek_ms: self._on_row_click(i, s))
        src_s, src_e = c.get("src_start"), c.get("src_end")
        delbtn = ctk.CTkButton(row, text="✕", width=26, height=24, fg_color="#933",
                               hover_color="#a44",
                               command=lambda i=cid, a=src_s, b=src_e: self._fire_del(i, a, b))
        delbtn.pack(side="right")
        self._row_widgets[rkey] = row
        self._row_cue[rkey] = cid

    def _fire_del(self, cid, src_s, src_e):
        if self.on_delete is not None:
            self.on_delete(cid, src_s, src_e)

    def _on_row_click(self, cid, seek_ms=None):
        self._selected_id = cid
        self._highlight(cid)
        if self.on_seek is not None:
            self.on_seek(cid, seek_ms)

    def _highlight(self, cid):
        for k, row in self._row_widgets.items():
            on = self._row_cue.get(k) == cid
            row.configure(fg_color=("#cfe3f5", "#234") if on else "transparent")

    def set_selected(self, cid):
        self._selected_id = cid
        if cid is None:
            self._show_editor(False)
        else:
            self._highlight(cid)

    # --- timing ---
    def _time_row(self, parent, label, which, F):
        r = ctk.CTkFrame(parent, fg_color="transparent")
        r.pack(fill="x", pady=1)
        ctk.CTkLabel(r, text=label, width=34, font=F()).pack(side="left")
        ctk.CTkButton(r, text="▶", width=28, font=F(),
                      command=lambda: self._nudge(which, 1)).pack(side="right")
        ctk.CTkButton(r, text="◀", width=28, font=F(),
                      command=lambda: self._nudge(which, -1)).pack(side="right", padx=(0, 4))
        ctk.CTkButton(r, text="현재", width=44, font=F(),
                      command=lambda: self._grab(which)).pack(side="right", padx=(0, 4))
        entry = ctk.CTkEntry(r, font=F(), justify="center")
        entry.pack(side="left", fill="x", expand=True, padx=(6, 6))
        entry.bind("<Return>", lambda _e: self._commit_times())
        entry.bind("<FocusOut>", lambda _e: self._commit_times())
        return entry

    def set_times(self, start_ms, end_ms):
        for e in (self.start_entry, self.end_entry, self.dur_entry):
            e.delete(0, "end")
        self.start_entry.insert(0, format_ms(start_ms))
        self.end_entry.insert(0, format_ms(end_ms))
        self.dur_entry.insert(0, f"{max(0, end_ms - start_ms) / 1000:.3f}")

    def _commit_times(self):
        if self._selected_id and self.on_set_start_end:
            self.on_set_start_end(self._selected_id,
                                  self.start_entry.get().strip(), self.end_entry.get().strip())

    def _commit_duration(self):
        if self._selected_id and self.on_set_duration:
            self.on_set_duration(self._selected_id, self.dur_entry.get().strip())

    def _grab(self, which):
        if self._selected_id and self.on_grab:
            self.on_grab(self._selected_id, which)

    def _nudge(self, which, frames):
        if self._selected_id and self.on_nudge:
            self.on_nudge(self._selected_id, which, frames)

    # --- rich text ---
    def set_content(self, text, spans, base_style):
        self._show_editor(True)
        self._suspend = True
        self.text_box.delete("1.0", "end")
        self._style_tags = {}
        self._tag_style = {}
        self._last_sel = None
        if spans:
            for sp in spans:
                t = sp.get("text", "")
                st = sp.get("style")
                start = self.text_box.index("end-1c")
                self.text_box.insert("end", t)
                if st:
                    tag = self._tag_for(st.get("font_size", base_style.get("font_size", 36)),
                                        st.get("color", base_style.get("color", "#FFFFFF")),
                                        st.get("bold", base_style.get("bold", False)))
                    self.text_box.tag_add(tag, start, self.text_box.index("end-1c"))
        else:
            self.text_box.insert("1.0", text or "")
        self.text_box.edit_modified(False)
        self._set_text_controls(base_style)
        self._set_box_controls(base_style)
        self._suspend = False

    def _set_text_controls(self, style):
        self.size_entry.delete(0, "end"); self.size_entry.insert(0, str(style.get("font_size", 36)))
        self.font_picker.set_current(style.get("font_family", FONT_FAMILY))
        self._bold = bool(style.get("bold"))
        self._paint_bold()
        self._text_color = style.get("color", "#FFFFFF")
        self._paint(self.color_btn, self._text_color)

    def _set_box_controls(self, style):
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

    def get_text_style(self):
        try:
            size = max(8, int(float(self.size_entry.get().strip())))
        except (ValueError, TypeError):
            size = 36
        return {"font_size": size, "bold": self._bold, "color": self._text_color}

    def set_size_value(self, size):
        """Reflect a size change made by dragging the preview's resize handle."""
        self._suspend = True
        self.size_entry.delete(0, "end")
        self.size_entry.insert(0, str(int(size)))
        self._suspend = False

    def _toggle_bold(self):
        self._bold = not self._bold
        self._paint_bold()
        self._apply_text_style()

    def _on_base_font(self, family):
        # Font is a cue-level (base) property — applies to the whole subtitle.
        if self._suspend or self.on_base_text_style is None:
            return
        self.on_base_text_style({"font_family": family})

    def _paint_bold(self):
        on = self._bold
        try:
            self.bold_btn.configure(fg_color="#3b6fb5" if on else "#444",
                                    hover_color="#3b6fb5" if on else "#555")
        except Exception:
            pass

    def _tag_for(self, size, color, bold):
        key = (int(size), color, bool(bold))
        if key in self._style_tags:
            return self._style_tags[key]
        name = f"{TAG_PREFIX}{len(self._style_tags)}"
        f = tkfont.Font(family=FONT_FAMILY, size=EDITOR_FONT_PX, weight="bold" if bold else "normal")
        self.text_box.tag_configure(name, font=f, foreground=color)
        self._style_tags[key] = name
        self._tag_style[name] = {"font_size": int(size), "color": color, "bold": bool(bold)}
        return name

    def _on_sel_change(self, _e=None):
        try:
            a, b = self.text_box.index("sel.first"), self.text_box.index("sel.last")
            self._last_sel = (a, b) if self.text_box.compare(a, "<", b) else None
        except tk.TclError:
            self._last_sel = None

    def _apply_text_style(self):
        if self._suspend:
            return
        st = self.get_text_style()
        if self._last_sel is not None:  # drag selection -> per-character override
            a, b = self._last_sel
            for t in list(self._tag_style):
                self.text_box.tag_remove(t, a, b)
            self.text_box.tag_add(self._tag_for(st["font_size"], st["color"], st["bold"]), a, b)
            self._emit_runs()
        elif self.on_base_text_style is not None:  # no selection -> cue base style
            self.on_base_text_style(st)

    def _clear_runs(self):
        a, b = self._last_sel if self._last_sel is not None else ("1.0", "end-1c")
        for t in list(self._tag_style):
            self.text_box.tag_remove(t, a, b)
        self._emit_runs()

    def _pick_text_color(self):
        res = colorchooser.askcolor(color=self._text_color, parent=self.winfo_toplevel())
        if res and res[1]:
            self._text_color = res[1].upper()
            self._paint(self.color_btn, self._text_color)
            self._apply_text_style()

    def _on_text_modified(self, _e=None):
        if self._suspend:
            self.text_box.edit_modified(False)
            return
        self.text_box.edit_modified(False)
        if self._text_after is not None:
            try:
                self.after_cancel(self._text_after)
            except Exception:
                pass
        self._text_after = self.after(250, self._emit_runs)

    def _emit_runs(self):
        self._text_after = None
        if self._selected_id is None or self.on_runs_changed is None:
            return
        text, spans = self._serialize()
        self.on_runs_changed(text, spans)

    def _serialize(self):
        text = self.text_box.get("1.0", "end-1c")
        spans = []
        prev = -1
        buf = ""
        for i, ch in enumerate(text):
            ti = self.text_box.index(f"1.0+{i}c")
            tags = [t for t in self.text_box.tag_names(ti) if t.startswith(TAG_PREFIX)]
            style = self._tag_style.get(tags[0]) if tags else None
            if style == prev:
                buf += ch
            else:
                if buf:
                    spans.append({"text": buf, "style": prev})
                buf, prev = ch, style
        if buf:
            spans.append({"text": buf, "style": prev})
        if all(s["style"] is None for s in spans):
            spans = None
        return text, spans

    # --- box style (per-cue) ---
    def _emit_box(self):
        if self._suspend or self.on_box_style is None:
            return

        def _int(entry, default):
            try:
                return max(0, int(float(entry.get().strip())))
            except (ValueError, TypeError):
                return default
        self.on_box_style({
            "outline_width": _int(self.outline_w, 0) if self.outline_sw.get() else 0,
            "outline_color": self._outline_color,
            "box": bool(self.box_sw.get()),
            "box_color": self._box_color,
            "box_opacity": min(100, _int(self.box_op, 60)),
        })

    def _on_op_slider(self, val):
        if self._suspend:
            return
        v = int(round(val))
        self.box_op.delete(0, "end"); self.box_op.insert(0, str(v))
        if self.on_box_opacity is not None:
            self.on_box_opacity(v)  # instant: just retunes the box window's alpha
        # Persist (disk + full model) once the drag settles, not every tick.
        if self._op_after is not None:
            try:
                self.after_cancel(self._op_after)
            except Exception:
                pass
        self._op_after = self.after(250, self._emit_box)

    def _commit_op(self):
        try:
            v = max(0, min(100, int(float(self.box_op.get().strip()))))
        except (ValueError, TypeError):
            v = 60
        self.box_op.delete(0, "end"); self.box_op.insert(0, str(v))
        self.box_op_slider.set(v)
        self._emit_box()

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
        self._ol_after = self.after(80, self._emit_box)  # re-renders text stroke

    def _commit_outline(self):
        try:
            v = max(0, min(10, int(float(self.outline_w.get().strip()))))
        except (ValueError, TypeError):
            v = 0
        self.outline_w.delete(0, "end"); self.outline_w.insert(0, str(v))
        self.outline_slider.set(v)
        self._emit_box()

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
            self._emit_box()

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
