from typing import Callable, Dict, List, Optional, Set

import customtkinter as ctk

from config import FONT_FAMILY, FONT_SIZE_TITLE, FONT_SIZE_NORMAL
from core.segment_store import Segment, SegmentStore
from ui.segment_item import SegmentItem


class SegmentPanel(ctk.CTkFrame):
    def __init__(self, master, **kwargs):
        super().__init__(master, corner_radius=8, **kwargs)

        self.header = ctk.CTkLabel(
            self,
            text="세그먼트 목록",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_TITLE, weight="bold"),
        )
        self.header.pack(pady=(14, 6))

        self.empty_label = ctk.CTkLabel(
            self,
            text="구간을 추가하면 여기에 표시됩니다.",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            text_color="#888",
        )
        self.empty_label.pack(pady=4)

        self.list_container = ctk.CTkScrollableFrame(self, fg_color="transparent")
        self.list_container.pack(fill="both", expand=True, padx=8, pady=(4, 6))

        footer = ctk.CTkFrame(self, fg_color="transparent")
        footer.pack(fill="x", padx=8, pady=(0, 12))

        tools = ctk.CTkFrame(footer, fg_color="transparent")
        tools.pack(fill="x", pady=(0, 6))
        self.reset_btn = ctk.CTkButton(
            tools, text="목록 초기화", width=110, height=30,
            fg_color="#666", hover_color="#555",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_reset_click,
        )
        self.reset_btn.pack(side="left")
        self.restore_btn = ctk.CTkButton(
            tools, text="백업 복원", width=110, height=30,
            fg_color="#666", hover_color="#555",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_restore_click,
        )
        self.restore_btn.pack(side="left", padx=(8, 0))

        out_box = ctk.CTkFrame(footer, fg_color="transparent")
        out_box.pack(fill="x", pady=(0, 8))

        self.save_to_source_var = ctk.BooleanVar(value=False)
        self.save_to_source_check = ctk.CTkCheckBox(
            out_box, text="원본 영상과 같은 폴더에 저장",
            variable=self.save_to_source_var,
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_save_to_source_click,
        )
        self.save_to_source_check.pack(anchor="w", pady=(0, 6))

        out_row = ctk.CTkFrame(out_box, fg_color="transparent")
        out_row.pack(fill="x")

        out_caption = ctk.CTkLabel(
            out_row, text="저장 위치",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
        )
        out_caption.pack(side="left")

        self.output_change_btn = ctk.CTkButton(
            out_row, text="변경", width=64, height=30,
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_change_output_click,
        )
        self.output_change_btn.pack(side="right")

        self.output_open_btn = ctk.CTkButton(
            out_row, text="열기", width=64, height=30,
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            command=self._on_open_output_click,
        )
        self.output_open_btn.pack(side="right", padx=(0, 6))

        self.output_label = ctk.CTkLabel(
            out_row, text="",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            anchor="w",
        )
        self.output_label.pack(side="left", fill="x", expand=True, padx=(8, 8))

        btn_row = ctk.CTkFrame(footer, fg_color="transparent")
        btn_row.pack(fill="x")

        self.cut_all_btn = ctk.CTkButton(
            btn_row,
            text="전체 자르기",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=140, height=38,
            command=self._on_cut_all_click,
        )
        self.cut_all_btn.pack(side="left", expand=True, fill="x", padx=(0, 4))

        self.cut_selected_btn = ctk.CTkButton(
            btn_row,
            text="선택 자르기",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL, weight="bold"),
            width=140, height=38,
            command=self._on_cut_selected_click,
        )
        self.cut_selected_btn.pack(side="left", expand=True, fill="x", padx=(4, 0))

        self.status_label = ctk.CTkLabel(
            footer,
            text="",
            font=ctk.CTkFont(family=FONT_FAMILY, size=FONT_SIZE_NORMAL),
            anchor="w",
        )
        self.status_label.pack(fill="x", pady=(8, 0))

        self.progress = ctk.CTkProgressBar(footer)
        self.progress.set(0)
        self._progress_visible = False

        self._items: Dict[str, SegmentItem] = {}
        self._checked: Set[str] = set()
        self._active_id: Optional[str] = None
        self._editing_id: Optional[str] = None

        self.on_click: Optional[Callable[[str], None]] = None
        self.on_delete: Optional[Callable[[str], None]] = None
        self.on_rename_commit: Optional[Callable[[str, str], None]] = None
        self.on_edit_state: Optional[Callable[[bool], None]] = None
        self.on_cut_all: Optional[Callable[[], None]] = None
        self.on_cut_selected: Optional[Callable[[], None]] = None
        self.on_background_click: Optional[Callable[[], None]] = None
        self.on_change_output: Optional[Callable[[], None]] = None
        self.on_open_output: Optional[Callable[[], None]] = None
        self.on_save_to_source_toggle: Optional[Callable[[bool], None]] = None
        self.on_reset: Optional[Callable[[], None]] = None
        self.on_restore: Optional[Callable[[], None]] = None

        self.bind("<Button-1>", self._on_background_click_event)
        self.header.bind("<Button-1>", self._on_background_click_event)
        self.empty_label.bind("<Button-1>", self._on_background_click_event)
        self.list_container.bind("<Button-1>", self._on_background_click_event)
        try:
            self.list_container._parent_canvas.bind(
                "<Button-1>", self._on_background_click_event, add="+",
            )
        except Exception:
            pass

    def refresh(self, segments: List[Segment], store: SegmentStore) -> None:
        if self._editing_id is not None:
            self._editing_id = None
            self._notify_edit_state(False)
        for item in self._items.values():
            item.destroy()
        self._items.clear()

        if not segments:
            self.empty_label.pack(pady=4)
        else:
            self.empty_label.pack_forget()

        for seg in segments:
            cnt = store.get_cut_count(seg.start_ms, seg.end_ms)
            item = SegmentItem(
                self.list_container,
                segment=seg,
                cut_count=cnt,
                on_click=self._on_item_click,
                on_check_toggle=self._on_check_toggle,
                on_rename=self._on_item_rename_request,
                on_delete=self.on_delete,
                on_edit_commit=self._on_item_edit_commit,
                on_edit_end=self._on_item_edit_end,
                initially_checked=(seg.id in self._checked),
                initially_active=(seg.id == self._active_id),
            )
            item.pack(fill="x", pady=4)
            self._items[seg.id] = item

        present = {s.id for s in segments}
        self._checked &= present
        if self._active_id is not None and self._active_id not in present:
            self._active_id = None

    def _on_item_click(self, segment_id: str) -> None:
        # Selecting another item cancels an in-progress rename.
        if self._editing_id is not None and self._editing_id != segment_id:
            self.cancel_edit()
        for sid, item in self._items.items():
            item.set_active(sid == segment_id)
        self._active_id = segment_id
        if self.on_click is not None:
            self.on_click(segment_id)

    def clear_active(self) -> None:
        if self._active_id is None:
            return
        prev = self._active_id
        self._active_id = None
        item = self._items.get(prev)
        if item is not None:
            item.set_active(False)

    # --- inline rename coordination ---

    def _notify_edit_state(self, editing: bool) -> None:
        if self.on_edit_state is not None:
            self.on_edit_state(editing)

    def _on_item_rename_request(self, segment_id: str) -> None:
        if self._editing_id is not None and self._editing_id != segment_id:
            self.cancel_edit()
        item = self._items.get(segment_id)
        if item is None:
            return
        self._editing_id = segment_id
        item.enter_edit()
        self._notify_edit_state(True)

    def _on_item_edit_commit(self, segment_id: str, new_title: str) -> None:
        self._editing_id = None
        self._notify_edit_state(False)
        if new_title and self.on_rename_commit is not None:
            self.on_rename_commit(segment_id, new_title)

    def _on_item_edit_end(self, segment_id: str) -> None:
        self._editing_id = None
        self._notify_edit_state(False)

    def cancel_edit(self) -> None:
        if self._editing_id is None:
            return
        item = self._items.get(self._editing_id)
        self._editing_id = None
        if item is not None:
            item.cancel_edit_external()
        self._notify_edit_state(False)

    def is_editing(self) -> bool:
        return self._editing_id is not None

    def set_output_state(self, save_to_source: bool, path_text: str) -> None:
        self.save_to_source_var.set(save_to_source)
        self.output_label.configure(text=path_text)
        # The configured folder is irrelevant while saving next to the source.
        self.output_change_btn.configure(state="disabled" if save_to_source else "normal")

    def _on_change_output_click(self) -> None:
        if self.on_change_output is not None:
            self.on_change_output()
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    def _on_open_output_click(self) -> None:
        if self.on_open_output is not None:
            self.on_open_output()
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    def _on_save_to_source_click(self) -> None:
        if self.on_save_to_source_toggle is not None:
            self.on_save_to_source_toggle(bool(self.save_to_source_var.get()))
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    def _on_reset_click(self) -> None:
        if self.on_reset is not None:
            self.on_reset()
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    def _on_restore_click(self) -> None:
        if self.on_restore is not None:
            self.on_restore()
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    def _on_background_click_event(self, _ev) -> None:
        if self._editing_id is None and self._active_id is None:
            return
        self.cancel_edit()
        self.clear_active()
        if self.on_background_click is not None:
            self.on_background_click()

    def _on_check_toggle(self, segment_id: str, checked: bool) -> None:
        if checked:
            self._checked.add(segment_id)
        else:
            self._checked.discard(segment_id)

    def checked_ids(self) -> List[str]:
        return list(self._checked)

    def _on_cut_all_click(self) -> None:
        if self.on_cut_all is not None:
            self.on_cut_all()
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    def _on_cut_selected_click(self) -> None:
        if self.on_cut_selected is not None:
            self.on_cut_selected()
        try:
            self.winfo_toplevel().focus_set()
        except Exception:
            pass

    def show_progress(self, done: int, total: int) -> None:
        self.status_label.configure(text=f"자르는 중: {done} / {total}")
        if total > 0:
            self.progress.set(done / total)
        if not self._progress_visible:
            self.progress.pack(fill="x", pady=(6, 0))
            self._progress_visible = True

    def show_idle(self, message: str = "") -> None:
        self.status_label.configure(text=message)
        self.progress.set(0)
        if self._progress_visible:
            self.progress.pack_forget()
            self._progress_visible = False

    def set_cut_enabled(self, enabled: bool) -> None:
        state = "normal" if enabled else "disabled"
        self.cut_all_btn.configure(state=state)
        self.cut_selected_btn.configure(state=state)
