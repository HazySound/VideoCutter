"""Subtitle burn-in preparation: temp .ass files and the font folder libass
reads them with. Every export path (full export, per-segment extract, encode
tab) goes through here so they agree on what gets burned."""
import os
import shutil
import tempfile
from typing import Optional, Tuple

from config import FONT_BOLD_PATH, FONT_FAMILY, FONT_REGULAR_PATH, RESOURCE_DIR
from core.subtitle import SubtitleTrack, to_ass

BUNDLED_FONTS_DIR = os.path.join(RESOURCE_DIR, "assets", "fonts")


def write_ass_temp(track: Optional[SubtitleTrack], width: int, height: int) -> Optional[str]:
    """Write a track to a temp .ass for burn-in and return its path, or None if
    there is nothing to burn."""
    if track is None or track.is_empty():
        return None
    fd, path = tempfile.mkstemp(suffix=".ass", prefix="vc_sub_")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(to_ass(track, width or 1920, height or 1080))
    except OSError:
        return None
    return path


def track_font_families(track: SubtitleTrack) -> set:
    """Every font family the track references (global, per-cue base, per-run)."""
    families = set()
    families.add(track.style.to_dict().get("font_family") or FONT_FAMILY)
    for c in track.cues:
        base = track.base_for(c)
        if base.get("font_family"):
            families.add(base["font_family"])
        for sp in (c.spans or []):
            st = sp.get("style") or {}
            if st.get("font_family"):
                families.add(st["font_family"])
    return families


def collect_fonts_dir(track: Optional[SubtitleTrack]) -> Tuple[str, bool]:
    """Gather every font file the track uses into a temp dir for libass.
    Returns (dir, is_temp). If only the bundled default is used, the bundled
    fonts dir is returned (no temp, nothing to clean up)."""
    if track is None or track.is_empty():
        return BUNDLED_FONTS_DIR, False
    families = track_font_families(track)
    if families <= {FONT_FAMILY}:
        return BUNDLED_FONTS_DIR, False

    from core.fonts import font_path_for
    paths = set()
    for fam in families:
        for bold in (False, True):
            p = font_path_for(fam, bold)
            if p and os.path.isfile(p):
                paths.add(p)
    for p in (FONT_REGULAR_PATH, FONT_BOLD_PATH):  # keep default as fallback
        if os.path.isfile(p):
            paths.add(p)

    d = tempfile.mkdtemp(prefix="vc_fonts_")
    for p in paths:
        try:
            shutil.copy(p, d)
        except OSError:
            pass
    return d, True


def cleanup_burn(ass_path: Optional[str], temp_fonts: Optional[str]) -> None:
    """Remove the temp .ass and per-export font dir once ffmpeg is done."""
    if ass_path and os.path.isfile(ass_path):
        try:
            os.remove(ass_path)
        except OSError:
            pass
    if temp_fonts and os.path.isdir(temp_fonts):
        shutil.rmtree(temp_fonts, ignore_errors=True)
