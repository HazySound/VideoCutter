/**
 * Non-destructive edit timeline.
 *
 * A timeline is an ordered list of clips, each an in/out range of one of the
 * project's sources (videos). Editing (split / delete / reorder) only rewrites
 * these numbers — instant, never touches pixels. A clip's position on the
 * timeline is *derived* from the durations of the clips before it, so deleting
 * or reordering ripples the rest automatically. Encoding happens only at export.
 *
 * Sources: the first video opened is the *primary* source (the project lives in
 * its data folder); more videos can be added and their clips mixed in. A clip
 * whose source_id is "" belongs to the primary source (old files have no source
 * ids at all).
 *
 * Everything here is plain data + pure functions: an edit returns a NEW
 * timeline (or null when it changed nothing), which makes undo snapshots free
 * and lets the main process and the renderer share the exact same arithmetic.
 * Field names are snake_case because this is also the shape saved in info.json
 * (kept identical to the Python version so existing projects load as they are).
 */

export interface Source {
  id: string
  path: string
  video_id: string
  duration_ms: number
  fps: number
  width: number
  height: number
  /** null = not probed yet */
  has_audio: boolean | null
}

/** Output format every clip is conformed to (resolution + frame rate). */
export interface Canvas {
  width: number
  height: number
  fps: number
}

export interface Clip {
  id: string
  src_in_ms: number
  src_out_ms: number
  src_in_frame: number
  src_out_frame: number
  /** "" = the timeline's primary source */
  source_id: string
}

export interface Timeline {
  fps: number
  clips: Clip[]
  sources: Source[]
  /** id of the primary source ("" until one is registered) */
  primary: string
  canvas: Canvas | null
}

export const newId = (): string => crypto.randomUUID().replace(/-/g, '')

const frameFromMs = (ms: number, fps: number): number => Math.round((ms * fps) / 1000)

// --- sources ---------------------------------------------------------------

/** Normalize a clip/cue source id: ""/null mean the primary source. */
export function sourceKey(tl: Timeline, sourceId?: string | null): string {
  return sourceId || tl.primary
}

export function findSource(tl: Timeline, sourceId?: string | null): Source | undefined {
  const key = sourceKey(tl, sourceId)
  return tl.sources.find((s) => s.id === key)
}

export function primarySource(tl: Timeline): Source | undefined {
  return tl.primary ? findSource(tl, tl.primary) : undefined
}

/** Register (or replace) a source. The first one becomes primary. */
export function addSource(tl: Timeline, src: Source): Timeline {
  const exists = tl.sources.some((s) => s.id === src.id)
  return {
    ...tl,
    sources: exists ? tl.sources.map((s) => (s.id === src.id ? src : s)) : [...tl.sources, src],
    primary: tl.primary || src.id,
  }
}

/**
 * Make `src` the primary source (registering it on first use, refreshing its
 * path/metadata after that) and pin legacy clips to it. Called on every load so
 * files written before sources existed keep working.
 */
export function ensurePrimarySource(tl: Timeline, src: Source): Timeline {
  let out = tl
  if (!tl.primary || tl.primary === src.id) out = addSource(tl, src)
  return { ...out, clips: out.clips.map((c) => (c.source_id ? c : { ...c, source_id: out.primary })) }
}

/** Explicit canvas, else the primary source's own format. */
export function effectiveCanvas(tl: Timeline): Canvas | null {
  if (tl.canvas) return tl.canvas
  const p = primarySource(tl)
  if (p && p.width > 0 && p.height > 0) {
    return { width: p.width, height: p.height, fps: p.fps > 0 ? p.fps : tl.fps }
  }
  return null
}

function fpsFor(tl: Timeline, sourceId: string): number {
  const s = findSource(tl, sourceId)
  return s && s.fps > 0 ? s.fps : tl.fps
}

// --- construction ----------------------------------------------------------

function makeClip(tl: Pick<Timeline, 'fps' | 'sources' | 'primary'>, inMs: number, outMs: number,
                  sourceId = '', id: string = newId()): Clip {
  const fps = fpsFor(tl as Timeline, sourceId)
  inMs = Math.trunc(inMs)
  outMs = Math.trunc(outMs)
  return {
    id,
    src_in_ms: inMs,
    src_out_ms: outMs,
    src_in_frame: frameFromMs(inMs, fps),
    src_out_frame: frameFromMs(outMs, fps),
    source_id: sourceId,
  }
}

