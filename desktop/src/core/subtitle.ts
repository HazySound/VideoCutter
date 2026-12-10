/**
 * Subtitles: the data model, per-character styling, and the .ass text burned
 * into exports.
 *
 * A cue is a stretch of time with text, an optional position, and styling in
 * three layers — a character run's own override > the cue's `box_style` > the
 * track's global style. The saved shape (the `subtitles` field of info.json) is
 * the one the Python version wrote, unchanged.
 *
 * Cue times are moments of the ORIGINAL video; see subtitleAxis.ts for how they
 * land on the edited timeline.
 */
import { newId } from './timeline'

export const FONT_FAMILY = 'Pretendard'
/** font_size is in points; the burned text is this many pixels per point (whatever the video size) */
export const PT_TO_PX = 96 / 72
export const MIN_FONT_SIZE = 8
export const MAX_FONT_SIZE = 300

export interface SubtitleStyle {
  font_family: string
  font_size: number
  color: string
  bold: boolean
  italic: boolean
  outline_color: string
  /** 0 = no outline. Ignored while `box` is on (libass draws one or the other). */
  outline_width: number
  /** a filled box behind the text */
  box: boolean
  box_color: string
  /** how opaque the box is, in % (100 = solid) */
  box_opacity: number
}

export const DEFAULT_STYLE: SubtitleStyle = {
  font_family: FONT_FAMILY, font_size: 36, color: '#FFFFFF', bold: true, italic: false,
  outline_color: '#000000', outline_width: 0, box: false, box_color: '#000000', box_opacity: 60,
}

/** What a run of characters may override; outline and box belong to the whole cue. */
export const TEXT_PROPS = ['font_family', 'font_size', 'color', 'bold', 'italic'] as const
export type TextStyle = Partial<Pick<SubtitleStyle, (typeof TEXT_PROPS)[number]>>

export interface TextSpan {
  text: string
  style: TextStyle | null
}

export interface Cue {
  id: string
  start_ms: number
  end_ms: number
  text: string
  /** centre of the text as a fraction of the picture; both null = bottom centre */
  x: number | null
  y: number | null
  /** runs covering `text`; null = no per-character styling */
  spans: TextSpan[] | null
  /** this cue's own base style; null = follow the track's global style */
  box_style: SubtitleStyle | null
  /** which source video the times refer to; null = the primary one */
  source_id: string | null
}

export interface SubtitleTrack {
  style: SubtitleStyle
  cues: Cue[]
}

export const emptyTrack = (): SubtitleTrack => ({ style: { ...DEFAULT_STYLE }, cues: [] })

/**
 * Two tracks as one, for burning both in a single pass: `under`'s cues come
 * first (drawn below) and carry its look themselves, since the result keeps
 * `over`'s global style.
 */
export const mergeTracks = (over: SubtitleTrack, under: SubtitleTrack): SubtitleTrack => ({
  style: over.style,
  cues: [...under.cues.map((c) => ({ ...c, box_style: c.box_style ?? under.style })), ...over.cues],
})

// --- loading saved data ------------------------------------------------------

type Raw = Record<string, unknown>
const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Unknown keys are dropped, missing or mistyped ones take the default. */
export function styleFromSaved(d: unknown): SubtitleStyle {
  const out: Record<string, unknown> = { ...DEFAULT_STYLE }
  if (isObj(d)) {
    for (const [k, fallback] of Object.entries(DEFAULT_STYLE)) {
      if (typeof d[k] === typeof fallback) out[k] = d[k]
    }
  }
  return out as unknown as SubtitleStyle
}

function textStyleFromSaved(d: unknown): TextStyle | null {
  if (!isObj(d)) return null
  const out: Record<string, unknown> = {}
  for (const k of TEXT_PROPS) {
    if (typeof d[k] === typeof DEFAULT_STYLE[k]) out[k] = d[k]
  }
  return Object.keys(out).length ? (out as TextStyle) : null
}

