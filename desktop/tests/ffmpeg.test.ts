/** The bundled ffmpeg, for real: make a tiny video, probe it, pick an encoder. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { playbackPlan } from '../src/core/mediaInfo'
import { detectVideoEncoder, probe, runFfmpeg } from '../src/main/ffmpeg'

const dir = mkdtempSync(join(tmpdir(), 'vc-ffmpeg-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('probe reads a real file (Korean path with spaces) and plans native playback', async () => {
  const file = join(dir, '테스트 영상.mp4')
  const made = await runFfmpeg(['-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=d=2:r=30:s=640x360', '-f', 'lavfi', '-i', 'sine=d=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file])
  expect(made.stderr).toBe('')
  expect(made.code).toBe(0)
  const info = await probe(file)
  expect(info).toMatchObject({ container: 'mp4', vcodec: 'h264', pixFmt: 'yuv420p', acodec: 'aac', width: 640, height: 360, fps: 30 })
  expect(Math.abs(info.durationMs - 2000)).toBeLessThan(100)
  expect(playbackPlan(info)).toBe('native')
  expect((await probe(join(dir, 'missing.mp4'))).width).toBe(0)
}, 30_000)

test('an encoder that works on this machine is found', async () => {
  const enc = await detectVideoEncoder()
  expect(['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264']).toContain(enc.name)
  console.log('video encoder on this machine:', enc.name)
}, 30_000)
