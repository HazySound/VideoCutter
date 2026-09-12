"""Work-history backup/sync to Google Drive as a single zip bundle.

A bundle = a zip of data/*.json (work history, encoded library, settings) — all
small, so we sync the whole thing atomically (far fewer races / corruption paths
than per-file). Drive holds:
  - current.zip            the authoritative latest state (sync follows this)
  - backup_<utc>.zip ...   timestamped version history for manual restore (N kept)

Safety: before overwriting local data we keep the displaced state as its own
version, so auto-sync can never lose work — it's always recoverable.
"""
import hashlib
import io
import json
import os
import zipfile
from datetime import datetime, timezone

from config import DATA_DIR
from core import gdrive

LOCAL_ONLY = {"google_token.json", "window_state.json", "gsync_meta.json"}
# Sub-folders of data/ that are machine-local caches, never bundled.
SKIP_DIRS = {"vendor", "extract_cache"}
CURRENT = "current.zip"
VER_PREFIX = "backup_"
VER_SUFFIX = ".zip"
META_PATH = os.path.join(DATA_DIR, "gsync_meta.json")
DEFAULT_KEEP = 30


# --- local work-history bundle ---

def _bundle_member_ok(rel: str) -> bool:
    """Is this data/-relative posix path a work-history json we sync?"""
    parts = rel.split("/")
    if not rel or not rel.endswith(".json") or rel.endswith(".tmp"):
        return False
    if any(p in ("", ".", "..") for p in parts):
        return False
    if len(parts) == 1 and parts[0] in LOCAL_ONLY:
        return False
    if parts[0] in SKIP_DIRS:
        return False
    return True


def _target_files():
    """data/-relative posix paths of every work-history json, recursively —
    the per-video data/<video_id>/info.json files are the actual work."""
    out = []
    for root, dirs, files in os.walk(DATA_DIR):
        rel_root = os.path.relpath(root, DATA_DIR).replace("\\", "/")
        if rel_root == ".":
            rel_root = ""
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for fn in files:
            rel = f"{rel_root}/{fn}" if rel_root else fn
            if _bundle_member_ok(rel):
                out.append(rel)
    return sorted(out)


def _make_bundle() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for rel in _target_files():
            z.write(os.path.join(DATA_DIR, rel), rel)
    return buf.getvalue()


def _bundle_hash() -> str:
    h = hashlib.sha256()
    for rel in _target_files():
        try:
            with open(os.path.join(DATA_DIR, rel), "rb") as f:
                h.update(rel.encode("utf-8"))
                h.update(f.read())
        except OSError:
            pass
    return h.hexdigest()


def _apply_bundle(data: bytes) -> None:
    """Extract a bundle over DATA_DIR — work-history json only, path-safe,
    each file written atomically."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for name in z.namelist():
            rel = name.replace("\\", "/")
            if os.path.isabs(rel) or not _bundle_member_ok(rel):
                continue
            dst = os.path.join(DATA_DIR, *rel.split("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            tmp = dst + ".tmp"
            with z.open(name) as src, open(tmp, "wb") as out:
                out.write(src.read())
            os.replace(tmp, dst)


# --- local sync metadata ---

def _meta() -> dict:
    try:
        with open(META_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _set_meta(**kw) -> None:
    m = _meta()
    m.update(kw)
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = META_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(m, f, ensure_ascii=False)
    os.replace(tmp, META_PATH)


def local_changed() -> bool:
    return _bundle_hash() != _meta().get("synced_hash")


# --- Drive helpers ---

def _new_version_name() -> str:
    return VER_PREFIX + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + VER_SUFFIX


def _drive_index():
    """{name: modifiedTime} of everything in appDataFolder."""
    return {n: m for (n, m) in gdrive.list_files()}


def list_versions():
    """Version history newest-first: [(name, modifiedTime)]."""
    vers = [(n, m) for (n, m) in gdrive.list_files()
            if n.startswith(VER_PREFIX) and n.endswith(VER_SUFFIX)]
    vers.sort(reverse=True)  # name embeds a sortable UTC timestamp
    return vers


def _prune(keep: int) -> None:
    for name, _ in list_versions()[keep:]:
        try:
            gdrive.delete(name)
        except Exception:
            pass


# --- public operations ---

def backup(keep: int = DEFAULT_KEEP):
    """Push current work history to Drive (current.zip + a version).
    Returns True if a new version was made, None if nothing changed (skipped),
    False on failure."""
    if not gdrive.is_linked():
        return False
    h = _bundle_hash()
    if h == _meta().get("synced_hash"):
        return None  # unchanged since last sync — nothing to back up
    data = _make_bundle()
    if not gdrive.upload(CURRENT, data, "application/zip"):
        return False
    gdrive.upload(_new_version_name(), data, "application/zip")
    _prune(keep)
    _set_meta(synced_hash=h, synced_modtime=_drive_index().get(CURRENT))
    return True


def restore(name: str) -> bool:
    """Download a version and apply it locally. Snapshots current local state as
    its own version first so nothing is lost."""
    if not gdrive.is_linked():
        return False
    data = gdrive.download(name)
    if data is None:
        return False
    if local_changed():
        snap = _make_bundle()
        gdrive.upload(_new_version_name(), snap, "application/zip")
    _apply_bundle(data)
    _set_meta(synced_hash=_bundle_hash())
    return True


def make_current(name: str) -> bool:
    """Promote a restored version to be the authoritative current.zip (so other
    machines pick it up). Used when the user confirms 'set as default'."""
    if not gdrive.is_linked():
        return False
    data = gdrive.download(name)
    if data is None:
        return False
    if not gdrive.upload(CURRENT, data, "application/zip"):
        return False
    _set_meta(synced_modtime=_drive_index().get(CURRENT))
    return True


def sync_on_start() -> bool:
    """If another machine pushed newer work, pull it (preserving any local
    changes as a version first). Returns True if local data was replaced."""
    if not gdrive.is_linked():
        return False
    idx = _drive_index()
    cm = idx.get(CURRENT)
    if cm is None:
        return False  # nothing backed up yet
    if cm == _meta().get("synced_modtime"):
        return False  # current.zip unchanged since we last synced
    if local_changed():
        snap = _make_bundle()
        gdrive.upload(_new_version_name(), snap, "application/zip")
    data = gdrive.download(CURRENT)
    if data is None:
        return False
    _apply_bundle(data)
    _set_meta(synced_hash=_bundle_hash(), synced_modtime=cm)
    return True