function cueFromSaved(d: Raw): Cue | null {
  const start = Number(d.start_ms)
  const end = Number(d.end_ms)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  const text = String(d.text ?? '')
  const spans = Array.isArray(d.spans) && d.spans.length
    ? d.spans.filter(isObj).map((s) => ({ text: String(s.text ?? ''), style: textStyleFromSaved(s.style) }))
    : null
  return {
    id: String(d.id || newId()),
    start_ms: Math.trunc(start),
    end_ms: Math.trunc(end),
    text,
    x: typeof d.x === 'number' ? d.x : null,
    y: typeof d.y === 'number' ? d.y : null,
    // spans that no longer spell the text are useless — fall back to plain text
    spans: spans && spans.map((s) => s.text).join('') === text ? spans : null,
    box_style: isObj(d.box_style) ? styleFromSaved(d.box_style) : null,
    source_id: typeof d.source_id === 'string' && d.source_id ? d.source_id : null,
  }
}

/** Read the `subtitles` field of info.json, tolerating missing and unknown fields. */
export function trackFromSaved(data: unknown): SubtitleTrack {
  if (!isObj(data)) return emptyTrack()
  const cues = (Array.isArray(data.cues) ? data.cues : []).filter(isObj).map(cueFromSaved)
  return { style: styleFromSaved(data.style), cues: cues.filter((c): c is Cue => c !== null) }
}

// --- resolving styles ----------------------------------------------------------

/** The cue's base style: its own, or the track's global one. */
export const baseFor = (track: SubtitleTrack, cue: Cue): SubtitleStyle => cue.box_style ?? track.style

/** A run's final style: the base with the run's overrides on top. */
export const runStyle = (base: SubtitleStyle, override: TextStyle | null): SubtitleStyle =>
  (override ? { ...base, ...override } : base)

export const runsOf = (cue: Cue): TextSpan[] =>
  (cue.spans?.length ? cue.spans : [{ text: cue.text, style: null }])

/** Every font family the track uses (global, per cue, per run). */
export function fontsUsed(track: SubtitleTrack): Set<string> {
  const out = new Set<string>([track.style.font_family || FONT_FAMILY])
  for (const c of track.cues) {
    out.add(baseFor(track, c).font_family)
    for (const s of c.spans ?? []) if (s.style?.font_family) out.add(s.style.font_family)
  }
  return out
}

// --- per-character styling -------------------------------------------------------
// Positions are string indexes (UTF-16 units), the same ones a <textarea> selection reports.

const sameStyle = (a: TextStyle | null, b: TextStyle | null): boolean =>
  JSON.stringify(a ?? null, a ? Object.keys(a).sort() : undefined) ===
  JSON.stringify(b ?? null, b ? Object.keys(b).sort() : undefined)

/** One entry per character of the cue's text. */
export function charStyles(cue: Pick<Cue, 'text' | 'spans'>): (TextStyle | null)[] {
  const out: (TextStyle | null)[] = []
  for (const s of cue.spans ?? []) for (let i = 0; i < s.text.length; i++) out.push(s.style)
  while (out.length < cue.text.length) out.push(null)
  return out.slice(0, cue.text.length)
}

/** Back to runs: neighbours with the same style merge; no styling at all → null. */
export function spansFromChars(text: string, styles: readonly (TextStyle | null)[]): TextSpan[] | null {
  const spans: TextSpan[] = []
  for (let i = 0; i < text.length; i++) {
    const style = styles[i] && Object.keys(styles[i]!).length ? styles[i]! : null
    const last = spans[spans.length - 1]
    if (last && sameStyle(last.style, style)) last.text += text[i]
    else spans.push({ text: text[i], style })
  }
  return spans.some((s) => s.style) ? spans : null
}

/**
 * The text was edited: keep each surviving character's styling. Typed characters
 * are styled only when they land inside a styled run (same style on both sides).
 */
