/** undo, extract list, media info, export filter, extract plan, naming. */
import { expect, test } from 'vitest'
import {
  buildCopyCutArgs, buildExportArgs, buildFilterComplex, parseProgressLine, planInputs, type InputPlan,
} from '../src/core/exportFilter'
import {
  coversWholeSource, miniTimelineFor, planExtract, REASON_DELETED, REASON_SPLIT, sourceRangeOnTimeline,
  sourceTimeOnTimeline, timelineRangeToSource,
} from '../src/core/extractPlan'
import { parseFfmpegReport, parseRange, playbackPlan } from '../src/core/mediaInfo'
import { sanitizeName, uniqueName } from '../src/core/naming'
import {
  addSegment, cutCount, historyFromSaved, recordCut, removeSegment, renameSegment, segmentsFromSaved,
  updateSegmentTimes, type Segment,
} from '../src/core/segments'
import {
  addSource, appendClip, deleteClip, effectiveCanvas, moveClip, splitAt, timelineForSource, wholeTimeline,
  type Source, type Timeline,
} from '../src/core/timeline'
import { formatClock, parseTime } from '../src/core/time'
import { UndoHistory } from '../src/core/undo'

test('time: typed times are read the way the old app read them', () => {
  expect(parseTime('90')).toBe(90_000)
  expect(parseTime('75.5')).toBe(75_500)
  expect(parseTime('01:02.345')).toBe(62_345)
  expect(parseTime(' 1:02:03 ')).toBe(3_723_000)
  for (const bad of ['', 'abc', '1:2:3:4', '-5', '1.5:00', '1::2']) expect(parseTime(bad)).toBeNull()
  expect(formatClock(62_345)).toBe('01:02.345')
  expect(formatClock(3_723_000)).toBe('01:02:03.000')
  expect(parseTime(formatClock(3_723_456))).toBe(3_723_456)
})

const A: Source = { id: 'a', path: 'C:/a.mp4', video_id: 'sha1p:a', duration_ms: 3000, fps: 30, width: 1920, height: 1080, has_audio: true }
const B: Source = { id: 'b', path: 'C:/b.mp4', video_id: 'sha1p:b', duration_ms: 5000, fps: 25, width: 1280, height: 720, has_audio: false }
const twoSources = (): Timeline => appendClip(addSource(timelineForSource(A), B), 'b', 1000, 2000)!
const threeClips = (): Timeline => splitAt(splitAt(wholeTimeline(3000, 30), 1000)!, 2000)!
/** 0-1000 and 2000-3000 of a 3s source. */
const middleDeleted = (): Timeline => {
  const tl = threeClips()
  return deleteClip(tl, tl.clips[1].id)!
}

// --- undo ---------------------------------------------------------------------

const snap = (n: number, sel: string | null = null) => ({ timeline: { n }, subtitles: null, segments: [], selected_sub: sel })

test('undo: selection alone is not a new point', () => {
  const h = new UndoHistory(3)
  h.reset(snap(0))
  expect(h.canUndo() || h.canRedo()).toBe(false)
  expect(h.record(snap(0, 'x'))).toBe(false)
  expect(h.record(snap(1))).toBe(true)
  expect(h.canUndo()).toBe(true)
})

test('undo: redo branch is dropped, oldest points fall off the limit', () => {
  const h = new UndoHistory(3)
  h.reset(snap(0))
  h.record(snap(1))
  h.record(snap(2))
  expect(h.undo()).toEqual(snap(1))
  expect(h.redo()).toEqual(snap(2))
  expect(h.redo()).toBeNull()
  h.undo()
  h.record(snap(9))
  expect(h.canRedo()).toBe(false)
  h.record(snap(10))
  expect(h.stack.map((s) => (s.timeline as { n: number }).n)).toEqual([1, 9, 10])
  expect(h.idx).toBe(2)
  expect([h.undo(), h.undo(), h.undo()]).toEqual([snap(9), snap(1), null])
})

