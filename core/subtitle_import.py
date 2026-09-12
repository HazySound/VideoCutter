"""Import external subtitle files (SRT / SMI / ASS) as plain cues.

We only pull out text + timing (and line breaks); styling is applied afterwards
in the encode tab's panel, so a SUB file's own colours/fonts are ignored. Korean
subtitle files are frequently CP949/EUC-KR, so decoding falls back automatically.
"""
import os
import re
from html import unescape
from typing import List, Tuple

# (start_ms, end_ms, text) — text may contain "\n" for line breaks.
Cue = Tuple[int, int, str]


def _read_text(path: str) -> str:
    """Decode a subtitle file, trying UTF-8 (incl. BOM) then Korean CP949."""
    with open(path, "rb") as f:
        raw = f.read()
    for enc in ("utf-8-sig", "cp949", "euc-kr", "utf-16", "latin-1"):
        try:
            return raw.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return raw.decode("utf-8", errors="replace")


def parse_subtitle_file(path: str) -> List[Cue]:
    """Parse a subtitle file into (start_ms, end_ms, text) cues, sorted by start.
    Raises ValueError if the format isn't recognized."""
    ext = os.path.splitext(path)[1].lower()
    text = _read_text(path)
    if ext == ".srt":
        cues = _parse_srt(text)
    elif ext in (".smi", ".sami"):
        cues = _parse_smi(text)
    elif ext in (".ass", ".ssa"):
        cues = _parse_ass(text)
    else:
        # Unknown extension: sniff the content.
        low = text.lower()
        if "<sync" in low or "<sami" in low:
            cues = _parse_smi(text)
        elif "[events]" in low or "dialogue:" in low:
            cues = _parse_ass(text)
        elif "-->" in text:
            cues = _parse_srt(text)
        else:
            raise ValueError("지원하지 않는 자막 형식입니다.")
    cues = [c for c in cues if c[2].strip() and c[1] > c[0]]
    cues.sort(key=lambda c: c[0])
    return cues


# --- SRT ---------------------------------------------------------------------

_SRT_TS = re.compile(
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*"
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})")


def _hms_to_ms(h, m, s, ms) -> int:
    ms = (ms + "00")[:3]  # pad fractional to milliseconds
    return ((int(h) * 60 + int(m)) * 60 + int(s)) * 1000 + int(ms)


def _parse_srt(text: str) -> List[Cue]:
    cues: List[Cue] = []
    # Split into blocks on blank lines; tolerate \r\n and stray indices.
    blocks = re.split(r"\r?\n\r?\n+", text.strip())
    for block in blocks:
        lines = block.splitlines()
        ts_idx = next((i for i, ln in enumerate(lines) if _SRT_TS.search(ln)), None)
        if ts_idx is None:
            continue
        m = _SRT_TS.search(lines[ts_idx])
        start = _hms_to_ms(*m.group(1, 2, 3, 4))
        end = _hms_to_ms(*m.group(5, 6, 7, 8))
        body = "\n".join(lines[ts_idx + 1:]).strip()
        body = _strip_html(body)
        cues.append((start, end, body))
    return cues


# --- SMI / SAMI --------------------------------------------------------------

_SYNC_RE = re.compile(r"<sync\s+start\s*=\s*(\d+)[^>]*>(.*?)(?=<sync\b|</body>|$)",
                      re.IGNORECASE | re.DOTALL)


def _parse_smi(text: str) -> List[Cue]:
    """SMI marks only a start per <SYNC>; a cue ends where the next one begins.
    An '&nbsp;'-only (blank) sync closes the previous line."""
    raw: List[Tuple[int, str]] = []
    for m in _SYNC_RE.finditer(text):
        start = int(m.group(1))
        body = _strip_html(m.group(2))
        raw.append((start, body))
    cues: List[Cue] = []
    for i, (start, body) in enumerate(raw):
        end = raw[i + 1][0] if i + 1 < len(raw) else start + 3000
        if body.strip():
            cues.append((start, end, body))
    return cues


# --- ASS / SSA ---------------------------------------------------------------

_ASS_TS = re.compile(r"(\d+):(\d{2}):(\d{2})[.,](\d{1,2})")


def _ass_ts_to_ms(ts: str) -> int:
    m = _ASS_TS.match(ts.strip())
    if not m:
        return 0
    h, mn, s, cs = m.group(1, 2, 3, 4)
    cs = (cs + "00")[:2]  # centiseconds
    return ((int(h) * 60 + int(mn)) * 60 + int(s)) * 1000 + int(cs) * 10


def _parse_ass(text: str) -> List[Cue]:
    cues: List[Cue] = []
    fmt = ["Layer", "Start", "End", "Style", "Name",
           "MarginL", "MarginR", "MarginV", "Effect", "Text"]
    in_events = False
    for line in text.splitlines():
        s = line.strip()
        low = s.lower()
        if low.startswith("[") and low.endswith("]"):
            in_events = low == "[events]"
            continue
        if not in_events:
            continue
        if low.startswith("format:"):
            fmt = [c.strip() for c in s.split(":", 1)[1].split(",")]
            continue
        if not low.startswith("dialogue:"):
            continue
        payload = s.split(":", 1)[1]
        # Split into exactly len(fmt) fields; Text (last) keeps its commas.
        parts = payload.split(",", len(fmt) - 1)
        if len(parts) < len(fmt):
            continue
        row = dict(zip(fmt, parts))
        start = _ass_ts_to_ms(row.get("Start", "0"))
        end = _ass_ts_to_ms(row.get("End", "0"))
        body = row.get("Text", "")
        body = re.sub(r"\{[^}]*\}", "", body)        # drop {\override} tags
        body = body.replace("\\N", "\n").replace("\\n", "\n").replace("\\h", " ")
        cues.append((start, end, body.strip()))
    return cues


# --- shared ------------------------------------------------------------------

def _strip_html(s: str) -> str:
    s = re.sub(r"(?i)<br\s*/?>", "\n", s)
    s = re.sub(r"<[^>]+>", "", s)        # drop remaining tags (<P>, <font>, ...)
    s = unescape(s)                      # &nbsp; &amp; ...
    s = s.replace("\xa0", " ")           # nbsp -> space
    lines = [ln.strip() for ln in s.splitlines()]
    return "\n".join([ln for ln in lines if ln is not None]).strip()
