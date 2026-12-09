/**
 * Getting video into the preview.
 *
 * The <video> element (and thumbnail <img>s) load `media://file/<token>.<ext>`. A token maps to a file
 * on disk (paths never reach the page), served with HTTP Range support so
 * seeking inside multi-GB files is instant. Files Chromium can't play get a
 * converted preview copy under data/proxy/ (made once, reused afterwards).
 */
import { randomBytes } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import { parseRange, playbackPlan, proxyArgs, remuxArgs } from '../core/mediaInfo'
import { CPU_ENCODER, detectVideoEncoder, probe, runFfmpeg } from './ffmpeg'

const SCHEME = 'media'

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.jpg': 'image/jpeg',
}

/** Must run before the app is ready. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
  ])
}

export class MediaLibrary {
  private readonly tokenToPath = new Map<string, string>()
  private readonly pathToToken = new Map<string, string>()
  /** source path -> playable path (itself, or its converted copy) */
  private readonly playable = new Map<string, string>()

  constructor(private readonly proxyDir: string,
              private readonly onStatus: (text: string) => void) {}

  /** Must run after the app is ready. */
  serve(): void {
    protocol.handle(SCHEME, (request) => this.respond(request))
  }

  /** A URL for the file (the same one every time). */
  urlFor(path: string): string {
    let token = this.pathToToken.get(path)
    if (!token) {
      token = randomBytes(12).toString('hex')
      this.pathToToken.set(path, token)
      this.tokenToPath.set(token, path)
    }
    return `${SCHEME}://file/${token}${extname(path).toLowerCase()}`
  }

  /**
   * A URL Chromium can play for this source video: the file itself when
   * possible, else a remuxed / transcoded copy. `cacheKey` names that copy.
   * null = the file could not be converted.
   */
  async playableUrl(path: string, cacheKey: string): Promise<string | null> {
    let target = this.playable.get(path)
    if (!target) {
      const plan = playbackPlan(await probe(path))
      target = plan === 'native' ? path : await this.convert(path, cacheKey, plan)
      if (!target) return null
      this.playable.set(path, target)
    }
    return this.urlFor(target)
  }

  private async convert(path: string, cacheKey: string, plan: 'remux' | 'proxy'): Promise<string | undefined> {
    mkdirSync(this.proxyDir, { recursive: true })
    const dst = join(this.proxyDir, `${cacheKey.replace(/:/g, '_')}.${plan}.mp4`)
    if (existsSync(dst)) return dst
    this.onStatus('미리보기용으로 변환하는 중…')
    try {
      if (plan !== 'proxy') return (await runFfmpeg(remuxArgs(path, dst))).code === 0 ? dst : undefined
      const enc = await detectVideoEncoder()
      if ((await runFfmpeg(proxyArgs(path, dst, enc.name, enc.qualityArgs))).code === 0) return dst
      // the graphics card refused this video: the CPU always can
      if (enc.name === CPU_ENCODER.name) return undefined
      return (await runFfmpeg(proxyArgs(path, dst, CPU_ENCODER.name, CPU_ENCODER.qualityArgs))).code === 0 ? dst : undefined
    } finally {
      this.onStatus('')
    }
  }

  private async respond(request: Request): Promise<Response> {
    const token = new URL(request.url).pathname.replace(/^\//, '').replace(/\.[^.]*$/, '')
    const path = this.tokenToPath.get(token)
    if (!path) return new Response(null, { status: 404 })
    let size: number
    try {
      size = (await stat(path)).size
    } catch {
      return new Response(null, { status: 404 })
    }
    const range = parseRange(request.headers.get('range'), size)
    if (range === 'unsatisfiable') {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    }
    const { start, end } = range ?? { start: 0, end: size - 1 }
    const headers: Record<string, string> = {
      'Content-Type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    }
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
    const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream
    return new Response(body, { status: range ? 206 : 200, headers })
  }
}