test('undo: persisted history round-trips, bad data is refused', () => {
  const h = new UndoHistory()
  h.reset(snap(0))
  h.record(snap(1))
  h.undo()
  const h2 = new UndoHistory()
  expect(h2.load(JSON.parse(JSON.stringify(h)))).toBe(true)
  expect(h2.idx).toBe(0)
  expect(h2.canRedo()).toBe(true)
  for (const bad of [{ stack: [], idx: 0 }, { stack: [snap(0)], idx: 5 }, null]) expect(h2.load(bad)).toBe(false)
  expect(h2.idx).toBe(0)
})

// --- extract list -----------------------------------------------------------------

test('segments: sorted, auto-numbered, custom names kept, cut history independent', () => {
  let segs: Segment[] = []
  const b = addSegment(segs, 5000, 6000, 30)
  segs = addSegment(b.segments, 2000, 1000, 30).segments // reversed input is swapped
  expect(segs.map((s) => [s.title, s.start_ms, s.end_frame])).toEqual([['1', 1000, 60], ['2', 5000, 180]])
  segs = renameSegment(segs, b.added.id, '끝부분')
  segs = addSegment(segs, 3000, 4000, 30).segments
  expect(segs.map((s) => s.title)).toEqual(['1', '2', '끝부분'])
  segs = updateSegmentTimes(segs, segs[0].id, 30, { startMs: 3500 }) // start now after end → swapped, re-sorted
  expect(segs.map((s) => [s.title, s.start_ms, s.end_ms])).toEqual([['1', 2000, 3500], ['2', 3000, 4000], ['끝부분', 5000, 6000]])
  expect(removeSegment(segs, segs[0].id).map((s) => s.title)).toEqual(['1', '끝부분'])

  let history = recordCut([], 1000, 2000, 'out.mp4')
  history = recordCut(history, 1000, 2000, 'out_2.mp4')
  expect(cutCount(history, 1000, 2000)).toBe(2)
  expect(cutCount(history, 0, 1)).toBe(0)
  expect(history[0].output_files).toEqual(['out.mp4', 'out_2.mp4'])
})

test('segments: files with unknown or missing fields still load', () => {
  const segs = segmentsFromSaved([
    { id: 's1', title: '1', is_custom_title: false, start_ms: 1000, end_ms: 2000, source_id: 'future' },
    { start_ms: 7000, end_ms: 8000 },
    'garbage',
  ])
  expect(segs.map((s) => [s.start_ms, s.end_ms, s.title, s.duration_ms])).toEqual([[1000, 2000, '1', 1000], [7000, 8000, '2', 1000]])
  expect(historyFromSaved([{ range_key: '1-2', cut_count: 1, extra: true }])[0].output_files).toEqual([])
  expect(segmentsFromSaved(undefined)).toEqual([])
})

// --- media info --------------------------------------------------------------------

const H264_MP4 = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mp4':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 1200 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 1000 kb/s, 29.97 fps, 29.97 tbr, 30k tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s (default)`

const MPEG4_AVI = `Input #0, avi, from 'b.avi':
  Duration: 00:00:03.00, start: 0.000000, bitrate: 500 kb/s
  Stream #0:0: Video: mpeg4 (Simple Profile) (FMP4 / 0x34504D46), yuv420p, 640x360 [SAR 1:1 DAR 16:9], 30 fps, 30 tbr, 30 tbn
  Stream #0:1: Audio: mp3 (U[0][0][0] / 0x0055), 44100 Hz, stereo, fltp, 128 kb/s`

