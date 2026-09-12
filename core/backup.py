"""Per-video work-history backups for each editor tab.

Resetting a tab's work (cut & join timeline, or extract segments) first snapshots
the current state into data/<video>/backups/ so it can be restored later. Each
backup is one JSON file: {"kind", "created_at", "data"}.
"""
import json
import os
from datetime import datetime
from typing import List, Optional

from config import video_data_dir


def backup_dir(video_id: str) -> str:
    return os.path.join(video_data_dir(video_id), "backups")


def create_backup(video_id: str, kind: str, data) -> Optional[str]:
    """Snapshot `data` for `kind` ('timeline' | 'segments'). Returns the path."""
    d = backup_dir(video_id)
    os.makedirs(d, exist_ok=True)
    now = datetime.now()
    stamp = now.strftime("%Y%m%d_%H%M%S")
    path = os.path.join(d, f"{kind}_{stamp}.json")
    n = 2
    while os.path.exists(path):  # avoid same-second collisions
        path = os.path.join(d, f"{kind}_{stamp}_{n}.json")
        n += 1
    payload = {
        "kind": kind,
        "created_at": now.strftime("%Y-%m-%d %H:%M:%S"),
        "data": data,
    }
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        return path
    except OSError:
        return None


def list_backups(video_id: str, kind: str) -> List[dict]:
    """Newest first. Each item: {path, label}."""
    d = backup_dir(video_id)
    if not os.path.isdir(d):
        return []
    out = []
    prefix = kind + "_"
    for name in os.listdir(d):
        if not name.startswith(prefix) or not name.endswith(".json"):
            continue
        path = os.path.join(d, name)
        label = name[len(prefix):-5]
        try:
            with open(path, "r", encoding="utf-8") as f:
                meta = json.load(f)
            label = meta.get("created_at", label)
        except (OSError, json.JSONDecodeError):
            pass
        out.append({"path": path, "name": name, "label": label})
    out.sort(key=lambda x: x["name"], reverse=True)
    return out


def load_backup(path: str):
    try:
        with open(path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        return meta.get("data")
    except (OSError, json.JSONDecodeError):
        return None
