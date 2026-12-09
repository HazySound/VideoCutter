/**
 * Exports, for real: the session + ExportService + bundled ffmpeg against a
 * generated test video (12s, 30fps, a keyframe only every 5s — like camera
 * footage, so a careless cut would land up to 5s early).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { JobProgress, JobResult } from '../src/shared/api'
import { ExportService } from '../src/main/exportService'
import { probe, runFfmpeg } from '../src/main/ffmpeg'
import { FontLibrary } from '../src/main/fonts'
import { CPU_DECLINED, JobRunner, type CpuQuestion } from '../src/main/jobs'
import { ProjectSession } from '../src/main/session'
import { SettingsStore } from '../src/main/settings'
import { computeVideoId } from '../src/main/videoId'

const FPS = 30
const dir = mkdtempSync(join(tmpdir(), 'vc-export-'))
const src = join(dir, '원본 영상.mp4')
const outDir = join(dir, '내보낸 영상')
/** scratch folders of earlier (crashed) runs — a finished export must not add to them */
const burnDirsBefore = readdirSync(tmpdir()).filter((n) => n.startsWith('vc_burn_'))

beforeAll(async () => {
  const made = await runFfmpeg(['-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc=d=12:r=${FPS}:s=640x360`, '-f', 'lavfi', '-i', 'sine=d=12',
    '-c:v', 'libx264', '-g', '150', '-keyint_min', '150', '-sc_threshold', '0',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', src])
  expect(made.code, made.stderr).toBe(0)
}, 60_000)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let setups = 0

/** A fresh app (own settings file) over the shared data folder. */
function setup(onProgress: (p: JobProgress | null) => void = () => {}) {
  const session = new ProjectSession({ dataDir: join(dir, 'data'), probe, videoId: computeVideoId })
  const settings = new SettingsStore(join(dir, `settings-${setups++}.json`), { outputDir: outDir, saveToSource: false, preciseCut: true, snap: true, uiScale: 1, panelWidth: 23 })
  const runner = new JobRunner()
  const fonts = new FontLibrary(join(__dirname, '..', 'resources', 'fonts'), join(dir, 'fonts'))
  const exporter = new ExportService(session, settings, runner, fonts, onProgress, () => {})
  return { session, settings, runner, exporter }
}

/** Number of video frames a player would show. */
async function frameCount(file: string): Promise<number> {
  const r = await runFfmpeg(['-loglevel', 'error', '-i', file, '-map', '0:v', '-f', 'framecrc', '-'])
  return r.stdout.split('\n').filter((l) => l && !l.startsWith('#')).length
}

/** Which frame of the source does the first frame of `file` show? (best PSNR match near `guess`) */
async function firstFrameIndex(file: string, guess: number): Promise<number> {
  let best = { index: -1, psnr: -1 }
  for (let k = guess - 3; k <= guess + 3; k++) {
    const r = await runFfmpeg(['-hide_banner', '-i', file, '-i', src, '-lavfi',
      `[0:v]select=eq(n\\,0)[a];[1:v]select=eq(n\\,${k})[b];[a][b]psnr`, '-frames:v', '1', '-f', 'null', '-'])
    const m = /average:(inf|[\d.]+)/.exec(r.stderr)
    const psnr = !m ? -1 : m[1] === 'inf' ? 1000 : Number(m[1])
    if (psnr > best.psnr) best = { index: k, psnr }
  }
  return best.index
}

const finished = (r: JobResult) => {
  if (!r.started) throw new Error(r.error)
  return r
}

test('a precise cut starts on exactly the requested frame and has exactly the requested length', async () => {
  const { session, exporter } = setup()
  await session.open(src)
  const seg = session.addSegment(7000, 9000)!
  session.renameSegment(seg.id, '둘째 장면')
  const r = finished(await exporter.exportSegments([seg.id]))
  expect(r).toMatchObject({ cancelled: false, files: [{ title: '둘째 장면', ok: true }], skipped: [] })
  const out = join(outDir, '둘째 장면.mp4')
  expect(await frameCount(out)).toBe(2 * FPS)
  expect(await firstFrameIndex(out, 7 * FPS)).toBe(7 * FPS) // not the keyframe at 5s
  expect((await probe(out)).acodec).toBe('aac')
  expect(session.view()!.cutCounts[seg.id]).toBe(1)

  // exporting again never overwrites: the name gets a number
  finished(await exporter.exportSegments([seg.id]))
  expect(readdirSync(outDir).sort()).toEqual(['둘째 장면.mp4', '둘째 장면_2.mp4'])
  expect(session.view()!.cutCounts[seg.id]).toBe(2)
}, 120_000)

test('the fast option copies streams when the video is uncut', async () => {
  const { session, settings, exporter } = setup()
  settings.update({ preciseCut: false, saveToSource: true })
  await session.open(src)
  const seg = session.addSegment(7000, 9000)!
  session.renameSegment(seg.id, '빠르게')
  const r = finished(await exporter.exportSegments([seg.id]))
  expect(r.files).toEqual([{ title: '빠르게', ok: true }])
  expect(r.outputDir).toBe(dir) // next to the source
  expect((await probe(join(dir, '빠르게.mp4'))).vcodec).toBe('h264')
}, 120_000)

test('with an edited timeline, segments follow the edit and the whole edit exports as one file', async () => {
  const { session, exporter } = setup()
  await session.open(src)
  session.resetTimeline()
  session.split(3000)
  session.split(6000)
  session.deleteClip(session.view()!.timeline.clips[1].id) // 3s-6s removed → 9s left
  for (const s of session.view()!.segments) session.removeSegment(s.id)
  const across = session.addSegment(2000, 7000)! // spans the removed part: 1s + 1s remain
  const gone = session.addSegment(4000, 5000)! // entirely inside the removed part
  session.renameSegment(across.id, '걸친 구간')
  session.renameSegment(gone.id, '지워진 구간')

  const r = finished(await exporter.exportSegments([across.id, gone.id]))
  expect(r.files).toEqual([{ title: '걸친 구간', ok: true }])
  expect(r.skipped).toEqual([{ title: '지워진 구간', reason: '편집으로 삭제된 구간' }])
  expect(await frameCount(join(outDir, '걸친 구간.mp4'))).toBe(2 * FPS)

  const whole = finished(await exporter.exportTimeline())
  expect(whole.files).toEqual([{ title: '원본 영상_편집.mp4', ok: true }])
  const out = join(outDir, '원본 영상_편집.mp4')
  expect(await frameCount(out)).toBe(9 * FPS)
}, 180_000)

/** How alike frame `n` of two files is (PSNR in dB; 1000 = identical). */
async function likeness(a: string, b: string, n: number): Promise<number> {
  const r = await runFfmpeg(['-hide_banner', '-i', a, '-i', b, '-lavfi',
    `[0:v]select=eq(n\\,${n})[a];[1:v]select=eq(n\\,${n})[b];[a][b]psnr`, '-frames:v', '1', '-f', 'null', '-'])
  const m = /average:(inf|[\d.]+)/.exec(r.stderr)
  return !m ? -1 : m[1] === 'inf' ? 1000 : Number(m[1])
}

test('subtitles are burned in where they play in the edit — and only there', async () => {
  const { session, exporter } = setup()
  await session.open(src)
  session.resetTimeline()
  for (const s of session.view()!.segments) session.removeSegment(s.id)
  const plain = finished(await exporter.exportTimeline())
  const plainOut = join(outDir, plain.files[0].title)

  // 0-4s removed, so a cue on source 5s-6s plays at 1s-2s of the result
  session.split(4000)
  session.deleteClip(session.view()!.timeline.clips[0].id)
  const cue = session.addCue(1000)!
  expect([cue.start_ms, cue.end_ms]).toEqual([5000, 7000])
  session.retimeCue(cue.id, { endTl: 2000 })
  session.setCueText(cue.id, '한글 자막 {테스트}', null)
  session.setCueStyle(cue.id, { font_size: 60, box: true, box_opacity: 100, box_color: '#FF00FF' })
  session.setCuePosition(cue.id, 0.5, 0.5)
  expect(session.view()!.subtitles.cues[0]).toMatchObject({ start_ms: 5000, end_ms: 6000, x: 0.5, y: 0.5 })

  const edited = finished(await exporter.exportTimeline())
  expect(edited.files[0].ok, edited.files[0].error).toBe(true)
  const burned = join(outDir, edited.files[0].title)
  expect(await frameCount(burned)).toBe(8 * FPS)
  // the same picture 4s apart in the two files: the box covers the middle only while the cue shows
  const shifted = join(dir, 'shifted.mp4')
  expect((await runFfmpeg(['-y', '-loglevel', 'error', '-ss', '4', '-i', plainOut, '-c:v', 'libx264', '-an', shifted])).code).toBe(0)
  expect(await likeness(burned, shifted, 45)).toBeLessThan(25) // 1.5s: cue on screen
  expect(await likeness(burned, shifted, 15)).toBeGreaterThan(30) // 0.5s: before it
  expect(await likeness(burned, shifted, 75)).toBeGreaterThan(30) // 2.5s: after it

  // an extract-list entry gets them only when asked, shifted to its own start
  const seg = session.addSegment(5500, 7500)!
  session.renameSegment(seg.id, '자막 구간')
  finished(await exporter.exportSegments([seg.id], { subtitles: true }))
  finished(await exporter.exportSegments([seg.id], { subtitles: false }))
  const withSubs = join(outDir, '자막 구간.mp4')
  const without = join(outDir, '자막 구간_2.mp4')
  expect(await frameCount(withSubs)).toBe(2 * FPS)
  expect(await likeness(withSubs, without, 5)).toBeLessThan(25) // its first 0.5s still shows the cue
  expect(await likeness(withSubs, without, 30)).toBeGreaterThan(30)

  const savedAss = exporter.saveSubtitleFile()
  expect(savedAss).toEqual({ ok: true, name: '원본 영상.ass' })
  expect(readFileSync(join(outDir, '원본 영상.ass'), 'utf-8')).toContain('Dialogue: 0,0:00:01.00,0:00:02.00,Cue0,')
  expect(readdirSync(tmpdir()).filter((n) => n.startsWith('vc_burn_'))).toEqual(burnDirsBefore)
}, 240_000)

test('cancelling stops the export and removes the partial file', async () => {
  let cancel = (): void => {}
  const seen: (JobProgress | null)[] = []
  const { session, exporter } = setup((p) => {
    seen.push(p)
    if (p) cancel()
  })
  cancel = () => exporter.cancel()
  await session.open(src)
  session.resetTimeline()
  const before = existsSync(outDir) ? readdirSync(outDir) : []
  const r = finished(await exporter.exportTimeline())
  expect(r).toMatchObject({ cancelled: true, files: [] })
  expect(readdirSync(outDir)).toEqual(before)
  expect(seen[0]).toMatchObject({ index: 0, total: 1, fraction: 0 })
  expect(seen.at(-1)).toBeNull()
}, 120_000)

test('nothing to do is reported, not started', async () => {
  const { exporter } = setup()
  expect(await exporter.exportTimeline()).toEqual({ started: false, error: '영상을 먼저 열어 주세요.' })
})

test('an encode the graphics card refuses is done again on the CPU', async () => {
  const out = join(dir, 'fallback.mp4')
  const make = (encoder: string): string[] => ['-y', '-loglevel', 'error', '-i', src, '-t', '1', '-c:v', encoder, '-an', out]
  const runner = new JobRunner()
  const failed = await runner.run([{ title: 'a', outputPath: out, durationMs: 1000, args: make('no_such_encoder') }], () => {})
  expect(failed.files[0].ok).toBe(false)
  expect(existsSync(out)).toBe(false)
  const task = {
    title: 'a', outputPath: out, durationMs: 1000, args: make('no_such_encoder'),
    fallbacks: [{ args: make('also_missing'), usesCpu: false }, { args: make('libx264'), usesCpu: true }],
  }

  // the CPU is never used without asking; "no" leaves no file
  const asked: CpuQuestion[] = []
  const declined = await runner.run([task], () => {}, async (q) => (asked.push(q), false))
  expect(declined.files).toEqual([{ title: 'a', ok: false, error: CPU_DECLINED }])
  expect(existsSync(out)).toBe(false)
  expect(asked).toHaveLength(1)
  expect(asked[0]).toMatchObject({ reason: 'failed', title: 'a', count: 1 })
  expect(asked[0].etaMs).toBeGreaterThan(0)

  // "yes": asked once for the whole batch, and the files are made
  const out2 = join(dir, 'fallback2.mp4')
  const second = { ...task, title: 'b', outputPath: out2, args: make('no_such_encoder').with(-1, out2), fallbacks: [{ args: make('libx264').with(-1, out2), usesCpu: true }] }
  let questions = 0
  const done = await runner.run([task, second], () => {}, async () => (questions++, true))
  expect(done.files).toEqual([{ title: 'a', ok: true }, { title: 'b', ok: true }])
  expect(questions).toBe(1)
  expect(await frameCount(out)).toBe(FPS)
  expect(await frameCount(out2)).toBe(FPS)

  // a PC with no graphics-card encoder: asked before the first file, about all of them
  const cpuOnly = [{ ...task, args: make('libx264'), usesCpu: true, fallbacks: [] }, { ...second, args: make('libx264').with(-1, out2), usesCpu: true, fallbacks: [] }]
  asked.length = 0
  await runner.run(cpuOnly, () => {}, async (q) => (asked.push(q), false))
  expect(asked).toHaveLength(1)
  expect(asked[0]).toMatchObject({ reason: 'none', count: 2 })
}, 60_000)

test('file subtitles: burned into extracts and the whole edit while switched on, following the edit; the sound can be made louder', async () => {
  const { session, settings, exporter } = setup()
  await session.open(src)
  session.resetTimeline()
  const srt = join(dir, 'whole.srt')
  writeFileSync(srt, '1\n00:00:05,000 --> 00:00:07,000\n파일 자막\n')
  expect(session.importSubtitleFile(srt)).toBe(1)
  session.setFileStyle({ font_size: 80, box: true, box_opacity: 100, box_color: '#FF0000' })
  const seg = session.addSegment(4000, 8000)!
  session.renameSegment(seg.id, '파일 자막 구간')

  // on: burned in even with the fast copy chosen and the hand-made subtitles left out
  settings.update({ preciseCut: false })
  finished(await exporter.exportSegments([seg.id], { subtitles: false, volume: 2 }))
  session.setFileSubtitlesOn(false)
  settings.update({ preciseCut: true })
  finished(await exporter.exportSegments([seg.id]))
  const on = join(outDir, '파일 자막 구간.mp4')
  const off = join(outDir, '파일 자막 구간_2.mp4')
  expect(await frameCount(on)).toBe(4 * FPS)
  // the box covers the bottom of the picture only while the cue shows (1s–3s of the piece)
  expect(await likeness(on, off, 60)).toBeLessThan(25) // 2s
  expect(await likeness(on, off, 15)).toBeGreaterThan(30) // 0.5s
  expect(await likeness(on, off, 105)).toBeGreaterThan(30) // 3.5s

  // twice as loud: the mean volume goes up by about 6 dB
  const loudness = async (file: string): Promise<number> => {
    const r = await runFfmpeg(['-hide_banner', '-i', file, '-af', 'volumedetect', '-vn', '-f', 'null', '-'])
    return Number(/mean_volume: (-?[\d.]+) dB/.exec(r.stderr)![1])
  }
  expect((await loudness(on)) - (await loudness(off))).toBeGreaterThan(4)

  // the whole edit: the cue moves with its footage when the first 4s are cut away
  session.setFileSubtitlesOn(true)
  session.split(4000)
  session.deleteClip(session.current!.timeline.clips[0].id)
  const whole = finished(await exporter.exportTimeline())
  expect(whole).toMatchObject({ files: [{ ok: true }] })
  const edited = join(outDir, whole.files[0].title) // (earlier tests left their own "_편집" files)
  expect(await frameCount(edited)).toBe(8 * FPS)
  expect(await likeness(edited, off, 60)).toBeLessThan(25)
  expect(await likeness(edited, off, 15)).toBeGreaterThan(30)
}, 180_000)