export function retext(cue: Pick<Cue, 'text' | 'spans'>, text: string): TextSpan[] | null {
  if (!cue.spans) return null
  const old = charStyles(cue)
  let head = 0
  while (head < text.length && head < cue.text.length && text[head] === cue.text[head]) head++
  let tail = 0
  while (tail < text.length - head && tail < cue.text.length - head &&
         text[text.length - 1 - tail] === cue.text[cue.text.length - 1 - tail]) tail++
  const before = head > 0 ? old[head - 1] : null
  const after = tail > 0 ? old[cue.text.length - tail] : null
  const typed = before && sameStyle(before, after) ? before : null
  const styles = [
    ...old.slice(0, head),
    ...Array<TextStyle | null>(text.length - head - tail).fill(typed),
    ...old.slice(cue.text.length - tail),
  ]
  return spansFromChars(text, styles)
}

/** Override some properties on the characters [from, to). */
export function styleRange(cue: Pick<Cue, 'text' | 'spans'>, from: number, to: number, change: TextStyle): TextSpan[] | null {
  const styles = charStyles(cue)
  for (let i = Math.max(0, from); i < Math.min(to, styles.length); i++) styles[i] = { ...styles[i], ...change }
  return spansFromChars(cue.text, styles)
}

/** Remove the overrides on the characters [from, to). */
export function clearRange(cue: Pick<Cue, 'text' | 'spans'>, from: number, to: number): TextSpan[] | null {
  const styles = charStyles(cue)
  for (let i = Math.max(0, from); i < Math.min(to, styles.length); i++) styles[i] = null
  return spansFromChars(cue.text, styles)
}

// --- .ass ------------------------------------------------------------------------

/** padding of the background box (the ASS Outline value when BorderStyle=3) */
export const BOX_PAD = 6
/** the default position: bottom centre, this many pixels above the bottom edge */
export const MARGIN_V = 28
export const MARGIN_H = 20

/** #RRGGBB → ASS &HAABBGGRR (opaquePct: 100 = solid, 0 = invisible). */
export function assColor(hex: string, opaquePct = 100): string {
  const h = /^#?([0-9a-fA-F]{6})$/.exec(hex ?? '')?.[1] ?? 'FFFFFF'
  const a = Math.round((1 - Math.max(0, Math.min(100, opaquePct)) / 100) * 255)
  const two = (n: number): string => n.toString(16).toUpperCase().padStart(2, '0')
  return `&H${two(a)}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase()
}

/** H:MM:SS.cc (centiseconds, rounded down). */
export function assTime(ms: number): string {
  const cs = Math.floor(Math.max(0, Math.trunc(ms)) / 10)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${Math.floor(cs / 360000)}:${two(Math.floor(cs / 6000) % 60)}:${two(Math.floor(cs / 100) % 60)}.${two(cs % 100)}`
}

const assFontSize = (style: SubtitleStyle): number => Math.round(style.font_size * PT_TO_PX)

function styleLine(name: string, s: SubtitleStyle, font: FontLookup): string {
  // BorderStyle 3 fills a box with OutlineColour, padded by the Outline value;
  // a box and a text outline can't both be drawn, so the box wins.
  return 'Style: ' + [
    name, font(s.font_family, s.bold).name, assFontSize(s),
    assColor(s.color), assColor(s.color),
    s.box ? assColor(s.box_color, s.box_opacity) : assColor(s.outline_color),
    assColor('#000000', 0),
    s.bold ? -1 : 0, s.italic ? -1 : 0,
    0, 0, 100, 100, 0, 0,
    s.box ? 3 : 1, s.box ? BOX_PAD : Math.trunc(s.outline_width),
    0, 2, MARGIN_H, MARGIN_H, MARGIN_V, 1,
  ].join(',')
}

/** Text typed by the user must never be read as an override tag or an escape. */
const assText = (text: string): string => text
  .replace(/\\(?=[Nnh{}])/g, '＼')
  .replace(/[{}]/g, (m) => `\\${m}`)
  .replace(/\r\n|\n/g, '\\N')

