/**
 * The mpv preview, for real: the addon against a small Xvid avi (a format
 * Chromium cannot play), driven through the same messages the window sends.
 * Skipped where the addon is not built (native/README.md).
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { PreviewCommand, PreviewEvent } from '../src/shared/preview'
import { runFfmpeg } from '../src/main/ffmpeg'

interface FakePort {
  other: FakePort
  on(event: string, listener: (e: { data: unknown }) => void): void
  start(): void
  close(): void
  postMessage(data: unknown): void
  deliver(data: unknown): void
}

/** Two ports joined to each other, standing in for Electron's. */
function fakeChannel(): { port1: FakePort; port2: FakePort } {
  const make = (): FakePort => {
    const listeners: ((e: { data: unknown }) => void)[] = []
    const port: FakePort = {
      other: null as unknown as FakePort,
      on: (_: string, f: (e: { data: unknown }) => void) => { listeners.push(f) },
      start: () => {},
      close: () => {},
      postMessage: (data: unknown) => { queueMicrotask(() => port.other.deliver(data)) },
      deliver: (data: unknown) => { for (const f of listeners) f({ data }) },
    }
    return port
  }
  const port1 = make(), port2 = make()
  port1.other = port2
  port2.other = port1
  return { port1, port2 }
}
vi.mock('electron', () => ({ MessageChannelMain: function () { return fakeChannel() } }))
process.env.MPV_AO = 'null' // no sound while testing

const addon = resolve('native/mpv-addon/build/Release/mpv_addon.node')
const dir = mkdtempSync(join(tmpdir(), 'vc-mpv-'))
const video = join(dir, 'old.avi')
const FPS = 30

beforeAll(async () => {
  if (!existsSync(addon)) return
  // 10 seconds; every frame is a different shade of grey, so a picture tells which frame it is
  const made = await runFfmpeg(['-y', '-f', 'lavfi', '-i', `color=c=black:s=320x240:r=${FPS}:d=10,geq=lum='16+mod(N,200)':cb=128:cr=128`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-c:v', 'mpeg4', '-vtag', 'XVID', '-q:v', '2', '-g', '60', '-c:a', 'libmp3lame', video])
  expect(made.code).toBe(0)
}, 60_000)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test.skipIf(!existsSync(addon))('opens at once, seeks to the exact frame, plays, and stops when closed', async () => {
  const { MpvPreview } = await import('../src/main/mpvPreview')
  const preview = new MpvPreview(addon, (id) => (id === 'src' ? video : undefined))
  expect(preview.available).toBe(true)

  let port!: FakePort
  preview.connect({ postMessage: (_c: string, _m: unknown, ports: unknown[]) => { port = ports[0] as FakePort } } as never)
  const got: PreviewEvent[] = []
  let frames = 0
  let last: Extract<PreviewEvent, { ev: 'frame' }> | undefined
  port.on('message', (e) => {
    const msg = e.data as PreviewEvent
    if (msg.ev === 'frame') { frames++; last = msg; send({ op: 'ack' }) } else got.push(msg)
  })
  const send = (cmd: PreviewCommand): void => port.postMessage(cmd)
  const until = async (done: () => boolean): Promise<void> => {
    const started = Date.now()
    while (!done()) {
      if (Date.now() - started > 10_000) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 5))
    }
  }
  /** the grey level drawn into frame `n` by the test video (limited range, as ffmpeg wrote it) */
  const greyOf = (n: number): number => Math.round((16 + (n % 200) - 16) * 255 / 219)

  const opened = Date.now()
  send({ op: 'open', sourceId: 'src' })
  send({ op: 'size', width: 320, height: 240 })
  await until(() => got.some((m) => m.ev === 'ready') && frames > 0)
  expect(Date.now() - opened).toBeLessThan(3000) // nothing was converted
  expect(last).toMatchObject({ width: 320, height: 240 })

  for (const frame of [150, 37, 211, 36]) {
    const seen = got.filter((m) => m.ev === 'seeked').length
    const before = frames
    send({ op: 'seek', seconds: frame / FPS + 0.001 })
    await until(() => got.filter((m) => m.ev === 'seeked').length > seen && frames > before)
    await new Promise((r) => setTimeout(r, 50))
    expect(last!.time).toBeCloseTo(frame / FPS, 2)
    expect(Math.abs(last!.rgba[0] - greyOf(frame))).toBeLessThanOrEqual(2) // the picture is that very frame
  }

  const from = last!.time
  send({ op: 'play' })
  await until(() => last!.time > from + 0.5)
  send({ op: 'pause' })

  send({ op: 'close' })
  await new Promise((r) => setTimeout(r, 100))
  const after = frames
  await new Promise((r) => setTimeout(r, 300))
  expect(frames).toBe(after) // closed: nothing more arrives

  send({ op: 'open', sourceId: 'missing' })
  await until(() => got.some((m) => m.ev === 'error'))
  preview.close()
}, 60_000)
