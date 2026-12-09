/** Time formatting for readouts, lists and ruler labels. */

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n))

/** HH:MM:SS.mmm — hours always shown so the readout width never jumps. */
export function formatMs(ms: number): string {
  ms = Math.max(0, Math.round(ms))
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}.${String(ms % 1000).padStart(3, '0')}`
}

/** MM:SS.mmm (HH:MM:SS.mmm from one hour up) — for the editable time fields. */
export function formatClock(ms: number): string {
  const full = formatMs(ms)
  return full.startsWith('00:') ? full.slice(3) : full
}

/**
 * Read a typed time: SS, SS.mmm, MM:SS(.mmm) or HH:MM:SS(.mmm). Seconds may be
 * any non-negative number ("90" = 1:30); minutes and hours must be whole.
 * Returns ms, or null if the text isn't a time.
 */
export function parseTime(text: string): number | null {
  const parts = text.trim().split(':').map((p) => p.trim())
  if (parts.length > 3 || parts.some((p) => p === '')) return null
  const seconds = Number(parts[parts.length - 1])
  const whole = parts.slice(0, -1)
  if (!Number.isFinite(seconds) || seconds < 0 || whole.some((p) => !/^\d+$/.test(p))) return null
  const [minutes = 0, hours = 0] = whole.reverse().map(Number)
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000)
}

/** m:ss or h:mm:ss — for lists and ruler labels. */
export function formatShort(ms: number): string {
  ms = Math.max(0, Math.round(ms))
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`
}
