/** Time formatting + the timeline <-> source arithmetic mirrored from core/edit_project.py. */
import type { Clip } from './api'

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/** HH:MM:SS.mmm (hours always shown so the readout width never jumps). */
export function formatMs(ms: number): string {
  ms = Math.max(0, Math.round(ms))
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  const f = ms % 1000
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}.${String(f).padStart(3, '0')}`
}

/** m:ss or h:mm:ss — for lists and ruler labels. */
export function formatShort(ms: number): string {
  ms = Math.max(0, Math.round(ms))
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`
}

export function clipDuration(c: Clip): number {
  return Math.max(0, c.src_out_ms - c.src_in_ms)
}

export function totalDuration(clips: Clip[]): number {
  return clips.reduce((a, c) => a + clipDuration(c), 0)
}

export function clipStart(clips: Clip[], index: number): number {
  let acc = 0
  for (let i = 0; i < index; i++) acc += clipDuration(clips[i])
  return acc
}

/** Timeline position -> { index, sourceMs } of the clip showing it. */
export function locate(clips: Clip[], tlMs: number): { index: number; sourceMs: number } | null {
  if (clips.length === 0) return null
  if (tlMs <= 0) return { index: 0, sourceMs: clips[0].src_in_ms }
  let acc = 0
  for (let i = 0; i < clips.length; i++) {
    const d = clipDuration(clips[i])
    if (tlMs < acc + d) return { index: i, sourceMs: clips[i].src_in_ms + (tlMs - acc) }
    acc += d
  }
  const last = clips.length - 1
  return { index: last, sourceMs: clips[last].src_out_ms }
}
