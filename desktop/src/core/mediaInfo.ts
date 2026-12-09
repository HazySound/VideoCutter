/**
 * What is this video, and can Chromium (the app's preview) play it directly?
 *
 * Decision ladder (cheapest first):
 *   native — container + codecs Chromium handles: play the file as is
 *   remux  — codecs are fine but the container isn't (h264 in .avi/.ts):
 *            ffmpeg -c copy into .mp4 — seconds, lossless
 *   proxy  — codec Chromium can't decode (mpeg4/wmv/prores…): transcode a light
 *            h264 preview copy. Exports always read the ORIGINAL file.
 *
 * Info comes from parsing `ffmpeg -i` output (no ffprobe is bundled).
 */
export interface MediaInfo {
  /** by file extension: lower-case, no dot */
  container: string
  vcodec: string | null
  pixFmt: string | null
  acodec: string | null
  width: number
  height: number
  fps: number
  durationMs: number
}

export type PlaybackPlan = 'native' | 'remux' | 'proxy'

const NATIVE_CONTAINERS = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv'])
const NATIVE_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1', 'hevc'])
const MP4_VIDEO = new Set(['h264', 'hevc', 'av1', 'mpeg4'])
const NATIVE_AUDIO = new Set<string | null>(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'alac', null])
const MP4_AUDIO = new Set<string | null>(['aac', 'mp3', 'alac', 'opus', 'flac', null])
// 10-bit hevc decodes with hardware; if a machine can't, the <video> element
// fails and the window asks for a converted copy instead (Stage.tsx).
const NATIVE_PIX = new Set<string | null>(['yuv420p', 'yuvj420p', 'yuv420p10le', null])

/** Pull codec / pixel format / size / fps / duration out of `ffmpeg -i` stderr. */
export function parseFfmpegReport(container: string, report: string): MediaInfo {
  const info: MediaInfo = {
    container: container.toLowerCase().replace(/^\./, ''),
    vcodec: null, pixFmt: null, acodec: null, width: 0, height: 0, fps: 0, durationMs: 0,
  }
  const mv = /Video:\s*([a-z0-9_]+)(?:\s*\([^)]*\))*,\s*([a-z0-9_]+)/.exec(report)
  if (mv) {
    info.vcodec = mv[1]
    info.pixFmt = /^[a-z]/.test(mv[2]) ? mv[2] : null
  }
  const ma = /Audio:\s*([a-z0-9_]+)/.exec(report)
  if (ma) info.acodec = ma[1]
  const ms = /Video:.*?[, ](\d{2,5})x(\d{2,5})/.exec(report)
  if (ms) {
    info.width = Number(ms[1])
    info.height = Number(ms[2])
  }
  // a phone video shot upright is stored lying down, with a note to turn it: report it as it is shown
  const turned = /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(report)
  if (turned && Math.abs(Math.round(Number(turned[1]))) % 180 === 90) [info.width, info.height] = [info.height, info.width]
  const mf = /(\d+(?:\.\d+)?)\s*fps/.exec(report)
  if (mf) info.fps = Number(mf[1])
  const md = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(report)
  if (md) info.durationMs = Math.trunc((Number(md[1]) * 3600 + Number(md[2]) * 60 + Number(md[3])) * 1000)
  return info
}

export function playbackPlan(info: Pick<MediaInfo, 'container' | 'vcodec' | 'pixFmt' | 'acodec'>): PlaybackPlan {
  const videoOk = info.vcodec !== null && NATIVE_VIDEO.has(info.vcodec) && NATIVE_PIX.has(info.pixFmt)
  if (videoOk && NATIVE_AUDIO.has(info.acodec) && NATIVE_CONTAINERS.has(info.container)) return 'native'
  if (videoOk && MP4_VIDEO.has(info.vcodec!) && MP4_AUDIO.has(info.acodec)) return 'remux'
  return 'proxy'
}

/** ffmpeg args: lossless container change into a browser-friendly mp4. */
export function remuxArgs(src: string, dstMp4: string): string[] {
  return ['-y', '-hide_banner', '-loglevel', 'error', '-i', src,
    '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-movflags', '+faststart', dstMp4]
}

/** ffmpeg args: lightweight h264 preview copy (fit within maxHeight, aac audio). */
export function proxyArgs(src: string, dstMp4: string, encoder: string, qualityArgs: string[],
                          maxHeight = 720): string[] {
  return ['-y', '-hide_banner', '-loglevel', 'error', '-i', src,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', `scale=-2:'min(${maxHeight},ih)'`,
    '-c:v', encoder, ...qualityArgs, '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', dstMp4]
}

/**
 * Parse an HTTP Range header for a file of `size` bytes.
 * null = no (usable) range → serve everything; 'unsatisfiable' → 416.
 */
export function parseRange(header: string | null | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec((header ?? '').trim())
  if (!m || (m[1] === '' && m[2] === '')) return null
  if (m[1] === '') {
    const n = Math.min(Number(m[2]), size)
    return n > 0 ? { start: size - n, end: size - 1 } : 'unsatisfiable'
  }
  const start = Number(m[1])
  if (start >= size) return 'unsatisfiable'
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  return end >= start ? { start, end } : 'unsatisfiable'
}
