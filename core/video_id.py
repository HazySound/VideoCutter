import hashlib
import os

CHUNK = 1024 * 1024


def compute_video_id(path: str) -> str:
    """Stable identifier independent of filename.

    Hashes file size + first 1MB + last 1MB (when file > 2MB).
    Fast even on GB-scale videos.
    """
    size = os.path.getsize(path)
    h = hashlib.sha1()
    h.update(size.to_bytes(8, "little"))
    with open(path, "rb") as f:
        head = f.read(min(CHUNK, size))
        h.update(head)
        if size > CHUNK * 2:
            f.seek(-CHUNK, os.SEEK_END)
            h.update(f.read(CHUNK))
    return f"sha1p:{h.hexdigest()}"
