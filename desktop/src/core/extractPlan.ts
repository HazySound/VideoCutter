/** Planning for per-segment extraction against an edited timeline. */
import { locate, newId, sourceKey, sourceRangeSpans, type Clip, type Timeline } from './timeline'

export const REASON_DELETED = '편집으로 삭제된 구간'
export const REASON_SPLIT = '편집으로 나뉜 구간(이어붙이기 미지원)'

/** True when the timeline is the whole primary source uncut (edited == original). */
// (tolerance: the old program measured a video's length with another tool, a few 1/100 s apart)
export function coversWholeSource(tl: Timeline | null, durationMs: number, tolMs = 50): boolean {
  if (!tl || tl.clips.length !== 1) return false
  const c = tl.clips[0]
  if (sourceKey(tl, c.source_id) !== tl.primary) return false
  return c.src_in_ms <= 0 && c.src_out_ms >= Math.trunc(durationMs) - tolMs
}

/**
 * A timeline covering just [startMs, endMs) of a source (default: primary) as
 * it appears in the edit — the clip pieces it overlaps, in timeline order — so
 * a per-segment encode matches the full edit exactly (a deleted middle stays
 * deleted). Keeps sources/canvas so it exports the same way.
 */
export function miniTimelineFor(tl: Timeline, startMs: number, endMs: number,
                                sourceId?: string | null): Timeline {
  const key = sourceKey(tl, sourceId)
  const clips: Clip[] = []
  for (const c of tl.clips) {
    if (sourceKey(tl, c.source_id) !== key) continue
    const lo = Math.max(Math.trunc(startMs), c.src_in_ms)
    const hi = Math.min(Math.trunc(endMs), c.src_out_ms)
    if (hi > lo) {
      clips.push({ id: newId(), src_in_ms: lo, src_out_ms: hi, src_in_frame: 0, src_out_frame: 0, source_id: c.source_id })
    }
  }
  return { ...tl, clips }
}

/**
 * The primary-source range shown by the timeline range [aMs, bMs) — what a
 * marked stretch of the timeline becomes as an extract-list entry. null when
 * the stretch isn't one continuous piece of the primary video (it crosses a
 * removed part, a reordered clip, or another video).
 */
export function timelineRangeToSource(tl: Timeline, aMs: number, bMs: number): { startMs: number; endMs: number } | null {
  const [s, e] = aMs <= bMs ? [aMs, bMs] : [bMs, aMs]
  const first = locate(tl.clips, s)
  const last = locate(tl.clips, e - 1) // the frame just before the end, so an end on a cut stays in its clip
  if (e - s < 1 || !first || !last) return null
  const startMs = first.sourceMs
  const endMs = last.sourceMs + 1
  if (endMs - startMs !== e - s) return null // something between the two ends was removed
  const spans = sourceRangeSpans(tl, startMs, endMs)
  const onPrimary = [first, last].every((l) => sourceKey(tl, tl.clips[l.index].source_id) === tl.primary)
  return onPrimary && spans.length === 1 && spans[0].tlStart === s && spans[0].tlEnd === e ? { startMs, endMs } : null
}

/**
 * Timeline position of a moment of the primary video, or null if the edit
 * removed it. A moment exactly on a cut belongs to the clip that starts there
 * (`edge: 'start'`) or the one that ends there (`edge: 'end'`).
 */
export function sourceTimeOnTimeline(tl: Timeline, sourceMs: number, edge: 'start' | 'end'): number | null {
  let acc = 0
  for (const c of tl.clips) {
    const inside = edge === 'start'
      ? c.src_in_ms <= sourceMs && sourceMs < c.src_out_ms
      : c.src_in_ms < sourceMs && sourceMs <= c.src_out_ms
    if (inside && sourceKey(tl, c.source_id) === tl.primary) return acc + (sourceMs - c.src_in_ms)
    acc += c.src_out_ms - c.src_in_ms
  }
  return null
}

/** Where a primary-source range sits on the timeline (first to last piece). null = edited out. */
export function sourceRangeOnTimeline(tl: Timeline, startMs: number, endMs: number): { start: number; end: number; pieces: number } | null {
  const spans = sourceRangeSpans(tl, startMs, endMs)
  return spans.length === 0 ? null : { start: spans[0].tlStart, end: spans[spans.length - 1].tlEnd, pieces: spans.length }
}

export interface RangeLike {
  title: string
  start_ms: number
  end_ms: number
}

/**
 * Map each extract segment onto the timeline. `jobs` are the segments that
 * land in exactly one piece (with that piece's timeline range); `skipped`
 * lists the rest with the reason.
 */
export function planExtract<S extends RangeLike>(tl: Timeline, segments: readonly S[]): {
  jobs: { segment: S; tlStart: number; tlEnd: number }[]
  skipped: { title: string; reason: string }[]
} {
  const jobs: { segment: S; tlStart: number; tlEnd: number }[] = []
  const skipped: { title: string; reason: string }[] = []
  for (const s of segments) {
    const spans = sourceRangeSpans(tl, s.start_ms, s.end_ms)
    if (spans.length === 0) skipped.push({ title: s.title, reason: REASON_DELETED })
    else if (spans.length > 1) skipped.push({ title: s.title, reason: REASON_SPLIT })
    else jobs.push({ segment: s, tlStart: spans[0].tlStart, tlEnd: spans[0].tlEnd })
  }
  return { jobs, skipped }
}
