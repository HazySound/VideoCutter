import { expect, test } from 'vitest'
import {
  addSource, appendClip, clipDuration, deleteClip, effectiveCanvas, ensurePrimarySource, findSource,
  insertClip, locate, locateSource, moveClip, primarySource, sourceRangeSpans, splitAt,
  timelineForSource, timelineFromSaved, totalDuration, trimClip, wholeTimeline,
  type Source, type Timeline,
} from '../src/core/timeline'

const must = <T>(v: T | null): T => {
  expect(v).not.toBeNull()
  return v as T
}

/** [0-1000][1000-2000][2000-3000] of a 3s source at 30fps. */
const threeClips = (): Timeline => must(splitAt(must(splitAt(wholeTimeline(3000, 30), 1000)), 2000))

/** Timeline ranges a source range maps to, as [start, end] pairs. */
const ranges = (tl: Timeline, s: number, e: number, src?: string): number[][] =>
  sourceRangeSpans(tl, s, e, src).map((p) => [p.tlStart, p.tlEnd])

const A: Source = { id: 'a', path: 'C:/a.mp4', video_id: 'sha1p:a', duration_ms: 3000, fps: 30, width: 1920, height: 1080, has_audio: true }
const B: Source = { id: 'b', path: 'C:/b.mp4', video_id: 'sha1p:b', duration_ms: 5000, fps: 25, width: 1280, height: 720, has_audio: false }

/** A whole (3s), then B[1000-2000]. */
const twoSources = (): Timeline => must(appendClip(addSource(timelineForSource(A), B), 'b', 1000, 2000))

test('whole timeline and fallback when nothing is saved', () => {
  const tl = wholeTimeline(5000, 25)
  expect(tl.clips).toHaveLength(1)
  expect(totalDuration(tl.clips)).toBe(5000)
  expect(tl.clips[0].src_out_frame).toBe(125)
  expect(totalDuration(timelineFromSaved(null, 5000, 25).clips)).toBe(5000)
  expect(totalDuration(timelineFromSaved({ clips: [] }, 5000, 25).clips)).toBe(5000)
})

test('splitting on a boundary changes nothing', () => {
  const tl = wholeTimeline(3000, 30)
  expect(splitAt(tl, 0)).toBeNull()
  expect(splitAt(tl, 3000)).toBeNull()
  expect(must(splitAt(tl, 1500)).clips.map(clipDuration)).toEqual([1500, 1500])
  expect(tl.clips).toHaveLength(1) // edits never mutate their input
})

test('deleting ripples the rest; locate maps timeline to source', () => {
  const base = threeClips()
  const cut = must(deleteClip(base, base.clips[1].id))
  expect(totalDuration(cut.clips)).toBe(2000)
  expect(locate(cut.clips, 1500)).toEqual({ index: 1, sourceMs: 2500 })
  expect(locate(cut.clips, -5)).toEqual({ index: 0, sourceMs: 0 })
  expect(locate(cut.clips, 99999)).toEqual({ index: 1, sourceMs: 3000 })
  expect(deleteClip(cut, 'nope')).toBeNull()
})

test('moving reorders; source ranges follow', () => {
  const base = threeClips()
  const last = base.clips[2].id
  const moved = must(moveClip(base, last, 0))
  expect(moved.clips.map((c) => c.src_in_ms)).toEqual([2000, 0, 1000])
  expect(moveClip(moved, last, 0)).toBeNull() // already there
  expect(ranges(moved, 2500, 2600)).toEqual([[500, 600]])
})

test('source range: contiguous pieces merge, cut-away ranges vanish', () => {
  const base = threeClips()
  expect(ranges(base, 500, 2500)).toEqual([[500, 2500]])
  const cut = must(deleteClip(base, base.clips[1].id))
  expect(ranges(cut, 1200, 1800)).toEqual([])
  // spans a deleted middle: the two pieces are now adjacent and merge
  expect(sourceRangeSpans(cut, 500, 2500)).toEqual([{ tlStart: 500, tlEnd: 1500, srcStart: 500, srcEnd: 2500 }])
})

test('source range on a reordered timeline gives one span per part', () => {
  const base = threeClips()
  const tl = must(moveClip(base, base.clips[0].id, 2)) // 1000-2000, 2000-3000, 0-1000
  expect(sourceRangeSpans(tl, 500, 1500)).toEqual([
    { tlStart: 0, tlEnd: 500, srcStart: 1000, srcEnd: 1500 },
    { tlStart: 2500, tlEnd: 3000, srcStart: 500, srcEnd: 1000 },
  ])
})

