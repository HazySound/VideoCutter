"""Render a subtitle cue to a PIL image for the on-video overlay (WYSIWYG).

Supports per-character (run) styling — different font size / color / weight
within one cue — over a global base style, plus box-level outline + background.
Approximates the ASS/libass look so the overlay matches the burned result.
"""
from PIL import Image, ImageDraw, ImageFont

from config import FONT_FAMILY, SUBTITLE_PT_TO_PX
from core.fonts import font_path_for
from core.subtitle import merged_run_style


def _rgb(hex_color: str):
    h = (hex_color or "#FFFFFF").lstrip("#")
    if len(h) != 6:
        h = "FFFFFF"
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


# PIL's truetype(size) renders glyphs noticeably larger than libass renders the
# same ASS Fontsize, so the WYSIWYG preview looked bigger than the burned result.
# Scale the preview's font down by this factor so it matches what export bakes in.
LIBASS_SIZE_RATIO = 0.85


def _font(style: dict, scale: float):
    size = max(6, int(round(style.get("font_size", 36)
                            * SUBTITLE_PT_TO_PX * scale * LIBASS_SIZE_RATIO)))
    path = font_path_for(style.get("font_family", FONT_FAMILY), style.get("bold"))
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()


def render_runs(runs, base: dict, scale: float) -> Image.Image:
    """runs: [(text, override_or_None), ...]. base: global style dict."""
    # Break runs into lines, each a list of (segment_text, merged_style).
    lines = [[]]
    for text, override in runs:
        st = merged_run_style(base, override)
        parts = (text if text else "").split("\n")
        for i, p in enumerate(parts):
            if i > 0:
                lines.append([])
            if p:
                lines[-1].append((p, st))
    if not any(lines):
        lines = [[(" ", base)]]

    # Box and a separate text outline are mutually exclusive (matches libass).
    box_on = base.get("box")
    ow = base.get("outline_width", 0)
    stroke = (int(round(ow * scale)) if ow and ow > 0 else 0) if not box_on else 0
    stroke_fill = _rgb(base.get("outline_color", "#000000"))
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))

    # Measure each line by FONT METRICS (advance width + ascent/descent), not the
    # ink bounding box — so centering stays stable across fonts with different
    # side bearings and line heights.
    measured = []  # [(line_w, ascent, descent, [(seg, font, color, advance)])]
    for segs in lines:
        if not segs:
            segs = [(" ", base)]
        items = []
        lw = 0.0
        ascent = descent = 0
        for seg, st in segs:
            f = _font(st, scale)
            adv = probe.textlength(seg or " ", font=f)
            asc, dsc = f.getmetrics()
            items.append((seg, f, _rgb(st.get("color", "#FFFFFF")), adv))
            lw += adv
            ascent = max(ascent, asc)
            descent = max(descent, dsc)
        measured.append((lw, ascent, descent, items))

    text_w = max((m[0] for m in measured), default=1.0)
    text_h = sum(m[1] + m[2] for m in measured)

    # Draw on a scratch canvas, then CROP to the real ink. Font ascent/descent
    # reserve space for Latin risers/descenders that Hangul never uses, which
    # left a big gap below the text (oversized box, text floating high). Cropping
    # to the glyphs + even padding => the box hugs the text and centers it.
    edge = stroke + 2
    tw = int(round(text_w)) + edge * 2
    th = int(round(text_h)) + edge * 2
    scratch = Image.new("RGBA", (max(1, tw), max(1, th)), (0, 0, 0, 0))
    sd = ImageDraw.Draw(scratch)
    y = edge
    for lw, ascent, descent, items in measured:
        x = edge + (text_w - lw) / 2.0  # center each line (advance-based)
        baseline = y + ascent           # segments share one baseline
        for seg, font, color, adv in items:
            sd.text((x, baseline), seg, font=font, fill=color + (255,), anchor="ls",
                    stroke_width=stroke, stroke_fill=stroke_fill + (255,))
            x += adv
        y += ascent + descent

    ink = scratch.getbbox() or (0, 0, tw, th)
    cropped = scratch.crop(ink)

    pad = max(4, int(round(base.get("font_size", 36)
                           * SUBTITLE_PT_TO_PX * scale * LIBASS_SIZE_RATIO * 0.22)))
    W = cropped.width + pad * 2
    H = cropped.height + pad * 2
    img = Image.new("RGBA", (max(1, W), max(1, H)), (0, 0, 0, 0))
    if base.get("box"):
        op = max(0, min(100, base.get("box_opacity", 60)))
        bc = _rgb(base.get("box_color", "#000000")) + (int(op / 100 * 255),)
        ImageDraw.Draw(img).rectangle([0, 0, W - 1, H - 1], fill=bc)
    img.paste(cropped, (pad, pad), cropped)
    return img


def render_cue(text: str, style: dict, scale: float) -> Image.Image:
    """Single-style convenience wrapper."""
    return render_runs([(text, None)], style, scale)
