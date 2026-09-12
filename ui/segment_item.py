import os
from typing import Callable, Optional

import customtkinter as ctk
from PIL import Image

from config import FONT_FAMILY, FONT_SIZE_NORMAL, FONT_SIZE_LARGE
from core.segment_store import Segment
from ui.utils import format_ms_short


THUMB_W = 128
THUMB_H = 72

DEFAULT_FG_COLOR = ("gray86", "gray17")
ACTIVE_FG_COLOR  = ("#3b82f6", "#1f6aa5")


class SegmentItem(ctk.CTkFrame):
    def __init__(
        self,
        master,
        segment: Segment,
        cut_count: int = 0,
        on_click: Optional[Callable[[str], None]] = None,
        on_check_toggle: Optional[Callable[[str, bool], None]] = None,
        on_rename: Optional[Callable[[str], None]] = None,
        on_delete: Optional[Callable[[str], None]] = None,
        on_edit_commit: Optional[Callable[[str, str], None]] = None,
        on_edit_end: Optional[Callable[[str], None]] = None,
        initially_checked: bool = False,
        initially_active: bool = False,
        **kwargs,
    ):
        super().__init__(master, corner_radius=8, fg_color=DEFAULT_FG_COLOR, **kwargs)
        self.segment = segment
        self.on_click = on_click
        self.on_check_toggle = on_check_toggle
        self.on_rename = on_rename
        self.on_delete = on_delete
        self.on_edit_commit = on_edit_commit
        self.on_edit_end = on_edit_end

        self._is_active = initially_active
        self.checkbox_var = ctk.BooleanVar(value=initially_checked)

        # Only the info column (weight=1) flexes; checkbox/thumb/actions keep
        # their requested size, so the action buttons never get clipped.
        self.grid_columnconfigure(0, weight=0)
        self.grid_columnconfigure(1, weight=0)
        self.grid_columnconfigure(2, weight=1)
        self.grid_columnconfigure(3, weight=0)

        left = ctk.CTkFrame(self, fg_color="transparent")
        left.grid(row=0, column=0, padx=(10, 4), pady=10)
        cb = ctk.CTkCheckBox(
            left, text="", variable=self.checkbox_var,
            width=22, height=22, command=self._on_check,
        )
        cb.pack()

        thumb_frame = ctk.CTkFrame(self, fg_color="#1a1a1a", width=THUMB_W, height=THUMB_H,
                                    corner_radius=4)
        thumb_frame.grid(row=0, column=1, padx=(4, 12), pady=10)
        thumb_frame.pack_propagate(False)
        self.thumb_label = ctk.CTkLabel(thumb_frame, text="", anchor="center")
        self.thumb_label.pack(fill="both", expand=True)
        self._load_thumbnail()

        info = ctk.CTkFrame(self, fg_color="transparent")
        info.grid(row=0, column=2, sticky="ew", padx=(0, 8), pady=10)

        self.title_label = ctk.CTkLabel(
            info,
            text=segment.title,
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_LARGE, weight="bold"),
            anchor="w",
        )
        self.title_label.pack(fill="x")

        self.title_entry = ctk.CTkEntry(
            info,
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_LARGE, weight="bold"),
            height=34,
        )
        self.title_entry.bind("<Return>", lambda _e: self._commit_edit())
        self.title_entry.bind("<Escape>", lambda _e: self._cancel_edit())

        self.range_label = ctk.CTkLabel(
            info,
            text=f"{format_ms_short(segment.start_ms)} → {format_ms_short(segment.end_ms)}",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            anchor="w",
        )
        self.range_label.pack(fill="x")

        self.duration_label = ctk.CTkLabel(
            info,
            text=f"길이 {format_ms_short(segment.duration_ms)}",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            anchor="w",
        )
        self.duration_label.pack(fill="x")

        if cut_count > 0:
            self.cut_badge = ctk.CTkLabel(
                info,
                text=f"✂  {cut_count}회 잘림",
                font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
                text_color="#f0883e",
                anchor="w",
            )
            self.cut_badge.pack(fill="x", pady=(2, 0))

        actions = ctk.CTkFrame(self, fg_color="transparent")
        actions.grid(row=0, column=3, padx=10, pady=10, sticky="e")

        self.rename_btn = ctk.CTkButton(
            actions, text="이름 변경", width=88, height=28,
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_rename_click,
        )
        self.rename_btn.pack(pady=(0, 4))

        self.delete_btn = ctk.CTkButton(
            actions, text="삭제", width=88, height=28,
            fg_color="#a3331d", hover_color="#7d2615",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_delete_click,
        )
        self.delete_btn.pack()

        self.apply_btn = ctk.CTkButton(
            actions, text="적용", width=88, height=28,
            fg_color="#2d8a3e", hover_color="#256e32",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._commit_edit,
        )
        self.edit_cancel_btn = ctk.CTkButton(
            actions, text="취소", width=88, height=28,
            fg_color="#666", hover_color="#555",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._cancel_edit,
        )

        self._editing = False
        for w in (self, thumb_frame, self.thumb_label, info, self.title_label,
                  self.range_label, self.duration_label):
            w.bind("<Button-1>", self._on_click_card)

        self._apply_active_style()

    def _load_thumbnail(self) -> None:
        path = self.segment.thumbnail_path
        if path and os.path.isfile(path):
            try:
                img = Image.open(path)
                ctk_img = ctk.CTkImage(light_image=img, dark_image=img, size=(THUMB_W, THUMB_H))
                self.thumb_label.configure(image=ctk_img, text="")
                self.thumb_label.image = ctk_img
                return
            except Exception:
                pass
        self.thumb_label.configure(text="(no thumb)")

    def _on_check(self) -> None:
        if self.on_check_toggle:
            self.on_check_toggle(self.segment.id, bool(self.checkbox_var.get()))

    def _on_click_card(self, _ev) -> None:
        if self._editing:
            return
        if self.on_click:
            self.on_click(self.segment.id)

    def _on_rename_click(self) -> None:
        # Ask the panel to start an edit (it cancels any other edit first).
        if self.on_rename:
            self.on_rename(self.segment.id)

    def _on_delete_click(self) -> None:
        if self.on_delete:
            self.on_delete(self.segment.id)
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    # --- inline rename ---

    @property
    def is_editing(self) -> bool:
        return self._editing

    def enter_edit(self) -> None:
        if self._editing:
            return
        self._editing = True
        self.title_label.pack_forget()
        self.title_entry.pack(fill="x", before=self.range_label)
        self.title_entry.delete(0, "end")
        self.title_entry.insert(0, self.segment.title)
        self.title_entry.focus_set()
        self.title_entry.select_range(0, "end")
        self.rename_btn.pack_forget()
        self.delete_btn.pack_forget()
        self.apply_btn.pack(pady=(0, 4))
        self.edit_cancel_btn.pack()

    def _exit_edit_ui(self) -> None:
        self._editing = False
        self.title_entry.pack_forget()
        self.title_label.pack(fill="x", before=self.range_label)
        self.apply_btn.pack_forget()
        self.edit_cancel_btn.pack_forget()
        self.rename_btn.pack(pady=(0, 4))
        self.delete_btn.pack()

    def _commit_edit(self) -> None:
        if not self._editing:
            return
        new_title = self.title_entry.get().strip()
        self._exit_edit_ui()
        if self.on_edit_commit is not None:
            self.on_edit_commit(self.segment.id, new_title)

    def _cancel_edit(self) -> None:
        if not self._editing:
            return
        self._exit_edit_ui()
        if self.on_edit_end is not None:
            self.on_edit_end(self.segment.id)

    def cancel_edit_external(self) -> None:
        """Cancel without committing (used by the panel for outside triggers)."""
        if not self._editing:
            return
        self._exit_edit_ui()

    def get_checked(self) -> bool:
        return bool(self.checkbox_var.get())

    def set_active(self, active: bool) -> None:
        if self._is_active == active:
            return
        self._is_active = active
        self._apply_active_style()

    def _apply_active_style(self) -> None:
        self.configure(fg_color=ACTIVE_FG_COLOR if self._is_active else DEFAULT_FG_COLOR)
