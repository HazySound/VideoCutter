/**
 * The extract list ("추출 목록"): ranges of the primary source the user wants
 * as separate files, plus a permanent record of what has been cut.
 *
 * Invariants (same as the Python version, field names = info.json):
 *  - segments are always sorted by start time
 *  - auto-titled segments are renumbered 1..N; a renamed one keeps its name
 *  - cut_history is independent of the list: delete a segment, add the same
 *    range again, and its "cut N times" count is still there
 */
export interface Segment {
  id: string
  title: string
  is_custom_title: boolean
  start_ms: number
  start_frame: number
  end_ms: number
  end_frame: number
  duration_ms: number
  thumbnail_path: string
  created_at: string
}

export interface CutHistoryEntry {
  range_key: string
  cut_count: number
  last_cut_at: string
  output_files: string[]
}

type Raw = Record<string, unknown>
const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const int = (v: unknown, fallback = 0): number => (Number.isFinite(Number(v)) && v != null ? Math.trunc(Number(v)) : fallback)

export const rangeKey = (startMs: number, endMs: number): string => `${Math.trunc(startMs)}-${Math.trunc(endMs)}`

const nowIso = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')

function sortAndRenumber(segments: Segment[]): Segment[] {
  const sorted = segments.slice().sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms)
  return sorted.map((s, i) => (s.is_custom_title ? s : { ...s, title: String(i + 1) }))
}

/** Read saved segments, ignoring unknown keys and filling missing ones. */
export function segmentsFromSaved(data: unknown): Segment[] {
  const list = Array.isArray(data) ? data.filter(isObj) : []
  return sortAndRenumber(list.map((d) => {
    const start = int(d.start_ms)
    const end = int(d.end_ms, start)
    return {
      id: String(d.id || crypto.randomUUID()),
      title: String(d.title ?? ''),
      is_custom_title: d.is_custom_title === true,
      start_ms: start,
      start_frame: int(d.start_frame),
      end_ms: end,
      end_frame: int(d.end_frame),
      duration_ms: int(d.duration_ms, Math.max(0, end - start)),
      thumbnail_path: String(d.thumbnail_path ?? ''),
      created_at: String(d.created_at ?? ''),
    }
  }))
}

export function historyFromSaved(data: unknown): CutHistoryEntry[] {
  const list = Array.isArray(data) ? data.filter(isObj) : []
  return list.map((d) => ({
    range_key: String(d.range_key ?? ''),
    cut_count: int(d.cut_count),
    last_cut_at: String(d.last_cut_at ?? ''),
    output_files: Array.isArray(d.output_files) ? d.output_files.map(String) : [],
  }))
}

export function addSegment(segments: Segment[], startMs: number, endMs: number, fps: number,
                           thumbnailPath = ''): { segments: Segment[]; added: Segment } {
  const [s, e] = startMs <= endMs ? [Math.trunc(startMs), Math.trunc(endMs)] : [Math.trunc(endMs), Math.trunc(startMs)]
  const added: Segment = {
    id: crypto.randomUUID(),
    title: '',
    is_custom_title: false,
    start_ms: s,
    start_frame: Math.round((s * fps) / 1000),
    end_ms: e,
    end_frame: Math.round((e * fps) / 1000),
    duration_ms: e - s,
    thumbnail_path: thumbnailPath,
    created_at: nowIso(),
  }
  const out = sortAndRenumber([...segments, added])
  return { segments: out, added: out.find((x) => x.id === added.id)! }
}

export function removeSegment(segments: Segment[], id: string): Segment[] {
  return sortAndRenumber(segments.filter((s) => s.id !== id))
}

/** Change a segment's start and/or end (swapped if they cross). */
export function updateSegmentTimes(segments: Segment[], id: string, fps: number,
                                   times: { startMs?: number; endMs?: number }): Segment[] {
  return sortAndRenumber(segments.map((seg) => {
    if (seg.id !== id) return seg
    let s = Math.trunc(times.startMs ?? seg.start_ms)
    let e = Math.trunc(times.endMs ?? seg.end_ms)
    if (s > e) [s, e] = [e, s]
    return {
      ...seg,
      start_ms: s, end_ms: e, duration_ms: e - s,
      start_frame: Math.round((s * fps) / 1000), end_frame: Math.round((e * fps) / 1000),
    }
  }))
}

/** Give a segment a custom name (blank = ignored). It then stops being renumbered. */
export function renameSegment(segments: Segment[], id: string, title: string): Segment[] {
  const t = title.trim()
  if (!t) return segments
  return segments.map((s) => (s.id === id ? { ...s, title: t, is_custom_title: true } : s))
}

export function cutCount(history: CutHistoryEntry[], startMs: number, endMs: number): number {
  return history.find((h) => h.range_key === rangeKey(startMs, endMs))?.cut_count ?? 0
}

export function recordCut(history: CutHistoryEntry[], startMs: number, endMs: number,
                          outputPath: string): CutHistoryEntry[] {
  const key = rangeKey(startMs, endMs)
  if (!history.some((h) => h.range_key === key)) {
    return [...history, { range_key: key, cut_count: 1, last_cut_at: nowIso(), output_files: [outputPath] }]
  }
  return history.map((h) => (h.range_key !== key ? h : {
    ...h, cut_count: h.cut_count + 1, last_cut_at: nowIso(), output_files: [...h.output_files, outputPath],
  }))
}
