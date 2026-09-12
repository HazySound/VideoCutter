"""System font discovery for subtitle styling.

Scans the OS font folders for families that can render Korean and maps each to
its regular/bold file, so the WYSIWYG preview (PIL) and the burned-in subtitle
(libass, matched by family name) stay consistent. Windows-focused; degrades
gracefully elsewhere. Scanning is cached (run once) — call from a worker thread
the first time to keep the UI responsive.
"""
import os
import sys
import glob
import struct

from PIL import ImageFont

from config import FONT_FAMILY, FONT_REGULAR_PATH, FONT_BOLD_PATH

# Populated once by available_fonts() (call it from a worker thread — scanning
# is ~1.5s). font_path_for() reads it non-blocking: before the scan finishes it
# just returns the bundled default, so the render thread never stalls.
_scan_result = None


def _font_dirs():
    dirs = []
    if sys.platform.startswith("win"):
        windir = os.environ.get("WINDIR", r"C:\Windows")
        dirs.append(os.path.join(windir, "Fonts"))
        local = os.environ.get("LOCALAPPDATA")
        if local:
            dirs.append(os.path.join(local, "Microsoft", "Windows", "Fonts"))
    # Bundled fonts (assets/fonts/) + the user's drop-in folder, so both show up.
    from config import USER_FONTS_DIR
    dirs.append(os.path.dirname(FONT_REGULAR_PATH))
    dirs.append(USER_FONTS_DIR)
    return [d for d in dirs if os.path.isdir(d)]


def _display_name(path: str):
    """Human family name from the font's name table, Korean preferred.

    PIL's getname() only returns the English family; we read the 'name' table
    directly so Korean-named fonts (콤퓨타세탁 …) show their real names. Prefers
    the typographic family (nameID 16) so weight variants group together.
    """
    try:
        with open(path, "rb") as f:
            data = f.read()
        sfnt = struct.unpack(">I", data[12:16])[0] if data[:4] == b"ttcf" else 0
        num = struct.unpack(">H", data[sfnt + 4:sfnt + 6])[0]
        name_off = None
        rec = sfnt + 12
        for _ in range(num):
            if data[rec:rec + 4] == b"name":
                name_off = struct.unpack(">I", data[rec + 8:rec + 12])[0]
                break
            rec += 16
        if name_off is None:
            return None
        count, str_off = struct.unpack(">HH", data[name_off + 2:name_off + 6])
        storage = name_off + str_off
        best, best_score = None, -1
        for i in range(count):
            r = name_off + 6 + i * 12
            pid, eid, lid, nid, length, noff = struct.unpack(">HHHHHH", data[r:r + 12])
            if nid not in (16, 1):  # 16 = typographic family, 1 = family
                continue
            raw = data[storage + noff: storage + noff + length]
            try:
                name = (raw.decode("mac-roman") if pid == 1
                        else raw.decode("utf-16-be")).strip()
            except Exception:
                continue
            if not name or "?" in name or "�" in name:
                continue
            lang = 2 if (pid == 3 and lid == 0x0412) else (1 if pid == 3 and lid == 0x0409 else 0)
            score = lang * 10 + (2 if nid == 16 else 1)
            if score > best_score:
                best, best_score = name, score
        return best
    except Exception:
        return None


def _supports_korean(font) -> bool:
    """True if the font has a real glyph for Hangul (not .notdef / blank)."""
    try:
        ko = font.getmask("한")
        if ko.getbbox() is None:
            return False
        nd = font.getmask("￿")  # almost always the .notdef glyph
        if ko.getbbox() != nd.getbbox():
            return True
        return bytes(ko) != bytes(nd)  # same box -> compare the bitmaps
    except Exception:
        return False


def _run_scan() -> dict:
    """family name -> {"regular": path, "bold": path} (Korean-capable only)."""
    fonts: dict = {}

    def add(family, path, bold):
        e = fonts.setdefault(family, {})
        e.setdefault("bold" if bold else "regular", path)

    # The bundled default is always offered, even if not installed system-wide.
    if os.path.isfile(FONT_REGULAR_PATH):
        add(FONT_FAMILY, FONT_REGULAR_PATH, False)
    if os.path.isfile(FONT_BOLD_PATH):
        add(FONT_FAMILY, FONT_BOLD_PATH, True)

    seen = set()
    for d in _font_dirs():
        for pat in ("*.ttf", "*.otf", "*.ttc"):
            for path in glob.glob(os.path.join(d, pat)):
                key = os.path.basename(path).lower()
                if key in seen:
                    continue
                seen.add(key)
                try:
                    font = ImageFont.truetype(path, 24)
                except Exception:
                    continue
                if not _supports_korean(font):
                    continue
                try:
                    family, style = font.getname()
                except Exception:
                    continue
                # @ = vertical variant; "?"/replacement = a name PIL couldn't
                # decode (would also fail to match in libass), so skip it.
                if (not family or family.startswith("@")
                        or "?" in family or "�" in family):
                    continue
                display = _display_name(path) or family
                add(display, path, "bold" in (style or "").lower())
    return fonts


def available_fonts() -> list:
    """Sorted Korean-capable family names, default first. Scans on first call
    (blocking ~1.5s) — call from a worker thread."""
    global _scan_result
    if _scan_result is None:
        _scan_result = _run_scan()
    names = sorted(_scan_result.keys(), key=lambda s: s.lower())
    if FONT_FAMILY in names:
        names.remove(FONT_FAMILY)
        names.insert(0, FONT_FAMILY)
    return names


def font_path_for(family: str, bold: bool = False) -> str:
    """Best file for (family, weight). Non-blocking: before the scan completes
    (or for an unknown family) it falls back to the bundled default."""
    fonts = _scan_result
    if not fonts:
        return FONT_BOLD_PATH if (bold and os.path.isfile(FONT_BOLD_PATH)) else FONT_REGULAR_PATH
    e = fonts.get(family) or fonts.get(FONT_FAMILY) or {}
    if bold:
        return (e.get("bold") or e.get("regular")
                or (FONT_BOLD_PATH if os.path.isfile(FONT_BOLD_PATH) else FONT_REGULAR_PATH))
    return e.get("regular") or e.get("bold") or FONT_REGULAR_PATH
