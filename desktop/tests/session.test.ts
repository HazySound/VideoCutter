/** The project session against a real temp folder (fake probe, no ffmpeg). */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { MediaInfo } from '../src/core/mediaInfo'
import { projectPath } from '../src/main/projectFile'
import { ProjectSession } from '../src/main/session'
import { computeVideoId } from '../src/main/videoId'

const INFO: MediaInfo = { container: 'mp4', vcodec: 'h264', pixFmt: 'yuv420p', acodec: 'aac', width: 1920, height: 1080, fps: 30, durationMs: 3000 }
const ID = 'sha1p:test'

let dir: string
let video: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vc-test-'))
  video = join(dir, '영상 one.mp4')
  writeFileSync(video, 'not really a video')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const newSession = (info: MediaInfo = INFO): ProjectSession =>
  new ProjectSession({ dataDir: join(dir, 'data'), probe: async () => info, videoId: () => ID })

const saved = (): Record<string, any> => JSON.parse(readFileSync(projectPath(join(dir, 'data'), ID), 'utf-8'))

test('subtitles: edits are saved in the old format, undone with everything else, and survive clip edits', async () => {
  const s = newSession()
  await s.open(video)
  expect(saved().subtitles).toBeUndefined() // a project without subtitles doesn't grow the field
  const cue = s.addCue(500)!
  expect(cue).toMatchObject({ start_ms: 500, end_ms: 2500, text: '자막', source_id: null })
  s.flush()
  s.setCueText(cue.id, '안녕', [{ text: '안', style: { color: '#FF0000' } }, { text: '녕', style: null }])
  s.setCueStyle(cue.id, { font_size: 50 })
  s.setCuePosition(cue.id, 0.25, 2)
  s.flush()
  expect(saved().subtitle_axis).toBe('source')
  expect(saved().subtitles.cues[0]).toMatchObject({
    id: cue.id, start_ms: 500, end_ms: 2500, text: '안녕', x: 0.25, y: 1,
    box_style: { font_family: 'Pretendard', font_size: 50, box: false }, source_id: null,
  })

  // the middle second goes: the cue is untouched in the file, and its times are still typed on the timeline
  s.split(1000)
  s.split(2000)
  s.deleteClip(s.view()!.timeline.clips[1].id)
  s.retimeCue(cue.id, { endTl: 1000 }) // an end on the cut = the end of the first clip
  expect(s.view()!.subtitles.cues[0]).toMatchObject({ start_ms: 500, end_ms: 1000 })
  s.retimeCue(cue.id, { durationMs: 10 })
  expect(s.view()!.subtitles.cues[0].end_ms).toBe(600)
  s.retimeCue(cue.id, { nudge: { which: 'start', ms: -33 } })
  expect(s.view()!.subtitles.cues[0].start_ms).toBe(467)
  s.flush()

  s.applyCueStyleToAll(cue.id)
  expect(s.view()!.subtitles).toMatchObject({ style: { font_size: 50 }, cues: [{ box_style: null }] })
  s.flush()
  s.undo()
  expect(s.view()!.subtitles).toMatchObject({ style: { font_size: 36 }, cues: [{ box_style: { font_size: 50 } }] })

  s.removeCue(cue.id)
  s.flush()
  expect(s.view()!.subtitles.cues).toEqual([])
  s.undo()
  expect(s.view()!.subtitles.cues[0].text).toBe('안녕')

  const again = newSession()
  expect((await again.open(video)).subtitles.cues[0]).toMatchObject({ text: '안녕', start_ms: 467, end_ms: 600 })
})

test('subtitles saved by an old version in timeline time are moved onto the footage once', async () => {
  const s = newSession()
  await s.open(video)
  s.split(1000)
  s.deleteClip(s.view()!.timeline.clips[0].id) // the timeline now starts at source 1000
  s.close()
  const file = saved()
  file.subtitles = { style: {}, cues: [{ id: 'old', start_ms: 200, end_ms: 700, text: '옛 자막' }] }
  writeFileSync(projectPath(join(dir, 'data'), ID), JSON.stringify(file))
  const view = await newSession().open(video)
  expect(view.subtitles.cues[0]).toMatchObject({ start_ms: 1200, end_ms: 1700 })
  expect(saved().subtitle_axis).toBe('source')
  expect((await newSession().open(video)).subtitles.cues[0]).toMatchObject({ start_ms: 1200, end_ms: 1700 })
})

