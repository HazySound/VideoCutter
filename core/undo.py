"""Undo/redo history over whole-state snapshots.

A snapshot is a plain JSON-able dict. Points are de-duplicated on their data
fields only (selection is carried along but does not create a new point).
The persisted form {"stack": [...], "idx": n} is what SegmentStore.undo_data
holds, so histories survive restarts.
"""
import json
from typing import List, Optional

DEFAULT_LIMIT = 50
DATA_FIELDS = ("timeline", "subtitles", "segments")


def snapshot_key(snap: dict, fields=DATA_FIELDS) -> str:
    """Data-only identity (ignores selection) for de-duping undo points."""
    return json.dumps([snap.get(f) for f in fields], sort_keys=True, ensure_ascii=False)


class UndoHistory:
    def __init__(self, limit: int = DEFAULT_LIMIT):
        self.limit = limit
        self.stack: List[dict] = []
        self.idx: int = -1

    # --- construction / persistence ---

    def reset(self, baseline: Optional[dict]) -> None:
        """Start fresh with `baseline` as the only (current) point."""
        self.stack = []
        self.idx = -1
        if baseline is not None:
            self.stack.append(baseline)
            self.idx = 0

    def load(self, data: Optional[dict]) -> bool:
        """Restore a persisted history. Returns False (and leaves self
        untouched) if the data is missing or malformed."""
        if not isinstance(data, dict):
            return False
        stack = data.get("stack")
        idx = data.get("idx", -1)
        if not (isinstance(stack, list) and stack and isinstance(idx, int)
                and 0 <= idx < len(stack)):
            return False
        self.stack = stack
        self.idx = idx
        return True

    def to_dict(self) -> dict:
        return {"stack": self.stack, "idx": self.idx}

    # --- queries ---

    def can_undo(self) -> bool:
        return self.idx > 0

    def can_redo(self) -> bool:
        return 0 <= self.idx < len(self.stack) - 1

    def current(self) -> Optional[dict]:
        return self.stack[self.idx] if 0 <= self.idx < len(self.stack) else None

    # --- mutation ---

    def record(self, snap: dict) -> bool:
        """Push a new point unless its data equals the current point's. Drops
        any redo branch. Returns True if a point was added."""
        cur = self.current()
        if cur is not None and snapshot_key(cur) == snapshot_key(snap):
            return False
        del self.stack[self.idx + 1:]
        self.stack.append(snap)
        if len(self.stack) > self.limit:
            self.stack.pop(0)
        self.idx = len(self.stack) - 1
        return True

    def undo(self) -> Optional[dict]:
        """Step back and return the snapshot to restore, or None."""
        if not self.can_undo():
            return None
        self.idx -= 1
        return self.stack[self.idx]

    def redo(self) -> Optional[dict]:
        if not self.can_redo():
            return None
        self.idx += 1
        return self.stack[self.idx]