test('media: ffmpeg report parsing and playback plan', () => {
  const a = parseFfmpegReport('.MP4', H264_MP4)
  expect(a).toEqual({ container: 'mp4', vcodec: 'h264', pixFmt: 'yuv420p', acodec: 'aac', width: 1920, height: 1080, fps: 29.97, durationMs: 62500 })
  expect(playbackPlan(a)).toBe('native')
  // a phone video shot upright: stored 1920x1080 with a note to turn it, shown 1080x1920
  const upright = parseFfmpegReport('mov', `${H264_MP4}
      displaymatrix: rotation of -90.00 degrees`)
  expect([upright.width, upright.height]).toEqual([1080, 1920])
  const b = parseFfmpegReport('avi', MPEG4_AVI)
  expect([b.vcodec, b.acodec]).toEqual(['mpeg4', 'mp3'])
  expect(playbackPlan(b)).toBe('proxy')
  const plan = (container: string, vcodec: string, pixFmt: string, acodec: string | null) =>
    playbackPlan({ container, vcodec, pixFmt, acodec })
  expect(plan('avi', 'h264', 'yuv420p', 'mp3')).toBe('remux')
  expect(plan('mp4', 'hevc', 'yuv420p10le', 'aac')).toBe('native')
  expect(plan('mp4', 'hevc', 'yuv444p', 'aac')).toBe('proxy')
  expect(plan('mp4', 'h264', 'yuv420p', null)).toBe('native')
  expect(plan('mov', 'h264', 'yuv420p', 'pcm_s16le')).toBe('native')
  expect(parseFfmpegReport('mp4', 'not a video').width).toBe(0)
})

test('media: HTTP range parsing', () => {
  expect(parseRange(null, 100)).toBeNull()
  expect(parseRange('garbage', 100)).toBeNull()
  expect(parseRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 })
  expect(parseRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 })
  expect(parseRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 })
  expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
  expect(parseRange('bytes=100-', 100)).toBe('unsatisfiable')
})

// --- export filter ------------------------------------------------------------------

/** Plan for a single-source timeline read from x.mp4 (no probing needed in tests). */
const singlePlan = (tl: Timeline, hasAudio = true): Promise<InputPlan> =>
  planInputs(tl, 'x.mp4', async () => ({ hasAudio, width: 640, height: 480, fps: 30 }))

test('filter: single source, video only', async () => {
  const tl = wholeTimeline(2000, 30)
  expect(buildFilterComplex(tl, await singlePlan(tl), { includeAudio: false }))
    .toBe('[0:v]trim=start=0.000:end=2.000,setpts=PTS-STARTPTS[v0];[v0]concat=n=1:v=1:a=0[v]')
})

test('filter: audio, subtitles and volume', async () => {
  const plan = await singlePlan(middleDeleted())
  const plain = buildFilterComplex(middleDeleted(), plan, { includeAudio: true })
  expect(plain).toContain('[0:v]trim=start=0.000:end=1.000')
  // the second clip reads its own input, opened where that clip starts
  expect(plain).toContain('[1:a]atrim=start=0.000:end=1.000')
  expect(plain.endsWith('[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]')).toBe(true)

  const full = buildFilterComplex(middleDeleted(), plan, { includeAudio: true, assPath: 'C:\\t mp\\subs.ass', fontsDir: 'fonts', volume: 2 })
  expect(full).toContain('concat=n=2:v=1:a=1[vc][araw]')
  expect(full).toContain("[vc]ass='C:/t mp/subs.ass':fontsdir='fonts'[v]")
  expect(full.endsWith('[araw]volume=2.000[a]')).toBe(true)

  const silent = buildFilterComplex(middleDeleted(), plan, { includeAudio: false, volume: 2 })
  expect(silent).not.toContain('volume')
  expect(silent.endsWith('[v]')).toBe(true)
})

test('filter: two sources are conformed to the canvas; a silent source gets silence', async () => {
  const tl = twoSources()
  const probed: string[] = []
  const plan = await planInputs(tl, 'fallback.mp4', async (p) => {
    probed.push(p)
    return { hasAudio: true, width: 0, height: 0, fps: 0 }
  })
  const { inputs, clipInputs } = plan
  expect(probed).toEqual([]) // everything known from the sources
  expect(inputs.map((i) => [i.path, i.startMs, i.endMs])).toEqual([['C:/a.mp4', 0, 3000], ['C:/b.mp4', 1000, 2000]])
  expect(clipInputs).toEqual([0, 1])
  expect(inputs[1].hasAudio).toBe(false)
  const chains = buildFilterComplex(tl, plan, { includeAudio: true, canvas: effectiveCanvas(tl) }).split(';')
  expect(chains).toEqual([
    '[0:v]trim=start=0.000:end=3.000,setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,' +
      'pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v0]',
    '[0:a]atrim=start=0.000:end=3.000,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo[a0]',
    '[1:v]trim=start=0.000:end=1.000,setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,' +
      'pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v1]',
    'anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:1.000[a1]',
    '[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]',
  ])
})

