import { create } from 'zustand'
import { api, EMPTY_PROJECT, type Project } from './lib/api'
import { totalDuration } from './lib/time'

interface State {
  project: Project
  playhead: number          // timeline ms (what the preview shows)
  playing: boolean
  seekSeq: number           // bumps when something other than playback moved the playhead
  selectedClip: string | null
  snap: boolean
  status: string
  busy: boolean

  setProject: (p: Project) => void
  setPlayhead: (ms: number) => void          // from playback (no seek)
  seekTo: (ms: number) => void               // from the user (timeline / keys)
  setPlaying: (on: boolean) => void
  selectClip: (id: string | null) => void
  toggleSnap: () => void
  setStatus: (s: string) => void

  openVideo: () => Promise<void>
  splitAtPlayhead: () => Promise<void>
  deleteSelected: () => Promise<void>
  moveClip: (id: string, index: number) => Promise<void>
  undo: () => Promise<void>
  redo: () => Promise<void>
}

export const useStore = create<State>((set, get) => {
  const apply = (p: Project | null) => {
    if (!p) return
    const dur = totalDuration(p.clips)
    const sel = get().selectedClip
    set({
      project: p,
      playhead: Math.min(get().playhead, Math.max(0, dur)),
      selectedClip: sel && p.clips.some((c) => c.id === sel) ? sel : null,
      seekSeq: get().seekSeq + 1,
    })
  }
  const run = async (fn: () => Promise<Project | null>) => {
    set({ busy: true })
    try { apply(await fn()) } finally { set({ busy: false }) }
  }
  return {
    project: EMPTY_PROJECT,
    playhead: 0,
    playing: false,
    seekSeq: 0,
    selectedClip: null,
    snap: true,
    status: '',
    busy: false,

    setProject: apply,
    setPlayhead: (ms) => set({ playhead: ms }),
    seekTo: (ms) => {
      const dur = totalDuration(get().project.clips)
      set({ playhead: Math.max(0, Math.min(ms, dur)), seekSeq: get().seekSeq + 1 })
    },
    setPlaying: (on) => set({ playing: on }),
    selectClip: (id) => set({ selectedClip: id }),
    toggleSnap: () => set({ snap: !get().snap }),
    setStatus: (s) => set({ status: s }),

    openVideo: async () => {
      set({ playing: false })
      await run(async () => {
        const p = await api.pick_video()
        if (p && p.loaded) set({ playhead: 0, selectedClip: null })
        if (p && !p.loaded && p.error) set({ status: p.error })
        return p && p.loaded ? p : null
      })
    },
    splitAtPlayhead: () => run(() => api.split(Math.round(get().playhead))),
    deleteSelected: async () => {
      const id = get().selectedClip
      if (!id) return
      if (get().project.clips.length <= 1) { set({ status: '마지막 클립은 삭제할 수 없습니다.' }); return }
      await run(() => api.delete_clip(id))
    },
    moveClip: (id, index) => run(() => api.move_clip(id, index)),
    undo: () => run(() => api.undo()),
    redo: () => run(() => api.redo()),
  }
})
