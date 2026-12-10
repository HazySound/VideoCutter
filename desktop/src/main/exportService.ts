/**
 * Turning the open project into files: plans the ffmpeg tasks for an export
 * and hands them to the JobRunner.
 *
 *  - exportSegments: one file per extract-list entry, named after it.
 *      · video uncut + "fast" chosen → stream copy (instant, keyframe-snapped)
 *      · otherwise → re-encode exactly that range *as it appears in the edit*
 *        (a deleted middle stays deleted). Entries the edit removed or
 *        scattered are skipped with a reason.
 *  - exportTimeline: the whole edit as "<video name>_편집.mp4".
 *
 * Subtitles are burned in after the clips are joined, so the .ass handed to
 * ffmpeg always carries the times of the OUTPUT file (trackToTimeline). The
 * file subtitles, while switched on, are burned under the hand-made ones.
 * Either kind of subtitle, or a volume boost, means re-encoding.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { buildCopyCutArgs, buildExportArgs, planInputs, usesOneFile } from '../core/exportFilter'
import { coversWholeSource, miniTimelineFor, planExtract } from '../core/extractPlan'
import { sanitizeName, uniqueName } from '../core/naming'
import { fontsUsed, mergeTracks, toAss, type SubtitleTrack } from '../core/subtitle'
import { trackToTimeline } from '../core/subtitleAxis'
import { effectiveCanvas, totalDuration, type Timeline } from '../core/timeline'
import type { ExportOptions, JobProgress, JobResult, SaveResult } from '../shared/api'
import { CPU_ENCODER, detectVideoEncoders, probe } from './ffmpeg'
import type { FontLibrary } from './fonts'
import type { ConfirmCpu, JobRunner, Task } from './jobs'
import type { ProjectSession } from './session'
import type { SettingsStore } from './settings'

/** A volume boost as ffmpeg gets it: 1–4 times, 1 = leave the sound alone. */
const clampVolume = (times: number | undefined): number =>
  (times !== undefined && Number.isFinite(times) ? Math.max(1, Math.min(4, times)) : 1)

export class ExportService {
  constructor(private readonly session: ProjectSession,
              private readonly settings: SettingsStore,
              private readonly runner: JobRunner,
              private readonly fonts: FontLibrary,
              private readonly onProgress: (p: JobProgress | null) => void,
              /** the project changed as a result of an export (cut counts) */
              private readonly onProjectChanged: () => void,
              /** asked before a file is encoded on the CPU instead of a graphics card */
              private readonly confirmCpu: ConfirmCpu = async () => true) {}

  cancel(): void {
    this.runner.cancel()
  }

  async exportSegments(segmentIds: string[], options: ExportOptions = {}): Promise<JobResult> {
    const ready = this.ready()
    if (!ready.ok) return { started: false, error: ready.error }
    const p = this.session.current! // ready() checked a project is open
    const segments = p.segments.filter((s) => segmentIds.includes(s.id))
    if (segments.length === 0) return { started: false, error: '내보낼 구간을 선택해 주세요.' }

    const namer = this.namer(ready.outputDir)
    const recordCut = (s: { start_ms: number; end_ms: number }, out: string) => () => {
      this.session.recordCut(s.start_ms, s.end_ms, out)
      this.onProjectChanged()
    }
    const tasks: Task[] = []
    let skipped: { title: string; reason: string }[] = []

    // burning subtitles in or boosting the sound means re-encoding, so the fast copy is only for exports without them
    const subtitles = this.subtitlesToBurn(options.subtitles === true)
    const volume = clampVolume(options.volume)
    if (!subtitles && volume === 1 && !this.settings.get().preciseCut && coversWholeSource(p.timeline, p.primary.duration_ms)) {
      for (const s of segments) {
        const out = namer(s.title)
        tasks.push({
          title: s.title, outputPath: out, durationMs: s.duration_ms,
          args: buildCopyCutArgs(p.videoPath, s.start_ms, s.end_ms, out), onDone: recordCut(s, out),
        })
      }
    } else {
      const plan = planExtract(p.timeline, segments)
      skipped = plan.skipped
      for (const { segment: s } of plan.jobs) {
        const out = namer(s.title)
        const piece = miniTimelineFor(p.timeline, s.start_ms, s.end_ms)
        // the cues as they play inside this piece: shifted to start at 0, trimmed at its edges
        const burn = subtitles && trackToTimeline(subtitles, piece)
        tasks.push({
          title: s.title, outputPath: out, durationMs: totalDuration(piece.clips),
          ...(await this.encode(piece, p.videoPath, out, burn, volume)), onDone: recordCut(s, out),
        })
      }
    }
    if (tasks.length === 0) {
      return { started: true, cancelled: false, files: [], skipped, outputDir: ready.outputDir }
    }
    return { started: true, ...(await this.runner.run(tasks, this.onProgress, this.confirmCpu)), skipped, outputDir: ready.outputDir }
  }