test('filter: one input per clip; unknown files are probed once each', async () => {
  const legacy = splitAt(wholeTimeline(3000, 30), 1000)!
  const probed: string[] = []
  const { inputs, clipInputs } = await planInputs(legacy, 'x.mp4', async (p) => {
    probed.push(p)
    return { hasAudio: true, width: 640, height: 480, fps: 24 }
  })
  const meta = { path: 'x.mp4', hasAudio: true, width: 640, height: 480, fps: 24 }
  // (clips sharing an input make ffmpeg buffer every frame the later clips wait for)
  expect(inputs).toEqual([{ ...meta, startMs: 0, endMs: 1000 }, { ...meta, startMs: 1000, endMs: 3000 }])
  expect(clipInputs).toEqual([0, 1])
  expect(probed).toEqual(['x.mp4'])
})

test('export args: the input is opened where the first clip starts; trims are relative to that', async () => {
  const tl = miniTimelineFor(middleDeleted(), 2200, 2800) // just 2.2s-2.8s of the source
  const args = buildExportArgs(tl, await singlePlan(tl), { name: 'libx264', qualityArgs: ['-crf', '18'] }, 'out.mp4')
  expect(args.slice(0, 10)).toEqual(['-y', '-hide_banner', '-loglevel', 'error', '-ss', '2.200', '-t', '1.100', '-i', 'x.mp4'])
  const fc = args[args.indexOf('-filter_complex') + 1]
  expect(fc).toBe('[0:v]trim=start=0.000:end=0.600,setpts=PTS-STARTPTS[v0];' +
    '[0:a]atrim=start=0.000:end=0.600,asetpts=PTS-STARTPTS[a0];[v0][a0]concat=n=1:v=1:a=1[v][a]')
  expect(args.slice(-10)).toEqual(['-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-nostats', '-progress', 'pipe:1', 'out.mp4'])
  // a video that starts at 0 needs no seek; no audio stream → no audio mapping
  const whole = wholeTimeline(2000, 30)
  const silent = buildExportArgs(whole, await singlePlan(whole, false), { name: 'libx264', qualityArgs: [] }, 'o.mp4')
  expect(silent).not.toContain('-ss')
  expect(silent).not.toContain('[a]')
})

test('copy cut args and progress lines', () => {
  expect(buildCopyCutArgs('in.mp4', 7000, 9000, 'o.mp4').slice(4))
    .toEqual(['-ss', '7.000', '-i', 'in.mp4', '-t', '2.000', '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', 'o.mp4'])
  expect(parseProgressLine('out_time=00:01:02.500000 ')).toBe(62500)
  expect(parseProgressLine('frame=12')).toBeNull()
  expect(parseProgressLine('out_time=N/A')).toBeNull()
})

// --- extract plan / naming ------------------------------------------------------------

test('extract: whole-source check', () => {
  const tl = wholeTimeline(3000, 30)
  expect(coversWholeSource(tl, 3000)).toBe(true)
  expect(coversWholeSource(tl, 3040)).toBe(true) // lengths measured by different tools differ a little
  expect(coversWholeSource(tl, 3100)).toBe(false)
  expect(coversWholeSource(splitAt(tl, 1000), 3000)).toBe(false)
  expect(coversWholeSource(null, 3000)).toBe(false)
  expect(coversWholeSource(twoSources(), 3000)).toBe(false) // has a clip of another source
})