test('trim keeps the clip id; saved form round-trips', () => {
  const base = threeClips()
  const id = base.clips[0].id
  const tl = must(trimClip(base, id, { inMs: 200 }))
  expect(tl.clips[0]).toMatchObject({ id, src_in_ms: 200 })
  expect(trimClip(tl, id, { inMs: 1000 })).toBeNull()
  const again = timelineFromSaved(JSON.parse(JSON.stringify(tl)), 0, 30)
  expect(again.clips).toEqual(tl.clips)
})

test('a file saved before sources existed gets its primary pinned', () => {
  const legacy = { fps: 30, clips: [{ id: 'x', src_in_ms: 0, src_out_ms: 3000 }] }
  let tl = timelineFromSaved(legacy, 3000, 30)
  expect(tl.sources).toEqual([])
  expect(tl.primary).toBe('')
  expect(ranges(tl, 0, 100)).toEqual([[0, 100]]) // still works without sources
  tl = ensurePrimarySource(tl, A)
  expect(tl.primary).toBe('a')
  expect(tl.clips[0].source_id).toBe('a')
  expect(findSource(tl, tl.clips[0].source_id)?.path).toBe('C:/a.mp4')
  // a later load with the file moved refreshes the primary's path
  tl = ensurePrimarySource(tl, { ...A, path: 'D:/moved.mp4' })
  expect(primarySource(tl)?.path).toBe('D:/moved.mp4')
  expect(tl.sources).toHaveLength(1)
})

test('two sources: per-source queries and round-trip', () => {
  const tl = twoSources()
  expect(totalDuration(tl.clips)).toBe(4000)
  expect(locateSource(tl, 3500)).toEqual({ sourceId: 'b', sourceMs: 1500 })
  expect(locateSource(tl, 10)).toEqual({ sourceId: 'a', sourceMs: 10 })
  // the same source ms means different things per source
  expect(ranges(tl, 1000, 2000)).toEqual([[1000, 2000]]) // primary (A)
  expect(ranges(tl, 1000, 2000, 'b')).toEqual([[3000, 4000]])
  const again = timelineFromSaved(JSON.parse(JSON.stringify(tl)), 0, 30)
  expect(again.primary).toBe('a')
  expect(again.sources.map((s) => s.id)).toEqual(['a', 'b'])
  expect(again.clips.map((c) => c.source_id)).toEqual(['a', 'b'])
  expect(again.clips[1].src_in_frame).toBe(25) // B's own fps for frame numbers
  expect(effectiveCanvas(again)).toEqual({ width: 1920, height: 1080, fps: 30 })
  const withCanvas = { ...tl, canvas: { width: 1280, height: 720, fps: 24 } }
  expect(timelineFromSaved(JSON.parse(JSON.stringify(withCanvas)), 0, 30).canvas).toEqual(withCanvas.canvas)
})

test('split keeps the source; insert validates', () => {
  const tl = must(splitAt(twoSources(), 3500))
  expect(tl.clips.map((c) => c.source_id)).toEqual(['a', 'b', 'b'])
  expect(insertClip(tl, 0, 'zzz', 0, 100)).toBeNull()
  expect(insertClip(tl, 0, 'b', 100, 100)).toBeNull()
  expect(must(insertClip(tl, 0, 'b', 4000, 5000)).clips[0]).toMatchObject({ source_id: 'b', src_in_ms: 4000 })
})

test('reads a timeline written by the Python version', () => {
  const python = {
    fps: 29.97,
    clips: [{ id: 'c1', src_in_ms: 0, src_out_ms: 1000, src_in_frame: 0, src_out_frame: 30, source_id: 'sha1p:x' }],
    sources: [{ id: 'sha1p:x', path: 'C:/v.mp4', video_id: 'sha1p:x', duration_ms: 1000, fps: 29.97, width: 1920, height: 1080, has_audio: null }],
    primary: 'sha1p:x',
  }
  const tl = timelineFromSaved(python, 0, 30)
  expect(tl.primary).toBe('sha1p:x')
  expect(tl.canvas).toBeNull()
  expect(tl.sources[0].has_audio).toBeNull()
  expect(tl.clips[0].source_id).toBe('sha1p:x')
})
