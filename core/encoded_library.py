"""Library of encoded (subtitle-burned) videos.

A metadata DB only — the encoded files themselves live wherever the user exported
them. Each entry tracks the result path, the source video it came from, and the
subtitle data used (so it can be re-encoded later). Entries whose file has gone
missing are flagged (not silently dropped), so the user can relink or remove them.
Stored as one JSON at data/encoded_library.json.
"""
import json
import os
import uuid
from dataclasses import dataclass, asdict, field
from datetime import datetime
from typing import List, Optional

from config import DATA_DIR


def library_path() -> str:
    return os.path.join(DATA_DIR, "encoded_library.json")


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


@dataclass
class EncodedEntry:
    id: str
    path: str                 # the encoded result file (absolute)
    title: str
    src_video_id: str         # video_id of the source it was made from
    src_path: str             # source video path (for reference)
    width: int
    height: int
    duration_ms: int
    fps: float
    thumbnail_path: str = ""
    subtitle_data: Optional[dict] = None   # encode-tab track, for re-encoding
    created_at: str = ""

    def exists(self) -> bool:
        return bool(self.path) and os.path.isfile(self.path)

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict) -> "EncodedEntry":
        return cls(
            id=str(d.get("id") or uuid.uuid4().hex),
            path=str(d.get("path", "")),
            title=str(d.get("title", "")),
            src_video_id=str(d.get("src_video_id", "")),
            src_path=str(d.get("src_path", "")),
            width=int(d.get("width", 0)),
            height=int(d.get("height", 0)),
            duration_ms=int(d.get("duration_ms", 0)),
            fps=float(d.get("fps", 0.0)),
            thumbnail_path=str(d.get("thumbnail_path", "")),
            subtitle_data=d.get("subtitle_data"),
            created_at=str(d.get("created_at", "")),
        )


class EncodedLibrary:
    def __init__(self):
        self.entries: List[EncodedEntry] = []
        self.load()

    def load(self) -> None:
        p = library_path()
        if not os.path.isfile(p):
            self.entries = []
            return
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            self.entries = [EncodedEntry.from_dict(e) for e in data.get("entries", [])]
        except Exception:
            self.entries = []

    def save(self) -> None:
        p = library_path()
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = p + ".tmp"
        payload = {"entries": [e.to_dict() for e in self.entries]}
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        os.replace(tmp, p)

    def add(self, path: str, title: str, src_video_id: str, src_path: str,
            width: int, height: int, duration_ms: int, fps: float,
            thumbnail_path: str = "", subtitle_data: Optional[dict] = None) -> EncodedEntry:
        # If this exact path is already known, refresh it instead of duplicating.
        existing = self.find_by_path(path)
        if existing is not None:
            self.entries.remove(existing)
        entry = EncodedEntry(
            id=uuid.uuid4().hex, path=os.path.abspath(path), title=title,
            src_video_id=src_video_id, src_path=src_path,
            width=int(width), height=int(height), duration_ms=int(duration_ms),
            fps=float(fps), thumbnail_path=thumbnail_path,
            subtitle_data=subtitle_data, created_at=_now(),
        )
        self.entries.insert(0, entry)  # newest first
        self.save()
        return entry

    def remove(self, entry_id: str) -> bool:
        before = len(self.entries)
        self.entries = [e for e in self.entries if e.id != entry_id]
        if len(self.entries) != before:
            self.save()
            return True
        return False

    def get(self, entry_id: str) -> Optional[EncodedEntry]:
        return next((e for e in self.entries if e.id == entry_id), None)

    def find_by_path(self, path: str) -> Optional[EncodedEntry]:
        ap = os.path.abspath(path)
        return next((e for e in self.entries if os.path.abspath(e.path) == ap), None)

    def update_path(self, entry_id: str, new_path: str) -> bool:
        """Relink a moved file (keeps the entry, just points at the new path)."""
        e = self.get(entry_id)
        if e is None:
            return False
        e.path = os.path.abspath(new_path)
        self.save()
        return True

    def all(self) -> List[EncodedEntry]:
        return list(self.entries)

    def prune_missing(self) -> int:
        """Drop entries whose file is gone. Returns how many were removed."""
        before = len(self.entries)
        self.entries = [e for e in self.entries if e.exists()]
        removed = before - len(self.entries)
        if removed:
            self.save()
        return removed
