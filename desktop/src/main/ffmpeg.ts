/** Running the bundled ffmpeg: probing files and picking a video encoder. */
import { spawn } from 'node:child_process'
import { extname } from 'node:path'
import ffmpegStatic from 'ffmpeg-static'
import type { EncoderChoice } from '../core/exportFilter'
import { parseFfmpegReport, type MediaInfo } from '../core/mediaInfo'

/** The bundled binary. Inside a packaged app it lives outside the asar archive. */
export const FFMPEG = (ffmpegStatic as unknown as string).replace('app.asar', 'app.asar.unpacked')

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

/** Run ffmpeg to completion, collecting its output. Never rejects. */
export function runFfmpeg(args: string[], cwd?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    const proc = spawn(FFMPEG, args, { cwd, windowsHide: true })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (d) => (stdout += d))
    proc.stderr.on('data', (d) => (stderr += d))
    proc.on('error', (e) => resolve({ code: -1, stdout, stderr: stderr + String(e) }))
    proc.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
  })
}

/** What kind of file is this? (`ffmpeg -i` always "fails" — the report is on stderr.) */
export async function probe(path: string): Promise<MediaInfo> {
  const { stderr } = await runFfmpeg(['-hide_banner', '-i', path])
  return parseFfmpegReport(extname(path), stderr)
}

export type VideoEncoder = EncoderChoice

// Preference order: NVIDIA, Intel, AMD, then CPU.
const ENCODERS: VideoEncoder[] = [
  { name: 'h264_nvenc', qualityArgs: ['-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0'] },
  { name: 'h264_qsv', qualityArgs: ['-global_quality', '20'] },
  { name: 'h264_amf', qualityArgs: ['-quality', 'quality', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '20'] },
  { name: 'libx264', qualityArgs: ['-preset', 'veryfast', '-crf', '18'] },
]

/** Always works. Every hardware encode falls back to this if it fails on the real video. */
export const CPU_ENCODER = ENCODERS[ENCODERS.length - 1]

let encoders: Promise<VideoEncoder[]> | null = null

/**
 * Every encoder this machine can actually run, best first, the CPU last. Each
 * graphics-card encoder is verified with a tiny real encode (256x256: hardware
 * encoders reject smaller frames). Checked once.
 */
export function detectVideoEncoders(): Promise<VideoEncoder[]> {
  encoders ??= (async () => {
    const working: VideoEncoder[] = []
    for (const enc of ENCODERS.slice(0, -1)) {
      const r = await runFfmpeg(['-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.1',
        '-c:v', enc.name, ...enc.qualityArgs, '-f', 'null', '-'])
      if (r.code === 0) working.push(enc)
    }
    return [...working, CPU_ENCODER]
  })()
  return encoders
}

/** The best of them. */
export async function detectVideoEncoder(): Promise<VideoEncoder> {
  return (await detectVideoEncoders())[0]
}
