/**
 * ffmpeg command lines for writing video files.
 *
 * Export (re-encode, frame-accurate): each source file is one input, opened
 * with `-ss` at the earliest moment any clip needs — so cutting a short piece
 * out of the end of a long video doesn't decode everything before it. The
 * filter graph then trims every clip to its exact range, resets timestamps,
 * concats in timeline order, and optionally burns subtitles / boosts volume.
 *
 * Fast cut (stream copy): no re-encode, but the result can only start on a
 * keyframe, so it may begin a little before the requested time.
 *
 * Pure string building — running ffmpeg lives in src/main.
 */
import { clipDuration, effectiveCanvas, findSource, type Canvas, type Timeline } from './timeline'

/** Every audio chain is conformed to this when sources are mixed. */
export const AUDIO_RATE = 48000

/** One ffmpeg `-i` input: a source file, what we know about it, and the part of it the clips use. */
export interface InputSpec {
  path: string
  hasAudio: boolean
  width: number
  height: number
  fps: number
  /** earliest / latest source time any clip reads from this file */
  startMs: number
  endMs: number
}

export interface InputPlan {
  inputs: InputSpec[]
  /** per clip: index into `inputs` */
  clipInputs: number[]
}

export interface ProbedMeta {
  hasAudio: boolean
  width: number
  height: number
  fps: number
}

/**
 * Distinct input files used by the timeline's clips (in first-use order).
 * Clips whose source is unknown (legacy timelines) use `fallbackPath`.
 * Metadata the timeline doesn't already hold is looked up with `probe`, at most
 * once per file.
 */
export async function planInputs(tl: Timeline, fallbackPath: string,
                                 probe: (path: string) => Promise<ProbedMeta>): Promise<InputPlan> {
  const inputs: InputSpec[] = []
  const byPath = new Map<string, number>()
  const clipInputs: number[] = []
  for (const c of tl.clips) {
    const src = findSource(tl, c.source_id)
    const path = src?.path || fallbackPath
    let k = byPath.get(path)
    if (k === undefined) {
      let hasAudio = src?.has_audio ?? null
      let { width, height, fps } = src ?? { width: 0, height: 0, fps: 0 }
      if (hasAudio === null || width <= 0 || height <= 0) {
        const p = await probe(path)
        hasAudio ??= p.hasAudio
        if (width <= 0 || height <= 0) {
          width = p.width
          height = p.height
          fps = fps > 0 ? fps : p.fps
        }
      }
      k = inputs.length
      byPath.set(path, k)
      inputs.push({ path, hasAudio, width, height, fps, startMs: c.src_in_ms, endMs: c.src_out_ms })
    }
    inputs[k].startMs = Math.min(inputs[k].startMs, c.src_in_ms)
    inputs[k].endMs = Math.max(inputs[k].endMs, c.src_out_ms)
    clipInputs.push(k)
  }
  return { inputs, clipInputs }
}

/** Quote a path for a filter option value (spaces, colons, non-ASCII safe). */
export function quoteFilterPath(p: string): string {
  return `'${p.replace(/\\/g, '/').replace(/'/g, "\\'")}'`
}

const sec = (ms: number): string => (ms / 1000).toFixed(3)

