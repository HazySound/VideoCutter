"""Output file naming policy shared by every export path."""
import os

_INVALID_FILENAME_CHARS = set('<>:"/\\|?*')


def sanitize_name(name: str) -> str:
    """Make a user title safe as a Windows file stem."""
    safe = "".join(c if c not in _INVALID_FILENAME_CHARS else "_"
                   for c in (name or "")).strip().rstrip(".")
    return safe or "untitled"


def unique_path(output_dir: str, stem: str, ext: str) -> str:
    """`stem+ext` in output_dir, or `stem_2`, `stem_3`, ... if taken."""
    base = os.path.join(output_dir, f"{stem}{ext}")
    if not os.path.exists(base):
        return base
    n = 2
    while True:
        cand = os.path.join(output_dir, f"{stem}_{n}{ext}")
        if not os.path.exists(cand):
            return cand
        n += 1
