from typing import Optional


def format_ms(ms: int) -> str:
    if ms < 0:
        ms = 0
    s, ms_part = divmod(int(ms), 1000)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}.{ms_part:03d}"
    return f"{m:02d}:{s:02d}.{ms_part:03d}"


def format_ms_short(ms: int) -> str:
    """Like format_ms but without milliseconds — for the compact list view."""
    if ms < 0:
        ms = 0
    s, _ = divmod(int(ms), 1000)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def parse_time_string(s: str) -> Optional[int]:
    """Parse a time string into milliseconds. Returns None for invalid input.

    Accepts:
      HH:MM:SS.mmm,  MM:SS.mmm,  SS.mmm,  SS
      Trailing/missing milliseconds OK. Colons separate hours/minutes/seconds.
    """
    s = (s or "").strip()
    if not s:
        return None
    parts = s.split(":")
    if len(parts) > 3:
        return None
    try:
        sec = float(parts[-1])
        m = int(parts[-2]) if len(parts) >= 2 else 0
        h = int(parts[-3]) if len(parts) >= 3 else 0
    except ValueError:
        return None
    if sec < 0 or m < 0 or h < 0:
        return None
    total_ms = int(round(((h * 60 + m) * 60 + sec) * 1000))
    return max(0, total_ms)
