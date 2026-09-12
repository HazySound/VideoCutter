"""Cache of the burned 'full video' used for the editor's extract.

The cache key is a content hash of everything that affects the encoded result
(source video, timeline cut points, subtitles, subtitle on/off) — and nothing
that doesn't (clip/cue ids, frame counts, the extract segment list). So undo/redo
back to an identical state, or adding/removing/renaming extract segments, keeps
the cache valid: the heavy encode runs once per distinct edit+subtitle state.

One cached video per source video (the latest state); a different state replaces
it, so the cache never grows without bound.
"""
import hashlib
import json
import os
import re
import shutil
from typing import Optional

from config import DATA_DIR


def _safe_id(video_id: str) -> str:
    # video_id can be like "sha1p:abcd..."; ':' (and friends) are illegal in
    # Windows folder names, so map anything unsafe to '_'.
    return re.sub(r"[^A-Za-z0-9._-]", "_", video_id)


def _cache_dir(video_id: str) -> str:
    return os.path.join(DATA_DIR, "extract_cache", _safe_id(video_id))


def _norm_cue(c: dict) -> str:
    # Only the fields that change the burned result; the cue id is excluded.
    return json.dumps({
        "start": c.get("start_ms"), "end": c.get("end_ms"),
        "text": c.get("text"), "x": c.get("x"), "y": c.get("y"),
        "spans": c.get("spans"), "box_style": c.get("box_style"),
    }, sort_keys=True, ensure_ascii=False)


def compute_key(video_id: str, timeline_dict: dict,
                subtitle_dict: Optional[dict], include_sub: bool) -> str:
    """A content hash of everything that affects the encoded full video."""
    clips = [[c.get("src_in_ms"), c.get("src_out_ms")]
             for c in (timeline_dict or {}).get("clips", [])]
    payload = {
        "video_id": video_id,
        "fps": (timeline_dict or {}).get("fps"),
        "clips": clips,                 # order matters (reorder changes result)
        "include_sub": bool(include_sub),
    }
    if include_sub and subtitle_dict:
        payload["sub_style"] = subtitle_dict.get("style")
        # sorted: cue order in the list doesn't change the burned result
        payload["sub_cues"] = sorted(_norm_cue(c) for c in subtitle_dict.get("cues", []))
    blob = json.dumps(payload, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def get_cached(video_id: str, key: str) -> Optional[str]:
    """Return the cached full-video path if it matches `key`, else None."""
    d = _cache_dir(video_id)
    meta_p = os.path.join(d, "cache.json")
    if not os.path.isfile(meta_p):
        return None
    try:
        with open(meta_p, "r", encoding="utf-8") as f:
            meta = json.load(f)
    except Exception:
        return None
    if meta.get("key") != key:
        return None
    path = os.path.join(d, meta.get("file", ""))
    return path if os.path.isfile(path) else None


def put_cache(video_id: str, key: str, src_path: str) -> str:
    """Move the freshly encoded full video into the cache (replacing any previous
    one for this source) and record its key. Returns the cached path."""
    d = _cache_dir(video_id)
    os.makedirs(d, exist_ok=True)
    dst = os.path.join(d, "full.mp4")
    if os.path.abspath(src_path) != os.path.abspath(dst):
        if os.path.isfile(dst):
            try:
                os.remove(dst)
            except OSError:
                pass
        shutil.move(src_path, dst)
    tmp = os.path.join(d, "cache.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"key": key, "file": "full.mp4"}, f, ensure_ascii=False)
    os.replace(tmp, os.path.join(d, "cache.json"))
    return dst
