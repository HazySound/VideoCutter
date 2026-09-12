from typing import Callable, Optional

import customtkinter as ctk

from config import FONT_FAMILY, FONT_SIZE_NORMAL


class ExtractRow(ctk.CTkFrame):
    """A compact row for the editor's 추출 목록 tab: title + range, with inline
    rename and delete. No checkbox/thumbnail/selection (kept simple — the file
    name is the only thing the user controls here)."""

    def __init__(self, master, seg_id: str, title: str, range_text: str,
                 on_rename: Optional[Callable[[str, str], None]] = None,
                 on_delete: Optional[Callable[[str], None]] = None,
                 on_edit_begin: Optional[Callable[["ExtractRow"], None]] = None,
                 **kwargs):
        super().__init__(master, fg_color=("gray82", "gray20"), corner_radius=6, **kwargs)
        self.seg_id = seg_id
        self._title = title
        self.on_rename = on_rename
        self.on_delete = on_delete
        self.on_edit_begin = on_edit_begin
        self._editing = False

        def F(bold=False):
            return ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL,
                               weight="bold" if bold else "normal")

        self.grid_columnconfigure(0, weight=1)
        self.grid_columnconfigure(1, weight=0)

        info = ctk.CTkFrame(self, fg_color="transparent")
        info.grid(row=0, column=0, sticky="ew", padx=(8, 4), pady=6)
        self.title_label = ctk.CTkLabel(info, text=title, anchor="w", font=F(bold=True))
        self.title_label.pack(fill="x")
        self.title_entry = ctk.CTkEntry(info, font=F(bold=True), height=30)
        self.title_entry.bind("<Return>", lambda _e: self._commit())
        self.title_entry.bind("<Escape>", lambda _e: self.exit_edit())
        self.range_label = ctk.CTkLabel(
            info, text=range_text, anchor="w", text_color="#888",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL - 2))
        self.range_label.pack(fill="x")

        actions = ctk.CTkFrame(self, fg_color="transparent")
        actions.grid(row=0, column=1, padx=(0, 6), pady=6)
        self.rename_btn = ctk.CTkButton(actions, text="이름", width=44, height=26,
                                        font=F(), command=self._on_rename_click)
        self.delete_btn = ctk.CTkButton(actions, text="✕", width=30, height=26,
                                        fg_color="#933", hover_color="#a44", font=F(),
                                        command=self._on_delete_click)
        self.apply_btn = ctk.CTkButton(actions, text="적용", width=44, height=26,
                                       fg_color="#2d8a3e", hover_color="#256e32", font=F(),
                                       command=self._commit)
        self.cancel_btn = ctk.CTkButton(actions, text="취소", width=44, height=26,
                                        fg_color="#666", hover_color="#555", font=F(),
                                        command=self.exit_edit)
        self.rename_btn.pack(side="left", padx=(0, 4))
        self.delete_btn.pack(side="left")

    def _on_rename_click(self) -> None:
        self.enter_edit()

    def _on_delete_click(self) -> None:
        if self.on_delete is not None:
            self.on_delete(self.seg_id)

    def enter_edit(self) -> None:
        if self._editing:
            return
        self._editing = True
        if self.on_edit_begin is not None:
            self.on_edit_begin(self)
        self.title_label.pack_forget()
        self.title_entry.pack(fill="x", before=self.range_label)
        self.title_entry.delete(0, "end")
        self.title_entry.insert(0, self._title)
        self.title_entry.focus_set()
        self.title_entry.select_range(0, "end")
        self.rename_btn.pack_forget()
        self.delete_btn.pack_forget()
        self.apply_btn.pack(side="left", padx=(0, 4))
        self.cancel_btn.pack(side="left")

    def exit_edit(self) -> None:
        if not self._editing:
            return
        self._editing = False
        self.title_entry.pack_forget()
        self.title_label.pack(fill="x", before=self.range_label)
        self.apply_btn.pack_forget()
        self.cancel_btn.pack_forget()
        self.rename_btn.pack(side="left", padx=(0, 4))
        self.delete_btn.pack(side="left")

    def _commit(self) -> None:
        if not self._editing:
            return
        new_title = self.title_entry.get().strip()
        self.exit_edit()
        if new_title and self.on_rename is not None:
            self.on_rename(self.seg_id, new_title)
