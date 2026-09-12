/** Bridge to the Python side (backend/api.py) through pywebview. */

export interface Source {
  id: string
  path: string
  video_id: string
  duration_ms: number
  fps: number
  width: number
  height: number
  has_audio: boolean | null
}

export interface Clip {
  id: string
  src_in_ms: number
  src_out_ms: number
  src_in_frame: number
  src_out_frame: number
  source_id: string
}

export interface OverlayCue {
  id: string
  start: number
  end: number
  text: string
  x: number | null
  y: number | null
  runs: [string, Record<string, unknown> | null][]
  base: Record<string, unknown>
}

export interface SubtitleRow {
  id: string
  row_key: string
  seek_ms: number | null
  start_ms: number
  end_ms: number
  src_start: number
  src_end: number
  text: string
  individual: boolean
  part: string | null
}

export interface Segment {
  id: string
  title: string
  is_custom_title: boolean
  start_ms: number
  end_ms: number
  duration_ms: number
  thumbnail_path: string
}

export interface Project {
  loaded: boolean
  error?: string
  video_path?: string
  video_id?: string
  primary_id?: string
  sources: Source[]
  canvas: { width: number; height: number; fps: number } | null
  fps: number
  clips: Clip[]
  duration_ms: number
  subtitles: OverlayCue[]
  subtitle_rows: SubtitleRow[]
  selected_sub: string | null
  segments: Segment[]
  can_undo: boolean
  can_redo: boolean
}

export const EMPTY_PROJECT: Project = {
  loaded: false, sources: [], canvas: null, fps: 30, clips: [], duration_ms: 0,
  subtitles: [], subtitle_rows: [], selected_sub: null, segments: [],
  can_undo: false, can_redo: false,
}

interface ApiShape {
  get_project(): Promise<Project>
  pick_video(): Promise<Project | null>
  open_video(path: string): Promise<Project>
  media_url(sourceId: string): Promise<{ url?: string; plan: string; error?: string }>
  split(timelineMs: number): Promise<Project>
  delete_clip(clipId: string): Promise<Project>
  move_clip(clipId: string, newIndex: number): Promise<Project>
  reset_timeline(): Promise<Project>
  undo(): Promise<Project>
  redo(): Promise<Project>
  flush(): Promise<void>
}

type Listener = (payload: unknown) => void

declare global {
  interface Window {
    pywebview?: { api: ApiShape }
    vc?: { emit: (name: string, payload: unknown) => void }
  }
}

const listeners = new Map<string, Set<Listener>>()
window.vc = {
  emit(name, payload) {
    listeners.get(name)?.forEach((fn) => fn(payload))
  },
}

/** Subscribe to a Python-pushed event ("status", "progress", ...). */
export function on(name: string, fn: Listener): () => void {
  if (!listeners.has(name)) listeners.set(name, new Set())
  listeners.get(name)!.add(fn)
  return () => listeners.get(name)?.delete(fn)
}

const ready: Promise<ApiShape> = new Promise((resolve) => {
  if (window.pywebview?.api) resolve(window.pywebview.api)
  else window.addEventListener('pywebviewready', () => resolve(window.pywebview!.api), { once: true })
})

export const api: ApiShape = new Proxy({} as ApiShape, {
  get(_t, name: string) {
    return async (...args: unknown[]) => {
      const real = await ready
      const fn = (real as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]
      return fn(...args)
    }
  },
})