test('open → edit → undo/redo, and it all survives a restart', async () => {
  const s = newSession()
  const first = await s.open(video)
  expect(first.timeline.clips).toHaveLength(1)
  expect(first.timeline.primary).toBe(ID)
  expect(first.timeline.sources[0]).toMatchObject({ path: video, has_audio: true, duration_ms: 3000 })
  expect(first.canUndo).toBe(false)

  expect(s.split(1000)).toBe(true)
  s.flush()
  expect(s.split(2000)).toBe(true)
  s.flush()
  expect(s.split(2000)).toBe(false) // on a boundary
  const middle = s.view()!.timeline.clips[1].id
  expect(s.deleteClip(middle)).toBe(true)
  // undo flushes the pending delete first, so it is its own step
  expect(s.undo()).toBe(true)
  expect(s.view()!.timeline.clips).toHaveLength(3)
  expect(s.redo()).toBe(true)
  expect(s.view()!.timeline.clips.map((c) => [c.src_in_ms, c.src_out_ms])).toEqual([[0, 1000], [2000, 3000]])
  expect(s.view()).toMatchObject({ canUndo: true, canRedo: false })

  expect(saved().video_meta).toMatchObject({ original_path: video, duration_ms: 3000, width: 1920 })
  expect(existsSync(projectPath(join(dir, 'data'), ID) + '.tmp')).toBe(false)

  const reopened = await newSession().open(video)
  expect(reopened.timeline.clips.map((c) => c.src_in_ms)).toEqual([0, 2000])
  expect(reopened.canUndo).toBe(true)
})

test('the last clip cannot be deleted; reset brings the whole video back', async () => {
  const s = newSession()
  const v = await s.open(video)
  expect(s.deleteClip(v.timeline.clips[0].id)).toBe(false)
  s.split(1500)
  expect(s.resetTimeline()).toBe(true)
  expect(s.view()!.timeline.clips.map((c) => [c.src_in_ms, c.src_out_ms])).toEqual([[0, 3000]])
})

test('a file that is not a video is refused and nothing is opened', async () => {
  const s = newSession({ ...INFO, width: 0, durationMs: 0 })
  await expect(s.open(video)).rejects.toThrow('영상 정보를 읽을 수 없습니다.')
  expect(s.view()).toBeNull()
})

test('a project written by the Python version loads, and fields we do not manage survive saving', async () => {
  const path = projectPath(join(dir, 'data'), ID)
  const s0 = newSession()
  await s0.open(video) // creates the folder
  const python = {
    video_id: ID,
    segments: [{ id: 'g', title: '인트로', is_custom_title: true, start_ms: 100, start_frame: 3, end_ms: 900, end_frame: 27, duration_ms: 800, thumbnail_path: '', created_at: '2026-06-20T00:00:00Z' }],
    cut_history: [{ range_key: '100-900', cut_count: 2, last_cut_at: '', output_files: ['a.mp4'] }],
    timeline: { fps: 30, clips: [{ id: 'c1', src_in_ms: 0, src_out_ms: 1000 }, { id: 'c2', src_in_ms: 2000, src_out_ms: 3000 }] },
    subtitles: { cues: [{ id: 'q', start_ms: 0, end_ms: 500, text: '안녕' }], style: { font: 'Pretendard' } },
    subtitle_axis: 'source',
    encode_subtitles: { cues: [] },
    undo: null,
  }
  writeFileSync(path, JSON.stringify(python))

  const s = newSession()
  const v = await s.open(video)
  expect(v.timeline.clips.map((c) => [c.id, c.source_id])).toEqual([['c1', ID], ['c2', ID]])
  expect(v.segments[0].title).toBe('인트로')
  s.split(500)
  s.flush()
  s.undo()
  const after = saved()
  // subtitles are ours now: the cue is kept, the style is filled out with the defaults
  expect(after.subtitles).toMatchObject({ cues: python.subtitles.cues, style: { font_family: 'Pretendard', font_size: 36 } })
  expect(after.subtitle_axis).toBe('source')
  expect(after.encode_subtitles).toMatchObject(python.encode_subtitles)
  expect(after.cut_history).toEqual(python.cut_history)
  expect(after.timeline.clips).toHaveLength(2)
})

test('video id is the one the Python version gave the same file (so its work history is found again)', () => {
  const big = join(dir, 'big.bin')
  writeFileSync(big, Buffer.alloc(3 * 1024 * 1024 + 123, 7).map((_, i) => (i * 31) % 251))
  // computed once with the Python implementation (core/video_id.py) before it was removed
  expect(computeVideoId(big)).toBe('sha1p:177779a9b2826822b97e04b0542e7501f01e9d91')
})

test('several extract-list entries are removed in one step, and one undo brings them back', async () => {
  const s = newSession()
  await s.open(video)
  const a = s.addSegment(100, 900)!
  s.addSegment(1000, 1400)
  const c = s.addSegment(1500, 2500)!
  s.flush()
  expect(s.removeSegments([a.id, c.id])).toBe(true)
  expect(s.view()!.segments.map((x) => x.start_ms)).toEqual([1000])
  expect(s.undo()).toBe(true)
  expect(s.view()!.segments.map((x) => x.start_ms)).toEqual([100, 1000, 1500])
})

