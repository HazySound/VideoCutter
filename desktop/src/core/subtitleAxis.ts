/**
 * Subtitles on the edited timeline.
 *
 * Cues are stored in ORIGINAL source time so they stay glued to their footage
 * when clips are cut, removed or reordered. The playhead, the list, the preview
 * and the burned output all live in timeline (edited) time. Every conversion
 * between the two goes through this file.
 */
import type { Cue, SubtitleTrack } from './subtitle'
import { findSource, locate, newId, sourceKey, sourceRangeSpans, type Timeline } from './timeline'

/** a cue never gets shorter than this when its times are edited */
export const MIN_CUE_MS = 100
/** length of a newly added cue */
export const NEW_CUE_MS = 2000

/** One stretch of the timeline during which a cue shows. */
export interface CuePiece {
  cue: Cue
  tlStart: number
  tlEnd: number
  srcStart: number
  srcEnd: number
  /** index of this piece / how many pieces the cue is in */
  part: number
  parts: number
}

/** Where a cue shows on the timeline: one piece normally, several if reordering scattered it, none if cut away. */
export function cuePieces(tl: Timeline, cue: Cue): CuePiece[] {
  const spans = sourceRangeSpans(tl, cue.start_ms, cue.end_ms, cue.source_id)
  return spans.map((s, part) => ({ cue, ...s, part, parts: spans.length }))
}

/** Every piece of every cue (unsorted) — what the timeline strips, the preview and snapping use. */
export const trackPieces = (track: SubtitleTrack, tl: Timeline): CuePiece[] =>
  track.cues.flatMap((c) => cuePieces(tl, c))

/** A cue's extent on the timeline (first piece start … last piece end); null = its footage was cut away. */
export function cueDisplayRange(tl: Timeline, cue: Cue): { start: number; end: number } | null {
  const pieces = cuePieces(tl, cue)
  return pieces.length ? { start: pieces[0].tlStart, end: pieces[pieces.length - 1].tlEnd } : null
}

/** A list row: one per timeline piece; `piece: null` = the cue's footage was cut away (shown last). */
export interface CueRow {
  key: string
  cue: Cue
  piece: CuePiece | null
}

/** List rows in timeline order; cues whose footage was cut away come last. */
export function cueRows(track: SubtitleTrack, tl: Timeline): CueRow[] {
  const shown: CueRow[] = []
  const hidden: CueRow[] = []
  for (const cue of track.cues) {
    const pieces = cuePieces(tl, cue)
    if (pieces.length === 0) hidden.push({ key: `${cue.id}#x`, cue, piece: null })
    for (const piece of pieces) shown.push({ key: `${cue.id}#${piece.part}`, cue, piece })
  }
  shown.sort((a, b) => a.piece!.tlStart - b.piece!.tlStart)
  return [...shown, ...hidden]
}

/**
 * The track as it plays in `tl`: cue times become timeline times. A cue split
 * across clips becomes several cues, one cut away disappears. For burn-in.
 */
export function trackToTimeline(track: SubtitleTrack, tl: Timeline): SubtitleTrack {
  return {
    style: track.style,
    cues: trackPieces(track, tl).map((p) => ({ ...p.cue, start_ms: p.tlStart, end_ms: p.tlEnd })),
  }
}

/** The source moment shown at a timeline position, as a cue START (the frame at that position). */
export function startAt(tl: Timeline, timelineMs: number): { sourceId: string; ms: number } | null {
  const loc = locate(tl.clips, Math.trunc(timelineMs))
  return loc && { sourceId: sourceKey(tl, tl.clips[loc.index].source_id), ms: loc.sourceMs }
}

/**
 * The source moment for a cue END at a timeline position: the end of the frame
 * just before it — so an end sitting exactly on a cut stays with the clip that
 * ends there instead of jumping to the next clip's footage.
 */
export function endAt(tl: Timeline, timelineMs: number): { sourceId: string; ms: number } | null {
  const loc = locate(tl.clips, Math.max(0, Math.trunc(timelineMs) - 1))
  return loc && { sourceId: sourceKey(tl, tl.clips[loc.index].source_id), ms: loc.sourceMs + 1 }
}

/** A new cue starting at the playhead (2s long, or up to the end of that video). null = nothing there. */
export function newCueAt(tl: Timeline, timelineMs: number, text: string): Cue | null {
  const at = startAt(tl, timelineMs)
  if (!at) return null
  const duration = findSource(tl, at.sourceId)?.duration_ms ?? 0
  let end = at.ms + NEW_CUE_MS
  if (duration > 0) end = Math.min(end, duration)
  if (end <= at.ms) end = at.ms + 1000
  return {
    id: newId(), start_ms: at.ms, end_ms: end, text, x: null, y: null, spans: null, box_style: null,
    source_id: at.sourceId === tl.primary ? null : at.sourceId,
  }
}

/** Set either / both ends (source time), keeping the cue at least MIN_CUE_MS long: the end that moved gives way. */
export function withTimes(cue: Cue, startMs: number | null, endMs: number | null): Cue {
  let start = startMs === null ? cue.start_ms : Math.max(0, Math.trunc(startMs))
  let end = endMs === null ? cue.end_ms : Math.max(0, Math.trunc(endMs))
  if (end <= start) {
    if (endMs === null) start = Math.max(0, end - MIN_CUE_MS)
    else end = start + MIN_CUE_MS
  }
  return { ...cue, start_ms: start, end_ms: end }
}

/**
 * Delete a cue — or, given a source range, only the part of it inside
 * [srcStart, srcEnd): that is what the ✕ on one row of a scattered cue does.
 * A front part pulls the start in, a back part the end, a middle part splits
 * the cue in two. null = nothing changed.
 */
export function deleteCueSpan(track: SubtitleTrack, cueId: string,
                              srcStart?: number, srcEnd?: number): SubtitleTrack | null {
  const cue = track.cues.find((c) => c.id === cueId)
  if (!cue) return null
  const others = track.cues.filter((c) => c.id !== cueId)
  if (srcStart === undefined || srcEnd === undefined || (srcStart <= cue.start_ms && srcEnd >= cue.end_ms)) {
    return { ...track, cues: others }
  }
  const from = Math.max(Math.trunc(srcStart), cue.start_ms)
  const to = Math.min(Math.trunc(srcEnd), cue.end_ms)
  if (to <= from) return null
  const replace = (...parts: Cue[]): SubtitleTrack => ({
    ...track,
    cues: track.cues.flatMap((c) => (c.id === cueId ? parts : [c])),
  })
  if (from <= cue.start_ms) return replace({ ...cue, start_ms: to })
  if (to >= cue.end_ms) return replace({ ...cue, end_ms: from })
  return replace({ ...cue, end_ms: from }, structuredClone({ ...cue, id: newId(), start_ms: to }))
}

/**
 * One-time upgrade of a track saved by an old version, whose cue times were
 * timeline times: turn them into source times against the timeline they were
 * made on.
 */
export function migrateToSourceAxis(track: SubtitleTrack, tl: Timeline): SubtitleTrack {
  return {
    ...track,
    cues: track.cues.map((c) => {
      const start = startAt(tl, c.start_ms)?.ms ?? c.start_ms
      const end = startAt(tl, c.end_ms)?.ms ?? c.end_ms
      return { ...c, start_ms: start, end_ms: end <= start ? start + MIN_CUE_MS : end }
    }),
  }
}