/**
 * How the script should ask for a font. `name` = what the renderer finds its file by
 * (see FontInfo.assFamily). `fakeBold` = bold is wanted but the family has no bold file.
 */
export type FontLookup = (family: string, bold: boolean) => { name: string; fakeBold: boolean }

/**
 * Half the extra stroke the preview (Chromium) draws for a bold with no bold file,
 * in output pixels: 1/24 em at 9px, easing to 1/32 em from 36px up (measured; it is
 * Skia's fake bold). libass's own fake bold is about half of that, so the script
 * draws it itself, as a border in the text's colour.
 */
function fakeBoldBorder(s: SubtitleStyle): number {
  const em = assFontSize(s) * 0.85 // the preview's EM_PER_LINE
  const t = Math.max(0, Math.min(1, (em - 9) / 27))
  return Math.round(em * (1 / 24 + t * (1 / 32 - 1 / 24)) / 2 * 100) / 100
}

/** The .ass script for a track whose cue times are already those of the output video. */
export function toAss(track: SubtitleTrack, width: number, height: number, font: FontLookup = (name) => ({ name, fakeBold: false })): string {
  const w = Math.max(1, Math.trunc(width))
  const h = Math.max(1, Math.trunc(height))
  const cues = track.cues.slice().sort((a, b) => a.start_ms - b.start_ms)
  const styles = [styleLine('Default', track.style, font)]
  const events = cues.flatMap((c, i) => {
    const base = baseFor(track, c)
    let styleName = 'Default'
    if (c.box_style) {
      styleName = `Cue${i}`
      styles.push(styleLine(styleName, base, font))
    }
    // \an5 = the position is the centre of the text
    const pos = c.x !== null && c.y !== null ? `{\\an5\\pos(${Math.round(c.x * w)},${Math.round(c.y * h)})}` : ''
    const runs = runsOf(c).map((run) => {
      const s = runStyle(base, run.style)
      const f = font(s.font_family, s.bold)
      return { s, f, text: assText(run.text), extra: f.fakeBold ? fakeBoldBorder(s) : 0 }
    })
    const faked = runs.some((r) => r.extra > 0)
    const outline = base.box ? 0 : Math.trunc(base.outline_width)
    /** border: undefined = leave the style's; else this width (in the text's colour when `fill`) */
    const line = (layer: number, style: string, border: (extra: number) => number | undefined, fill: boolean): string =>
      `Dialogue: ${layer},${assTime(c.start_ms)},${assTime(c.end_ms)},${style},,0,0,0,,${pos}` + runs.map(({ s, f, text, extra }) => {
        const b = border(extra)
        const edge = b === undefined ? '' : `\\bord${b}` + (fill ? `\\3c${assColor(s.color)}` : '')
        return `{\\fn${f.name}\\fs${assFontSize(s)}\\c${assColor(s.color)}\\b${s.bold && !f.fakeBold ? 1 : 0}\\i${s.italic ? 1 : 0}${edge}}${text}`
      }).join('')
    if (!faked) return [line(0, styleName, () => undefined, false)]
    // nothing around the text: the thickening border is all there is
    if (!base.box && outline === 0) return [line(0, styleName, (extra) => extra, true)]
    // an outline or a box sits around the text: draw that (grown by the thickening) underneath,
    // and the thickened text again on top of it
    let top = styleName
    if (base.box) {
      top = `${styleName}Text`
      styles.push(styleLine(top, { ...base, box: false, outline_width: 0 }, font))
    }
    return [
      line(0, styleName, (extra) => (base.box ? undefined : outline + extra), false),
      line(1, top, (extra) => extra, true),
    ]
  })
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, ' +
      'Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, ' +
      'MarginL, MarginR, MarginV, Encoding',
    ...styles,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
  ].join('\n') + '\n'
}