test('reset backs up what was there; a backup can be restored (and that is backed up too)', async () => {
  const s = newSession()
  await s.open(video)
  expect(s.listBackups('timeline')).toEqual([])
  expect(s.resetTimeline()).toBe(true)
  expect(s.listBackups('timeline')).toEqual([]) // nothing was edited, so nothing to keep

  s.split(1000)
  s.addSegment(100, 900)
  s.addSegment(1500, 2500)
  expect(s.resetTimeline()).toBe(true)
  expect(s.resetSegments()).toBe(true)
  expect(s.view()!.timeline.clips).toHaveLength(1)
  expect(s.view()!.segments).toEqual([])

  const [tlBackup] = s.listBackups('timeline')
  const [segBackup] = s.listBackups('segments')
  expect(tlBackup.label).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
  expect(s.restoreBackup('timeline', tlBackup.name)).toBe(true)
  expect(s.restoreBackup('segments', segBackup.name)).toBe(true)
  expect(s.view()!.timeline.clips).toHaveLength(2)
  expect(s.view()!.segments.map((x) => [x.title, x.start_ms, x.end_ms])).toEqual([['1', 100, 900], ['2', 1500, 2500]])

  // restoring over edited work keeps that work as a new backup; resets are undoable
  s.addSegment(0, 50)
  s.flush()
  expect(s.restoreBackup('segments', segBackup.name)).toBe(true)
  expect(s.listBackups('segments')).toHaveLength(2)
  expect(s.restoreBackup('segments', 'segments_nope.json')).toBe(false)
  s.flush()
  expect(s.undo()).toBe(true)
  expect(s.view()!.segments).toHaveLength(3)
})

test('imported subtitles: a file beside the video is picked up, a new file replaces them, the look stays, undo ignores them', async () => {
  writeFileSync(join(dir, '영상 one.smi'), '<SAMI><BODY><SYNC Start=100><P>옆 파일\n<SYNC Start=900><P>&nbsp;</BODY></SAMI>')
  writeFileSync(join(dir, '영상 one.srt'), '1\n00:00:01,000 --> 00:00:02,000\n이쪽이 먼저\n')
  const s = newSession()
  const view = await s.open(video)
  // .srt comes before .smi
  expect(view.fileSubtitles.cues).toMatchObject([{ start_ms: 1000, end_ms: 2000, text: '이쪽이 먼저', x: null, y: null, spans: null, box_style: null }])
  expect(view.subtitles.cues).toEqual([]) // the hand-made subtitles are another track
  expect(view).toMatchObject({ fileSubtitlesOn: true, fileSubtitleName: '영상 one.srt' })
  s.setFileSubtitlesOn(false)
  s.setFileStyle({ font_size: 60, box: true })
  s.flush()

  const other = join(dir, '다른 자막.ass')
  writeFileSync(other, '[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:00.50,0:00:01.00,D,하나\nDialogue: 0,0:00:01.50,0:00:02.00,D,둘')
  expect(s.importSubtitleFile(other)).toBe(2) // a newly read file is switched on
  expect(s.view()).toMatchObject({ fileSubtitlesOn: true, fileSubtitleName: '다른 자막.ass' })
  s.setFileSubtitlesOn(false)
  s.flush()
  expect(saved().encode_subtitles.cues.map((c: any) => c.text)).toEqual(['하나', '둘'])
  expect(saved().encode_subtitles.style).toMatchObject({ font_size: 60, box: true })
  expect(s.view()!.canUndo).toBe(false)

  // a file with nothing in it changes nothing; one that isn't subtitles throws
  writeFileSync(join(dir, '빈.srt'), '')
  expect(s.importSubtitleFile(join(dir, '빈.srt'))).toBe(0)
  writeFileSync(join(dir, '글.txt'), '자막 아님')
  expect(() => s.importSubtitleFile(join(dir, '글.txt'))).toThrow()
  expect(s.view()!.fileSubtitles.cues).toHaveLength(2)

  // once there are saved ones, the file beside the video is left alone — and switched off stays off
  const again = await newSession().open(video)
  expect(again.fileSubtitles.cues.map((c) => c.text)).toEqual(['하나', '둘'])
  expect(again).toMatchObject({ fileSubtitlesOn: false, fileSubtitleName: '다른 자막.ass' })
})

test('reload drops what is in memory and reads the project the files now hold', async () => {
  const s = newSession()
  await s.open(video)
  s.split(1000)
  s.flush()
  // a backup is restored over the file while the video is open…
  const restored = { ...saved(), timeline: undefined, undo: undefined }
  writeFileSync(projectPath(join(dir, 'data'), ID), JSON.stringify(restored))
  s.split(2000) // …with an edit still waiting to be saved, which must not be written over it
  await s.reload()
  expect(s.view()!.timeline.clips).toHaveLength(1)
  expect(saved().timeline.clips).toHaveLength(1)
})
