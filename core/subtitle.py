"""Subtitle data model + ASS / SRT generation.

Subtitles are authored as cues (start, end, text, optional absolute position)
sharing a global style (font, color, weight, outline, background box). The same
.ass we render in the preview is the one burned in at export, so what you see is
what you get. SRT export carries text + timing only (no styling).
"""
import uuid
from dataclasses import dataclass, field, asdict
from typing import List, Optional

from config import FONT_FAMILY, SUBTITLE_PT_TO_PX


def _hex_rgb(hex_color: str):
    h = (hex_color or "#FFFFFF").lstrip("#")
    if len(h) != 6:
        h = "FFFFFF"
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _ass_color(hex_color: str, alpha_pct_opaque: int = 100) -> str:
    """#RRGGBB -> ASS &HAABBGGRR. alpha_pct_opaque: 100=opaque, 0=transparent."""
    r, g, b = _hex_rgb(hex_color)
    a = int(round((1 - max(0, min(100, alpha_pct_opaque)) / 100.0) * 255))
    return f"&H{a:02X}{b:02X}{g:02X}{r:02X}"


def _ass_time(ms: int) -> str:
    cs = max(0, int(ms)) // 10
    s, cs = divmod(cs, 100)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _srt_time(ms: int) -> str:
    ms = max(0, int(ms))
    s, msec = divmod(ms, 1000)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d},{msec:03d}"


@dataclass
class SubtitleStyle:
    font_family: str = FONT_FAMILY
    font_size: int = 36
    color: str = "#FFFFFF"
    bold: bool = True
    italic: bool = False
    outline_color: str = "#000000"
    outline_width: int = 0            # no outline by default
    box: bool = False                 # opaque background box behind text
    box_color: str = "#000000"
    box_opacity: int = 60             # % opaque (only when box=True)

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: Optional[dict]) -> "SubtitleStyle":
        if not d:
            return cls()
        f = cls()
        for k, v in d.items():
            if hasattr(f, k):
                setattr(f, k, v)
        return f


# Per-character (text-level) style properties that a run override may carry;
# everything else (outline, box, alignment) is box/global level.
TEXT_PROPS = ("font_family", "font_size", "color", "bold", "italic")


@dataclass
class SubtitleCue:
    id: str
    start_ms: int
    end_ms: int
    text: str
    x: Optional[float] = None         # absolute position as 0..1 fraction of width
    y: Optional[float] = None         # 0..1 fraction of height (None => bottom-center)
    # Rich text: ordered runs covering `text`. Each run overrides text-level
    # props over this cue's base; None style => use the base.
    # None/empty spans => the whole text is one un-overridden run.
    spans: Optional[list] = None
    # This cue's base ("box") style: text base + box-level props. None => use
    # the track's global style. Per-character runs override on top of this.
    box_style: Optional[dict] = None
    # Which source video the (source-time) start/end refer to. None => the
    # timeline's primary source (all pre-multi-source cues).
    source_id: Optional[str] = None

    def runs(self):
        """[(text, override_or_None), ...] covering the full text."""
        if self.spans:
            return [(s.get("text", ""), s.get("style")) for s in self.spans]
        return [(self.text, None)]

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict) -> "SubtitleCue":
        return cls(
            id=str(d.get("id") or uuid.uuid4().hex),
            start_ms=int(d["start_ms"]),
            end_ms=int(d["end_ms"]),
            text=str(d.get("text", "")),
            x=d.get("x"),
            y=d.get("y"),
            spans=d.get("spans"),
            box_style=d.get("box_style"),
            source_id=d.get("source_id") or None,
        )


@dataclass
class SubtitleTrack:
    cues: List[SubtitleCue] = field(default_factory=list)
    style: SubtitleStyle = field(default_factory=SubtitleStyle)

    def is_empty(self) -> bool:
        return not self.cues

    def sorted_cues(self) -> List[SubtitleCue]:
        return sorted(self.cues, key=lambda c: c.start_ms)

    def add(self, start_ms: int, end_ms: int, text: str = "") -> SubtitleCue:
        cue = SubtitleCue(id=uuid.uuid4().hex, start_ms=int(start_ms),
                          end_ms=int(end_ms), text=text)
        self.cues.append(cue)
        return cue

    def remove(self, cue_id: str) -> bool:
        before = len(self.cues)
        self.cues = [c for c in self.cues if c.id != cue_id]
        return len(self.cues) != before

    def get(self, cue_id: str) -> Optional[SubtitleCue]:
        return next((c for c in self.cues if c.id == cue_id), None)

    def base_for(self, cue: SubtitleCue) -> dict:
        """The cue's base (box) style: its own override, or the global style."""
        return dict(cue.box_style) if cue.box_style else self.style.to_dict()

    def to_dict(self) -> dict:
        return {"style": self.style.to_dict(),
                "cues": [c.to_dict() for c in self.cues]}

    @classmethod
    def from_dict(cls, d: Optional[dict]) -> "SubtitleTrack":
        if not d:
            return cls()
        cues = [SubtitleCue.from_dict(c) for c in d.get("cues", [])]
        return cls(cues=cues, style=SubtitleStyle.from_dict(d.get("style")))


