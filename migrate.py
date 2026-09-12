"""One-time migration from the old flat layout to the new data/ layout.

Old:
    BASE/vendor/vlc, BASE/window_state.json,
    BASE/data/<id>.json, BASE/thumbnails/<id>/*.jpg
New:
    BASE/data/vendor/vlc, BASE/data/window_state.json,
    BASE/data/<id>/info.json, BASE/data/<id>/thumbnails/*.jpg

Best-effort: any failure is swallowed so the app still starts.
"""
import json
import os
import shutil

from config import BASE_DIR, DATA_DIR


def migrate_layout() -> None:
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        _migrate_vendor()
        _migrate_window_state()
        _migrate_videos()
    except Exception:
        pass


def _migrate_vendor() -> None:
    old = os.path.join(BASE_DIR, "vendor")
    new = os.path.join(DATA_DIR, "vendor")
    if os.path.isdir(old) and not os.path.exists(new):
        try:
            shutil.move(old, new)
        except OSError:
            pass


def _migrate_window_state() -> None:
    old = os.path.join(BASE_DIR, "window_state.json")
    new = os.path.join(DATA_DIR, "window_state.json")
    if os.path.isfile(old) and not os.path.exists(new):
        try:
            shutil.move(old, new)
        except OSError:
            pass


def _migrate_videos() -> None:
    old_thumb_root = os.path.join(BASE_DIR, "thumbnails")
    for name in os.listdir(DATA_DIR):
        if name == "window_state.json" or not name.endswith(".json"):
            continue
        old_json = os.path.join(DATA_DIR, name)
        if not os.path.isfile(old_json):
            continue
        safe_id = name[:-5]  # strip ".json"
        new_dir = os.path.join(DATA_DIR, safe_id)
        if os.path.exists(new_dir):
            continue
        os.makedirs(new_dir, exist_ok=True)
        new_thumb = os.path.join(new_dir, "thumbnails")

        old_thumb = os.path.join(old_thumb_root, safe_id)
        if os.path.isdir(old_thumb):
            try:
                shutil.move(old_thumb, new_thumb)
            except OSError:
                pass

        try:
            with open(old_json, "r", encoding="utf-8") as f:
                data = json.load(f)
            for seg in data.get("segments", []):
                tp = seg.get("thumbnail_path") or ""
                if tp:
                    seg["thumbnail_path"] = os.path.join(new_thumb, os.path.basename(tp))
            with open(os.path.join(new_dir, "info.json"), "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            os.remove(old_json)
        except (OSError, json.JSONDecodeError):
            pass

    if os.path.isdir(old_thumb_root):
        try:
            os.rmdir(old_thumb_root)  # removes only if now empty
        except OSError:
            pass