/** A fresh timeline holding the entire (primary) source as one clip. */
export function wholeTimeline(durationMs: number, fps: number): Timeline {
  const tl: Timeline = { fps: fps > 0 ? fps : 30, clips: [], sources: [], primary: '', canvas: null }
  return { ...tl, clips: [makeClip(tl, 0, Math.max(0, Math.trunc(durationMs)))] }
}

/** A fresh timeline whose primary source is `src`, shown whole. */
export function timelineForSource(src: Source): Timeline {
  return ensurePrimarySource(wholeTimeline(src.duration_ms, src.fps), src)
}

/** Insert a clip of `sourceId` (must be registered) at `index`. null if invalid. */
export function insertClip(tl: Timeline, index: number, sourceId: string,
                           inMs: number, outMs: number): Timeline | null {
  if (!tl.sources.some((s) => s.id === sourceId) || outMs - inMs < 1) return null
  const at = Math.min(Math.max(Math.trunc(index), 0), tl.clips.length)
  const clips = tl.clips.slice()
  clips.splice(at, 0, makeClip(tl, inMs, outMs, sourceId))
  return { ...tl, clips }
}

export function appendClip(tl: Timeline, sourceId: string, inMs: number, outMs: number): Timeline | null {
  return insertClip(tl, tl.clips.length, sourceId, inMs, outMs)
}

// --- queries / mapping -----------------------------------------------------

export const clipDuration = (c: Clip): number => Math.max(0, c.src_out_ms - c.src_in_ms)

export const totalDuration = (clips: readonly Clip[]): number =>
  clips.reduce((acc, c) => acc + clipDuration(c), 0)

/** Timeline position where the clip at `index` begins. */
export function clipStart(clips: readonly Clip[], index: number): number {
  let acc = 0
  for (let i = 0; i < index; i++) acc += clipDuration(clips[i])
  return acc
}

/** Map a timeline position to the clip showing it and the source time there. */
export function locate(clips: readonly Clip[], timelineMs: number): { index: number; sourceMs: number } | null {
  if (clips.length === 0) return null
  if (timelineMs <= 0) return { index: 0, sourceMs: clips[0].src_in_ms }
  let acc = 0
  for (let i = 0; i < clips.length; i++) {
    const d = clipDuration(clips[i])
    if (timelineMs < acc + d) return { index: i, sourceMs: clips[i].src_in_ms + (timelineMs - acc) }
    acc += d
  }
  const last = clips.length - 1
  return { index: last, sourceMs: clips[last].src_out_ms }
}

/** Map a timeline position to { sourceId (normalized), sourceMs }. */
export function locateSource(tl: Timeline, timelineMs: number): { sourceId: string; sourceMs: number } | null {
  const loc = locate(tl.clips, timelineMs)
  if (!loc) return null
  return { sourceId: sourceKey(tl, tl.clips[loc.index].source_id), sourceMs: loc.sourceMs }
}

/** One stretch of the timeline and the source span it shows. */
export interface Span {
  tlStart: number
  tlEnd: number
  srcStart: number
  srcEnd: number
}

/**
 * Map a source-time range to the timeline piece(s) it covers, in playback
 * order. Contiguous pieces are merged, so:
 *   - unedited timeline → exactly one span equal to the input range
 *   - edited timeline   → one span per stretch the range still appears in
 *   - []                → the range was edited out entirely
 * `sourceId` null/omitted = the primary source.
 */
export function sourceRangeSpans(tl: Timeline, startMs: number, endMs: number,
                                 sourceId?: string | null): Span[] {
  const key = sourceKey(tl, sourceId)
  const [s, e] = startMs <= endMs ? [startMs, endMs] : [endMs, startMs]
  const merged: Span[] = []
  let acc = 0
  for (const c of tl.clips) {
    if (sourceKey(tl, c.source_id) === key) {
      const lo = Math.max(s, c.src_in_ms)
      const hi = Math.min(e, c.src_out_ms)
      if (hi > lo) {
        const piece: Span = { tlStart: acc + (lo - c.src_in_ms), tlEnd: acc + (hi - c.src_in_ms), srcStart: lo, srcEnd: hi }
        const prev = merged[merged.length - 1]
        if (prev && piece.tlStart <= prev.tlEnd + 1) {
          prev.tlEnd = Math.max(prev.tlEnd, piece.tlEnd)
          prev.srcStart = Math.min(prev.srcStart, piece.srcStart)
          prev.srcEnd = Math.max(prev.srcEnd, piece.srcEnd)
        } else {
          merged.push(piece)
        }
      }
    }
    acc += clipDuration(c)
  }
  return merged
}