def merged_run_style(base: dict, override: Optional[dict]) -> dict:
    """Base global style with a run's text-level overrides applied on top."""
    s = dict(base)
    if override:
        for k in TEXT_PROPS:
            if k in override and override[k] is not None:
                s[k] = override[k]
    return s


def to_srt(track: SubtitleTrack) -> str:
    lines = []
    for i, c in enumerate(track.sorted_cues(), start=1):
        lines.append(str(i))
        lines.append(f"{_srt_time(c.start_ms)} --> {_srt_time(c.end_ms)}")
        lines.append(c.text)
        lines.append("")
    return "\n".join(lines)


BOX_PAD = 6  # background-box padding (ASS Outline value when BorderStyle=3)


def _style_line(name: str, style: SubtitleStyle) -> str:
    # libass: BorderStyle 3 (opaque box) fills with OutlineColour, sized by the
    # Outline value (padding). Box and a separate text outline are mutually
    # exclusive, so box takes over when on.
    if style.box:
        border_style = 3
        outline_val = BOX_PAD
        outline_colour = _ass_color(style.box_color, style.box_opacity)
    else:
        border_style = 1
        outline_val = int(style.outline_width)
        outline_colour = _ass_color(style.outline_color, 100)
    fields = [
        name,
        style.font_family,
        str(int(round(style.font_size * SUBTITLE_PT_TO_PX))),
        _ass_color(style.color, 100),          # PrimaryColour
        _ass_color(style.color, 100),          # SecondaryColour
        outline_colour,                        # OutlineColour (box fill when box)
        _ass_color("#000000", 0),              # BackColour (shadow, transparent)
        "-1" if style.bold else "0",
        "-1" if style.italic else "0",
        "0", "0", "100", "100", "0", "0",      # StrikeOut..Angle
        str(border_style),                     # BorderStyle
        str(outline_val),                      # Outline
        "0",                                   # Shadow
        "2",                                   # Alignment (bottom-center)
        "20", "20", "28",                      # MarginL, R, V
        "1",                                   # Encoding
    ]
    return "Style: " + ",".join(fields)


def to_ass(track: SubtitleTrack, width: int, height: int) -> str:
    width = max(1, int(width))
    height = max(1, int(height))
    cues = track.sorted_cues()

    # A [V4+] Style per distinct cue base (box) style: "Default" for cues using
    # the global style, plus a named style for each cue with its own box style.
    style_lines = [_style_line("Default", track.style)]
    cue_style = {}
    cue_base = {}
    for i, c in enumerate(cues):
        base = track.base_for(c)
        cue_base[c.id] = base
        if c.box_style:
            name = f"Cue{i}"
            style_lines.append(_style_line(name, SubtitleStyle.from_dict(base)))
            cue_style[c.id] = name
        else:
            cue_style[c.id] = "Default"

    out = [
        "[Script Info]",
        "ScriptType: v4.00+",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        f"PlayResX: {width}",
        f"PlayResY: {height}",
        "",
        "[V4+ Styles]",
        ("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
         "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
         "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
         "Alignment, MarginL, MarginR, MarginV, Encoding"),
        *style_lines,
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    for c in cues:
        base = cue_base[c.id]
        prefix = ""
        if c.x is not None and c.y is not None:
            px = int(round(c.x * width))
            py = int(round(c.y * height))
            prefix = f"{{\\an5\\pos({px},{py})}}"  # \an5 = anchor at the center
        body = ""
        for run_text, override in c.runs():
            rs = merged_run_style(base, override)
            tags = (f"{{\\fn{rs['font_family']}\\fs{int(round(rs['font_size'] * SUBTITLE_PT_TO_PX))}"
                    f"\\c{_ass_color(rs['color'], 100)}"
                    f"\\b{1 if rs['bold'] else 0}\\i{1 if rs.get('italic') else 0}}}")
            body += tags + run_text.replace("\r\n", "\\N").replace("\n", "\\N")
        out.append(
            f"Dialogue: 0,{_ass_time(c.start_ms)},{_ass_time(c.end_ms)},"
            f"{cue_style[c.id]},,0,0,0,,{prefix}{body}"
        )
    return "\n".join(out) + "\n"