test('extract: segments map onto the edit; deleted and scattered ones are skipped', () => {
  let tl = threeClips()
  tl = moveClip(tl, tl.clips[0].id, 2)! // 1000-2000, 2000-3000, 0-1000
  tl = deleteClip(tl, tl.clips[1].id)! // 1000-2000, 0-1000
  const seg = (title: string, start_ms: number, end_ms: number) => ({ title, start_ms, end_ms })
  const { jobs, skipped } = planExtract(tl, [seg('a', 1200, 1800), seg('b', 2100, 2900), seg('c', 500, 1500)])
  expect(jobs.map((j) => [j.segment.title, j.tlStart, j.tlEnd])).toEqual([['a', 200, 800]])
  expect(skipped).toEqual([{ title: 'b', reason: REASON_DELETED }, { title: 'c', reason: REASON_SPLIT }])
  expect(miniTimelineFor(tl, 500, 1500).clips.map((c) => [c.src_in_ms, c.src_out_ms])).toEqual([[1000, 1500], [500, 1000]])

  const multi = twoSources()
  expect(miniTimelineFor(multi, 500, 2500).clips.map((c) => [c.source_id, c.src_in_ms, c.src_out_ms])).toEqual([['a', 500, 2500]])
  expect(miniTimelineFor(multi, 0, 9999, 'b').clips.map((c) => [c.source_id, c.src_in_ms, c.src_out_ms])).toEqual([['b', 1000, 2000]])
  expect(miniTimelineFor(multi, 0, 1, 'b').sources).toHaveLength(2)
})

test('extract: marked timeline ranges become source ranges, and back', () => {
  const cutOnly = threeClips() // cuts at 1s and 2s, nothing removed
  expect(timelineRangeToSource(cutOnly, 500, 2500)).toEqual({ startMs: 500, endMs: 2500 }) // across plain cuts is fine
  expect(timelineRangeToSource(cutOnly, 2500, 500)).toEqual({ startMs: 500, endMs: 2500 })
  expect(timelineRangeToSource(cutOnly, 1000, 2000)).toEqual({ startMs: 1000, endMs: 2000 }) // exactly one clip
  expect(timelineRangeToSource(cutOnly, 700, 700)).toBeNull()

  const gap = middleDeleted() // timeline 0-1s = source 0-1s, timeline 1-2s = source 2-3s
  expect(timelineRangeToSource(gap, 1200, 1800)).toEqual({ startMs: 2200, endMs: 2800 })
  expect(timelineRangeToSource(gap, 500, 1500)).toBeNull() // crosses the removed second
  expect(sourceRangeOnTimeline(gap, 2200, 2800)).toEqual({ start: 1200, end: 1800, pieces: 1 })
  expect(sourceRangeOnTimeline(gap, 1200, 1800)).toBeNull()
  expect(timelineRangeToSource(twoSources(), 3200, 3800)).toBeNull() // that stretch is another video

  // a moment of the video keeps its place in the footage when clips move
  let moved = threeClips()
  moved = moveClip(moved, moved.clips[0].id, 2)! // 1000-2000, 2000-3000, 0-1000
  expect(sourceTimeOnTimeline(moved, 500, 'start')).toBe(2500)
  expect(sourceTimeOnTimeline(moved, 1000, 'start')).toBe(0) // on a cut: start of the clip that begins there
  expect(sourceTimeOnTimeline(moved, 1000, 'end')).toBe(3000) // …or end of the clip that ends there
  expect(sourceTimeOnTimeline(gap, 1500, 'start')).toBeNull() // removed
})

test('naming: safe file stems and unique names', () => {
  expect(sanitizeName('a<b>:c"?.')).toBe('a_b__c__')
  expect(sanitizeName('   ')).toBe('untitled')
  const taken = new Set(['x.mp4', 'x_2.mp4'])
  expect(uniqueName('y', '.mp4', (n) => taken.has(n))).toBe('y.mp4')
  expect(uniqueName('x', '.mp4', (n) => taken.has(n))).toBe('x_3.mp4')
})