  async exportTimeline(options: ExportOptions = {}): Promise<JobResult> {
    const ready = this.ready()
    if (!ready.ok) return { started: false, error: ready.error }
    const p = this.session.current! // ready() checked a project is open
    const stem = basename(p.videoPath, extname(p.videoPath))
    const out = this.namer(ready.outputDir)(`${stem}_편집`)
    const burn = this.subtitlesToBurn(true)
    const task: Task = {
      title: basename(out), outputPath: out, durationMs: totalDuration(p.timeline.clips),
      ...(await this.encode(p.timeline, p.videoPath, out, burn && trackToTimeline(burn, p.timeline), clampVolume(options.volume))),
    }
    return { started: true, ...(await this.runner.run([task], this.onProgress, this.confirmCpu)), skipped: [], outputDir: ready.outputDir }
  }

  /**
   * What an export burns in, in source time: the file subtitles if they are
   * switched on, with the hand-made ones (if wanted) over them. null = nothing
   * of it lands on the edit.
   */
  private subtitlesToBurn(handMade: boolean): SubtitleTrack | null {
    const p = this.session.current!
    const track = mergeTracks(
      handMade ? p.subtitles : { ...p.subtitles, cues: [] },
      p.fileSubtitlesOn ? p.fileSubtitles : { ...p.fileSubtitles, cues: [] })
    return trackToTimeline(track, p.timeline).cues.length > 0 ? track : null
  }

  /** Write the subtitles, timed as they play in the edit, to "<video name>.ass". */
  saveSubtitleFile(): SaveResult {
    const ready = this.ready()
    if (!ready.ok) return ready
    const p = this.session.current!
    const track = trackToTimeline(p.subtitles, p.timeline)
    if (track.cues.length === 0) return { ok: false, error: '내보낼 자막이 없습니다.' }
    const stem = sanitizeName(basename(p.videoPath, extname(p.videoPath)))
    const name = uniqueName(stem, '.ass', (n) => existsSync(join(ready.outputDir, n)))
    try {
      writeFileSync(join(ready.outputDir, name), toAss(track, p.primary.width, p.primary.height, (f, b) => this.fonts.assFont(f, b)), 'utf-8')
    } catch (e) {
      return { ok: false, error: `자막 파일을 저장하지 못했습니다: ${e instanceof Error ? e.message : e}` }
    }
    return { ok: true, name }
  }

  /** Can an export start right now? If so, where does it write (folder is created). */
  private ready(): { ok: true; outputDir: string } | { ok: false; error: string } {
    const p = this.session.current
    if (!p) return { ok: false, error: '영상을 먼저 열어 주세요.' }
    if (this.runner.busy) return { ok: false, error: '이미 작업이 진행 중입니다.' }
    this.session.flush()
    const outputDir = this.settings.outputDirFor(p.videoPath)
    try {
      mkdirSync(outputDir, { recursive: true })
    } catch (e) {
      return { ok: false, error: `저장 폴더를 만들 수 없습니다: ${e instanceof Error ? e.message : e}` }
    }
    return { ok: true, outputDir }
  }

  /**
   * Gives each title a free "<title>.mp4" path in `dir` — free on disk AND not
   * already handed out in this batch (all tasks are planned before any runs).
   */
  private namer(dir: string): (title: string) => string {
    const taken = new Set<string>()
    return (title) => {
      const name = uniqueName(sanitizeName(title), '.mp4', (n) => taken.has(n.toLowerCase()) || existsSync(join(dir, n)))
      taken.add(name.toLowerCase())
      return join(dir, name)
    }
  }

  /**
   * The ffmpeg run that renders `tl` to `out`, burning in `subtitles` (already
   * in tl's time) if there are any. Burn-in needs a scratch folder: ffmpeg runs
   * inside it and reads "subs.ass" and "fonts/" by relative path, which avoids
   * every quoting problem with drive letters, spaces and Korean in real paths.
   */
  private async encode(tl: Timeline, fallbackPath: string, out: string, subtitles: SubtitleTrack | null, volume = 1,
  ): Promise<Pick<Task, 'args' | 'usesCpu' | 'fallbacks' | 'cwd' | 'cleanup'>> {
    const plan = await planInputs(tl, fallbackPath, async (path) => {
      const info = await probe(path)
      return { hasAudio: info.acodec !== null, width: info.width, height: info.height, fps: info.fps }
    })
    // the same run on every encoder this PC has: graphics cards first, the CPU last (see Task.fallbacks)
    const encoders = await detectVideoEncoders()
    const both = (burn?: { assPath: string; fontsDir: string }): Pick<Task, 'args' | 'usesCpu' | 'fallbacks'> => {
      const [first, ...rest] = encoders.map((encoder) => ({
        args: buildExportArgs(tl, plan, encoder, out, { ...burn, volume }), usesCpu: encoder.name === CPU_ENCODER.name,
      }))
      return { ...first, fallbacks: rest }
    }
    if (!subtitles || subtitles.cues.length === 0) return both()

    const first = plan.inputs[0]
    const mixed = !usesOneFile(plan) || tl.canvas !== null
    const size = (mixed && effectiveCanvas(tl)) || { width: first.width || 1920, height: first.height || 1080 }
    const dir = mkdtempSync(join(tmpdir(), 'vc_burn_'))
    writeFileSync(join(dir, 'subs.ass'), toAss(subtitles, size.width, size.height, (f, b) => this.fonts.assFont(f, b)), 'utf-8')
    this.fonts.collect(fontsUsed(subtitles), join(dir, 'fonts'))
    return {
      ...both({ assPath: 'subs.ass', fontsDir: 'fonts' }),
      cwd: dir,
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
    }
  }
}