// --- edits (instant, metadata only; null = nothing changed) ------------------

/** Split the clip under `timelineMs` into two. No-op on a clip boundary. */
export function splitAt(tl: Timeline, timelineMs: number): Timeline | null {
  const loc = locate(tl.clips, timelineMs)
  if (!loc) return null
  const c = tl.clips[loc.index]
  if (loc.sourceMs <= c.src_in_ms || loc.sourceMs >= c.src_out_ms) return null
  const clips = tl.clips.slice()
  clips.splice(loc.index, 1,
    makeClip(tl, c.src_in_ms, loc.sourceMs, c.source_id),
    makeClip(tl, loc.sourceMs, c.src_out_ms, c.source_id))
  return { ...tl, clips }
}

export function deleteClip(tl: Timeline, clipId: string): Timeline | null {
  const clips = tl.clips.filter((c) => c.id !== clipId)
  return clips.length === tl.clips.length ? null : { ...tl, clips }
}

export function moveClip(tl: Timeline, clipId: string, newIndex: number): Timeline | null {
  const i = tl.clips.findIndex((c) => c.id === clipId)
  if (i < 0) return null
  const to = Math.min(Math.max(newIndex, 0), tl.clips.length - 1)
  if (to === i) return null
  const clips = tl.clips.slice()
  const [c] = clips.splice(i, 1)
  clips.splice(to, 0, c)
  return { ...tl, clips }
}

/** Adjust a clip's in/out points (edge trim). Keeps in < out and the clip id. */
export function trimClip(tl: Timeline, clipId: string,
                         edge: { inMs?: number; outMs?: number }): Timeline | null {
  const i = tl.clips.findIndex((c) => c.id === clipId)
  if (i < 0) return null
  const c = tl.clips[i]
  const inMs = edge.inMs ?? c.src_in_ms
  const outMs = edge.outMs ?? c.src_out_ms
  if (outMs - inMs < 1) return null
  const clips = tl.clips.slice()
  clips[i] = makeClip(tl, inMs, outMs, c.source_id, c.id)
  return { ...tl, clips }
}

// --- loading saved data ------------------------------------------------------

type Raw = Record<string, unknown>
const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown, fallback = 0): number => (Number.isFinite(Number(v)) && v !== null ? Number(v) : fallback)

function sourceFromRaw(d: Raw): Source {
  return {
    id: String(d.id || newId()),
    path: String(d.path || ''),
    video_id: String(d.video_id || ''),
    duration_ms: Math.trunc(num(d.duration_ms)),
    fps: num(d.fps),
    width: Math.trunc(num(d.width)),
    height: Math.trunc(num(d.height)),
    has_audio: typeof d.has_audio === 'boolean' ? d.has_audio : null,
  }
}

function canvasFromRaw(d: unknown): Canvas | null {
  if (!isObj(d)) return null
  const c = { width: Math.trunc(num(d.width)), height: Math.trunc(num(d.height)), fps: num(d.fps) }
  return c.width > 0 && c.height > 0 && c.fps > 0 ? c : null
}

/**
 * Read a saved timeline (the `timeline` field of info.json), tolerating missing
 * and unknown fields. No clips saved → the whole video as one clip. Files
 * without `sources` (pre-multi-source) load with none; the caller pins the
 * primary with ensurePrimarySource().
 */
export function timelineFromSaved(data: unknown, fallbackDurationMs: number, fps: number): Timeline {
  if (!isObj(data) || !Array.isArray(data.clips) || data.clips.length === 0) {
    return wholeTimeline(fallbackDurationMs, fps)
  }
  const clips: Clip[] = data.clips.filter(isObj).map((d) => ({
    id: String(d.id || newId()),
    src_in_ms: Math.trunc(num(d.src_in_ms)),
    src_out_ms: Math.trunc(num(d.src_out_ms)),
    src_in_frame: Math.trunc(num(d.src_in_frame)),
    src_out_frame: Math.trunc(num(d.src_out_frame)),
    source_id: String(d.source_id || ''),
  }))
  const sources = (Array.isArray(data.sources) ? data.sources : []).filter(isObj).map(sourceFromRaw)
  const savedFps = num(data.fps) > 0 ? num(data.fps) : fps
  const primary = typeof data.primary === 'string' && sources.some((s) => s.id === data.primary)
    ? data.primary
    : (sources[0]?.id ?? '')
  return { fps: savedFps > 0 ? savedFps : 30, clips, sources, primary, canvas: canvasFromRaw(data.canvas) }
}