/** Fit any source into the canvas: scale to fit, pad, square pixels, constant fps. */
function conformVideo(canvas: Canvas): string {
  const { width: w, height: h } = canvas
  return `,scale=${w}:${h}:force_original_aspect_ratio=decrease,` +
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${Number(canvas.fps.toPrecision(6))}`
}

export interface BurnOptions {
  /** burn this .ass file onto the result */
  assPath?: string
  /** where libass looks for the subtitle fonts */
  fontsDir?: string
  /** audio amplification multiplier (1 = none) */
  volume?: number
}

export interface FilterOptions extends BurnOptions {
  includeAudio: boolean
  /**
   * Conform every clip to this format (needed when sources are mixed or an
   * output format is set): video is scaled/padded, audio resampled, and a
   * silent source gets generated silence. Omit to pass clips through untouched.
   */
  canvas?: Canvas | null
}

/** Trim times are relative to where each input was opened (`InputSpec.startMs`). */
export function buildFilterComplex(tl: Timeline, plan: InputPlan, opts: FilterOptions): string {
  const { includeAudio, canvas, assPath, fontsDir, volume = 1 } = opts
  const conform = canvas ? conformVideo(canvas) : ''
  const chains: string[] = []
  const labels: string[] = []
  tl.clips.forEach((c, i) => {
    const k = plan.clipInputs[i]
    const input = plan.inputs[k]
    const s = sec(c.src_in_ms - input.startMs)
    const e = sec(c.src_out_ms - input.startMs)
    chains.push(`[${k}:v]trim=start=${s}:end=${e},setpts=PTS-STARTPTS${conform}[v${i}]`)
    labels.push(`[v${i}]`)
    if (!includeAudio) return
    if (!input.hasAudio) {
      chains.push(`anullsrc=channel_layout=stereo:sample_rate=${AUDIO_RATE},atrim=0:${sec(clipDuration(c))}[a${i}]`)
    } else {
      const format = canvas ? `,aformat=sample_rates=${AUDIO_RATE}:channel_layouts=stereo` : ''
      chains.push(`[${k}:a]atrim=start=${s}:end=${e},asetpts=PTS-STARTPTS${format}[a${i}]`)
    }
    labels.push(`[a${i}]`)
  })
  const boost = includeAudio && Math.abs(volume - 1) > 1e-3
  const vOut = assPath ? '[vc]' : '[v]'
  const aOut = includeAudio ? (boost ? '[araw]' : '[a]') : ''
  chains.push(`${labels.join('')}concat=n=${tl.clips.length}:v=1:a=${includeAudio ? 1 : 0}${vOut}${aOut}`)
  if (assPath) {
    const fonts = fontsDir ? `:fontsdir=${quoteFilterPath(fontsDir)}` : ''
    chains.push(`[vc]ass=${quoteFilterPath(assPath)}${fonts}[v]`)
  }
  if (boost) chains.push(`[araw]volume=${volume.toFixed(3)}[a]`)
  return chains.join(';')
}

export interface EncoderChoice {
  name: string
  qualityArgs: string[]
}

/** The full ffmpeg argument list that renders `tl` to `outputPath` (mp4, progress on stdout). */
export function buildExportArgs(tl: Timeline, plan: InputPlan, encoder: EncoderChoice,
                                outputPath: string, burn: BurnOptions = {}): string[] {
  const { inputs } = plan
  // One source and no explicit output format: clips pass through untouched.
  const mixed = inputs.length > 1 || tl.canvas !== null
  const first = inputs[0]
  const canvas = !mixed ? null : effectiveCanvas(tl) ?? {
    width: first.width || 1920, height: first.height || 1080, fps: first.fps > 0 ? first.fps : tl.fps,
  }
  const includeAudio = inputs.some((i) => i.hasAudio)
  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  for (const input of inputs) {
    if (input.startMs > 0) args.push('-ss', sec(input.startMs))
    // stop reading shortly after the last frame any clip needs
    args.push('-t', sec(input.endMs - input.startMs + 500), '-i', input.path)
  }
  args.push('-filter_complex', buildFilterComplex(tl, plan, { includeAudio, canvas, ...burn }), '-map', '[v]')
  if (includeAudio) args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '256k')
  args.push('-c:v', encoder.name, ...encoder.qualityArgs, '-pix_fmt', 'yuv420p')
  args.push('-nostats', '-progress', 'pipe:1', outputPath)
  return args
}

/**
 * Fast cut: copy the streams without re-encoding. Lossless and instant, but
 * the picture starts at the keyframe at or before `startMs`.
 * (`-t <duration>`, not `-to`: the latter produced wrong durations.)
 */
export function buildCopyCutArgs(path: string, startMs: number, endMs: number, outputPath: string): string[] {
  return ['-y', '-hide_banner', '-loglevel', 'error',
    '-ss', sec(startMs), '-i', path, '-t', sec(Math.max(0, endMs - startMs)),
    '-map', '0', '-c', 'copy', outputPath]
}

/** ffmpeg args: grab one frame at `timeMs` as a small jpg (list thumbnails). */
export function buildThumbnailArgs(path: string, timeMs: number, outputPath: string, width = 160): string[] {
  return ['-y', '-hide_banner', '-loglevel', 'error',
    '-ss', sec(Math.max(0, timeMs)), '-i', path,
    '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '3', outputPath]
}

/** ffmpeg `-progress` line `out_time=HH:MM:SS.uuuuuu` → milliseconds (null if it isn't one). */
export function parseProgressLine(line: string): number | null {
  const m = /^out_time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line.trim())
  return m ? (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 : null
}
