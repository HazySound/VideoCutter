/**
 * UI state. The project itself lives in the main process; this holds the last
 * `ProjectView` it sent plus what only the window cares about (playhead,
 * selection, playing, the marked range). Every edit is: call the api → replace
 * `project`.
 */
import { create } from 'zustand'
import { sourceRangeOnTimeline, sourceTimeOnTimeline, timelineRangeToSource } from '../../core/extractPlan'
import { locate, sourceKey, totalDuration, type Timeline } from '../../core/timeline'
import { FONT_FAMILY, type SubtitleStyle, type TextSpan } from '../../core/subtitle'
import type {
  BackupKind, CueRetime, FontEntry, DriveStatus, JobProgress, JobResult, OpenResult, ProjectView, Settings, UpdateOffer,
} from '../../shared/api'
import { UI_SCALE_MAX, UI_SCALE_MIN, UI_SCALE_STEP } from '../../shared/api'
import { api } from './lib/api'

/** Values a cue shows while it is being dragged / a slider is moving — saved only on release. */
export interface CueDraft {
  id: string
  x?: number
  y?: number
  style?: Partial<SubtitleStyle>
}

/** A result message shown until dismissed (after an export). */
export interface Notice {
  tone: 'ok' | 'warn'
  title: string
  lines: string[]
  /** offer an "open folder" button */
  showFolder: boolean
}

/**
 * The range being marked for the extract list. Kept as moments of the ORIGINAL
 * video (source ms), not screen positions — so when clips are reordered or
 * removed the marks travel with the footage they were put on.
 */
export interface Marks {
  in: number | null
  out: number | null
}

/** Where the marks currently sit on the timeline (null = not set, or that footage was removed). */
export function marksOnTimeline(tl: Timeline, marks: Marks): { in: number | null; out: number | null; joined: boolean } {
  const tlIn = marks.in === null ? null : sourceTimeOnTimeline(tl, marks.in, 'start')
  const tlOut = marks.out === null ? null : sourceTimeOnTimeline(tl, marks.out, 'end')
  // joined = the footage between the two marks is still one uninterrupted stretch
  const joined = tlIn !== null && tlOut !== null && tlIn < tlOut && timelineRangeToSource(tl, tlIn, tlOut) !== null
  return { in: tlIn, out: tlOut, joined }
}

/** Is there something for "add to list" / "apply range change" to do? (false while nothing was changed) */
export function canCommitMarks(s: Pick<State, 'project' | 'marks' | 'editingSegment'>): boolean {
  const { in: a, out: b } = s.marks
  if (!s.project || a === null || b === null || a >= b) return false
  if (!s.editingSegment) return true
  const seg = s.project.segments.find((x) => x.id === s.editingSegment)
  return !!seg && (seg.start_ms !== a || seg.end_ms !== b)
}

export type RightTab = 'subs' | 'extract'

interface State {
  project: ProjectView | null
  settings: Settings | null
  /** timeline position the preview shows, in ms */
  playhead: number
  playing: boolean
  /** bumps whenever something other than playback moved the playhead */
  seekSeq: number
  selectedClip: string | null
  /** how far ← / → move the playhead */
  seekStepMs: number
  status: string
  marks: Marks
  /** the extract-list entry whose range the marks are editing (null = marks make a new entry) */
  editingSegment: string | null
  /** the entry added last — the list highlights it for a moment so it is easy to spot */
  addedSegment: string | null
  /** extract-list entries left out of "export segments" */
  unchecked: string[]
  /** the subtitle being edited (it has the frame in the preview) */
  selectedCue: string | null
  cueDraft: CueDraft | null
  /** which list the right panel shows */
  rightTab: RightTab
  /** the file subtitles' look while a slider / colour picker is moving */
  fileDraft: Partial<SubtitleStyle> | null
  /** how much louder exports make the sound (1–4; not remembered between runs) */
  volume: number
  /** burn the hand-made subtitles into extracted segments */
  withSubtitles: boolean
  fonts: FontEntry[]
  /** the running export, if any */
  progress: JobProgress | null
  /** the Google Drive backup's state (null until first heard) */
  drive: DriveStatus | null
  setDrive: (status: DriveStatus) => void
  /** a newer version that is downloaded and ready to install */
  /** a newer version that is out, and whether its dialog is showing */
  update: UpdateOffer | null
  updateOpen: boolean
  /** a check asked for by hand: 'checking', or what it found to say (null = nothing to say) */
  updateCheck: string | null
  /** this app's version */
  version: string
  setUpdateOpen: (open: boolean) => void
  /** Open the version window: the waiting update if there is one, else look for one now. */
  checkForUpdate: () => Promise<void>
  setUpdate: (offer: UpdateOffer | null) => void
  notice: Notice | null

  setProject: (p: ProjectView | null) => void
  /** from playback — does not seek the video */
  setPlayhead: (ms: number) => void
  /** from the user (timeline, keys) — seeks the video */
  seekTo: (ms: number) => void
  setPlaying: (on: boolean) => void
  selectClip: (id: string | null) => void
  toggleSnap: () => void
  setSeekStep: (ms: number) => void
  setStatus: (text: string) => void
  setProgress: (p: JobProgress | null) => void
  dismissNotice: () => void

  openVideo: (path?: string) => Promise<void>
  closeVideo: () => Promise<void>
  splitAtPlayhead: () => Promise<void>
  deleteSelected: () => Promise<void>
  moveClip: (id: string, index: number) => Promise<void>
  /** Reset the edit or the extract list (what was there is backed up). */
  resetWork: (kind: BackupKind) => Promise<void>
  restoreWork: (kind: BackupKind, backupName: string) => Promise<void>
  undo: () => Promise<void>
  redo: () => Promise<void>

  /** Put the start / end mark at the playhead. */
  setMark: (which: 'in' | 'out') => void
  /** Drag a mark to a timeline position; the preview follows it. */
  dragMark: (which: 'in' | 'out', timelineMs: number) => void
  /** Set a mark from a typed timeline time. False = refused (the status says why). */
  typeMark: (which: 'in' | 'out', timelineMs: number) => boolean
  clearMarks: () => void
  /** Add the marked range to the extract list (or apply it to the entry being edited). */
  commitMarks: () => Promise<void>
  addClipToExtract: (clipId: string) => Promise<void>
  /** Jump to an extract-list entry and load its range into the marks for adjusting. */
  selectSegment: (id: string) => void
  removeSegment: (id: string) => Promise<void>
  /** Take every ticked entry off the extract list. */
  removeCheckedSegments: () => Promise<void>
  renameSegment: (id: string, title: string) => Promise<void>
  toggleSegment: (id: string) => void
  /** Tick or untick every extract-list entry. */
  setAllSegmentsChecked: (on: boolean) => void

  setRightTab: (tab: RightTab) => void
  setWithSubtitles: (on: boolean) => void
  /** A new subtitle at the playhead; it becomes the selected one. */
  addCue: () => Promise<void>
  /** Select a subtitle (null = none), optionally moving the playhead to a timeline position. */
  selectCue: (id: string | null, seekTl?: number) => void
  /** Delete a subtitle, or (given a source range) just the part one list row stands for. */
  removeCue: (id: string, srcStart?: number, srcEnd?: number) => Promise<void>
  setCueText: (id: string, text: string, spans: TextSpan[] | null) => Promise<void>
  retimeCue: (id: string, change: CueRetime) => Promise<void>
  setCueDraft: (draft: CueDraft | null) => void
  setCuePosition: (id: string, x: number, y: number) => Promise<void>
  setCueStyle: (id: string, change: Partial<SubtitleStyle>) => Promise<void>
  applyCueStyleToAll: (id: string) => Promise<void>
  saveSubtitleFile: () => Promise<void>
  loadFonts: () => Promise<void>

  /** Copy the old program's work history and settings into this version. */
  importOldData: () => Promise<void>
  /** Read a subtitle file as the file-subtitle layer (replacing the one there). */
  importSubtitleFile: () => Promise<void>
  setFileDraft: (style: Partial<SubtitleStyle> | null) => void
  setFileStyle: (change: Partial<SubtitleStyle>) => Promise<void>
  /** Show / hide the file subtitles, in the preview and in exports alike. */
  setFileSubtitlesOn: (on: boolean) => Promise<void>
  setVolume: (times: number) => void

  exportSegments: () => Promise<void>
  exportTimeline: () => Promise<void>
  cancelExport: () => Promise<void>

  loadSettings: () => Promise<void>
  updateSettings: (change: Partial<Settings>) => Promise<void>
  /** the whole window one step larger (1) or smaller (-1), or back to normal (0) */
  stepUiScale: (dir: 1 | -1 | 0) => void
  chooseOutputDir: () => Promise<void>
}

const NO_MARKS: Marks = { in: null, out: null }

function noticeFor(result: JobResult, what: string): Notice | null {
  if (!result.started) return { tone: 'warn', title: result.error, lines: [], showFolder: false }
  const ok = result.files.filter((f) => f.ok).length
  const problems = [
    ...result.files.filter((f) => !f.ok).map((f) => `${f.title}: ${f.error ?? '실패'}`),
    ...result.skipped.map((s) => `${s.title}: ${s.reason}`),
  ]
  if (result.cancelled) {
    return { tone: 'warn', title: `${what} 취소됨 (완료된 파일 ${ok}개)`, lines: [], showFolder: ok > 0 }
  }
  if (ok === 0 && problems.length === 0) return null
  return {
    tone: problems.length ? 'warn' : 'ok',
    title: problems.length ? `${what}: ${ok}개 완료, ${problems.length}개 실패` : `${what} 완료 (파일 ${ok}개)`,
    lines: problems.slice(0, 8),
    showFolder: ok > 0,
  }
}

export const useStore = create<State>((set, get) => {
  /** Take a fresh project from the main process, keeping playhead/selection valid. */
  const apply = (p: ProjectView | null): void => {
    if (!p) return
    const { playhead, selectedClip, seekSeq, editingSegment, unchecked, selectedCue } = get()
    const ids = new Set(p.segments.map((s) => s.id))
    set({
      project: p,
      playhead: Math.min(playhead, totalDuration(p.timeline.clips)),
      selectedClip: p.timeline.clips.some((c) => c.id === selectedClip) ? selectedClip : null,
      editingSegment: editingSegment && ids.has(editingSegment) ? editingSegment : null,
      unchecked: unchecked.filter((id) => ids.has(id)),
      selectedCue: p.subtitles.cues.some((c) => c.id === selectedCue) ? selectedCue : null,
      cueDraft: null,
      fileDraft: null,
      seekSeq: seekSeq + 1,
    })
  }
  const edit = async (call: () => Promise<ProjectView | null>): Promise<void> => apply(await call())
  /**
   * Put a mark at a timeline position (it is stored as a moment of the original video).
   * A start can't reach the end, nor an end the start:
   *  - 'button' / 'drag': it stops 1ms short of the other mark
   *  - 'typed': it is refused with a message
   * The two marks must enclose one uninterrupted stretch of footage. If they wouldn't,
   * a drag is refused (the mark stops at the cut); otherwise this mark starts a new range.
   * Returns the timeline position used, or null if nothing changed.
   */
  const placeMark = (which: 'in' | 'out', timelineMs: number, how: 'button' | 'drag' | 'typed'): number | null => {
    const { project, marks } = get()
    if (!project) return null
    const tl = project.timeline
    const total = totalDuration(tl.clips)
    if (total < 1) return null
    const shown = marksOnTimeline(tl, marks)
    const otherAt = which === 'in' ? shown.out : shown.in
    let at = Math.round(Math.max(0, Math.min(timelineMs, total)))
    if (otherAt !== null && (which === 'in' ? at >= otherAt : at <= otherAt)) {
      if (how === 'typed') {
        set({ status: which === 'in' ? '시작 시간이 끝 시간보다 작아야 합니다.' : '끝 시간이 시작 시간보다 커야 합니다.' })
        return null
      }
      at = which === 'in' ? otherAt - 1 : otherAt + 1
    }
    at = which === 'in' ? Math.min(at, total - 1) : Math.max(at, 1)
    // the frame the mark sits on: a start marks the frame at that position, an end the one just before it
    const loc = locate(tl.clips, which === 'in' ? at : at - 1)
    if (!loc) return null
    if (sourceKey(tl, tl.clips[loc.index].source_id) !== tl.primary) {
      set({ status: '추출 목록에는 처음 연 영상의 구간만 넣을 수 있습니다.' })
      return null
    }
    const mine = which === 'in' ? loc.sourceMs : loc.sourceMs + 1
    const other = which === 'in' ? marks.out : marks.in
    const next: Marks = which === 'in' ? { in: mine, out: other } : { in: other, out: mine }
    if (other !== null && !marksOnTimeline(tl, next).joined) {
      if (how === 'drag') return null
      set({ marks: { ...NO_MARKS, [which]: mine }, status: '편집으로 끊긴 곳을 넘어가서, 구간을 여기서 새로 시작합니다.' })
      return at
    }
    set({ marks: next, status: '' })
    return at
  }
  /** between pressing an export button and its first progress report (planning takes a moment) */
  let starting = false
  const runExport = async (call: () => Promise<JobResult>, what: string): Promise<void> => {
    if (starting || get().progress) return
    starting = true
    set({ playing: false, notice: null, status: `${what} 준비 중…` })
    try {
      set({ notice: noticeFor(await call(), what), status: '' })
    } finally {
      starting = false
    }
  }

  return {
    project: null,
    settings: null,
    playhead: 0,
    playing: false,
    seekSeq: 0,
    selectedClip: null,
    seekStepMs: 5000,
    status: '',
    marks: NO_MARKS,
    editingSegment: null,
    addedSegment: null,
    selectedCue: null,
    cueDraft: null,
    rightTab: 'extract',
    withSubtitles: true,
    fileDraft: null,
    volume: 1,
    fonts: [],
    unchecked: [],
    progress: null,
    drive: null,
    setDrive: (status) => set({ drive: status }),
    update: null,
    updateOpen: false,
    updateCheck: null,
    version: '',
    setUpdate: (offer) => set({ update: offer, updateOpen: offer !== null }),
    setUpdateOpen: (open) => set(open ? { updateOpen: true } : { updateOpen: false, updateCheck: null }),
    checkForUpdate: async () => {
      if (get().update) return set({ updateOpen: true })
      set({ updateOpen: true, updateCheck: 'checking' })
      // a newer version arrives as the `update` event (and shows itself); anything else is said here
      set({ updateCheck: await api.checkForUpdate() })
    },
    notice: null,

    setProject: apply,
    setPlayhead: (ms) => set({ playhead: ms }),
    seekTo: (ms) => {
      const duration = totalDuration(get().project?.timeline.clips ?? [])
      set({ playhead: Math.max(0, Math.min(ms, duration)), seekSeq: get().seekSeq + 1 })
    },
    setPlaying: (on) => set({ playing: on }),
    selectClip: (id) => set({ selectedClip: id }),
    toggleSnap: () => void get().updateSettings({ snap: !(get().settings?.snap ?? true) }),
    setSeekStep: (ms) => set({ seekStepMs: ms }),
    setStatus: (text) => set({ status: text }),
    setProgress: (p) => set({ progress: p }),
    dismissNotice: () => set({ notice: null }),

    openVideo: async (path) => {
      if (get().progress) return
      set({ playing: false })
      const result: OpenResult | null = path ? await api.openVideo(path) : await api.openVideoDialog()
      if (!result) return
      if (!result.ok) {
        set({ status: result.error })
        return
      }
      set({ playhead: 0, selectedClip: null, status: '', marks: NO_MARKS, editingSegment: null, unchecked: [], notice: null, selectedCue: null })
      apply(result.project)
    },
    closeVideo: async () => {
      if (get().progress) return
      await api.closeVideo()
      set({
        project: null, playing: false, playhead: 0, selectedClip: null, status: '',
        marks: NO_MARKS, editingSegment: null, unchecked: [], notice: null, selectedCue: null, cueDraft: null,
      })
    },
    splitAtPlayhead: () => edit(() => api.split(Math.round(get().playhead))),
    deleteSelected: async () => {
      const { selectedClip, project } = get()
      if (!selectedClip || !project) return
      if (project.timeline.clips.length <= 1) {
        set({ status: '마지막 남은 클립은 삭제할 수 없습니다.' })
        return
      }
      await edit(() => api.deleteClip(selectedClip))
    },
    moveClip: (id, index) => edit(() => api.moveClip(id, index)),
    resetWork: async (kind) => {
      await edit(() => (kind === 'timeline' ? api.resetTimeline() : api.resetSegments()))
      set({ status: '초기화했습니다. 이전 상태는 백업해 두었습니다.' })
    },
    restoreWork: async (kind, backupName) => {
      const result = await api.restoreBackup(kind, backupName)
      if (result.ok) apply(result.project)
      set({ status: result.ok ? '백업에서 복원했습니다.' : result.error })
    },
    undo: () => edit(() => api.undo()),
    redo: () => edit(() => api.redo()),

    setMark: (which) => void placeMark(which, get().playhead, 'button'),
    dragMark: (which, timelineMs) => {
      const at = placeMark(which, timelineMs, 'drag')
      if (at !== null) get().seekTo(at)
    },
    typeMark: (which, timelineMs) => {
      const at = placeMark(which, timelineMs, 'typed')
      if (at !== null) get().seekTo(at)
      return at !== null
    },
    clearMarks: () => set({ marks: NO_MARKS, editingSegment: null }),
    commitMarks: async () => {
      const { project, marks, editingSegment } = get()
      if (!project || !canCommitMarks(get())) return
      const startMs = marks.in!
      const endMs = marks.out!
      const before = new Set(project.segments.map((s) => s.id))
      await edit(() => (editingSegment
        ? api.setSegmentTimes(editingSegment, startMs, endMs)
        : api.addSegment(startMs, endMs)))
      // back to "ready for the next range", as the old program did
      const added = editingSegment ? null : get().project?.segments.find((s) => !before.has(s.id))
      set({
        marks: NO_MARKS,
        editingSegment: null,
        addedSegment: added?.id ?? null,
        status: editingSegment ? '구간을 수정했습니다.' : '추출 목록에 추가했습니다.',
        rightTab: 'extract',
      })
    },
    addClipToExtract: async (clipId) => {
      const tl = get().project?.timeline
      const clip = tl?.clips.find((c) => c.id === clipId)
      if (!tl || !clip) return
      if (sourceKey(tl, clip.source_id) !== tl.primary) {
        set({ status: '추출 목록에는 처음 연 영상의 구간만 넣을 수 있습니다.' })
        return
      }
      const before = new Set(get().project?.segments.map((s) => s.id))
      await edit(() => api.addSegment(clip.src_in_ms, clip.src_out_ms))
      const added = get().project?.segments.find((s) => !before.has(s.id))
      set({ addedSegment: added?.id ?? null, status: '클립을 추출 목록에 추가했습니다.', rightTab: 'extract' })
    },
    selectSegment: (id) => {
      const { project, seekTo } = get()
      const seg = project?.segments.find((s) => s.id === id)
      if (!project || !seg) return
      const at = sourceRangeOnTimeline(project.timeline, seg.start_ms, seg.end_ms)
      if (!at) {
        set({ status: '이 구간은 편집에서 삭제된 부분입니다.', editingSegment: null, marks: NO_MARKS })
        return
      }
      set({ playing: false, status: '', editingSegment: id, marks: { in: seg.start_ms, out: seg.end_ms } })
      seekTo(at.start)
    },
    removeSegment: (id) => edit(() => api.removeSegment(id)),
    removeCheckedSegments: () => {
      const { project, unchecked } = get()
      const ids = (project?.segments ?? []).filter((s) => !unchecked.includes(s.id)).map((s) => s.id)
      return edit(() => api.removeSegments(ids))
    },
    renameSegment: (id, title) => edit(() => api.renameSegment(id, title)),
    toggleSegment: (id) => {
      const { unchecked } = get()
      set({ unchecked: unchecked.includes(id) ? unchecked.filter((x) => x !== id) : [...unchecked, id] })
    },

    setAllSegmentsChecked: (on) => set({ unchecked: on ? [] : (get().project?.segments ?? []).map((s) => s.id) }),

    setRightTab: (tab) => set({ rightTab: tab }),
    setWithSubtitles: (on) => set({ withSubtitles: on }),
    addCue: async () => {
      const before = new Set(get().project?.subtitles.cues.map((c) => c.id))
      await edit(() => api.addCue(Math.round(get().playhead)))
      const added = get().project?.subtitles.cues.find((c) => !before.has(c.id))
      if (added) set({ selectedCue: added.id, rightTab: 'subs', status: '' })
    },
    selectCue: (id, seekTl) => {
      set(id ? { selectedCue: id, rightTab: 'subs' } : { selectedCue: null })
      if (seekTl !== undefined) get().seekTo(seekTl)
    },
    removeCue: (id, srcStart, srcEnd) => edit(() => api.removeCue(id, srcStart, srcEnd)),
    setCueText: (id, text, spans) => edit(() => api.setCueText(id, text, spans)),
    retimeCue: (id, change) => edit(() => api.retimeCue(id, change)),
    setCueDraft: (draft) => set({ cueDraft: draft }),
    setCuePosition: (id, x, y) => edit(() => api.setCuePosition(id, x, y)),
    setCueStyle: (id, change) => edit(() => api.setCueStyle(id, change)),
    applyCueStyleToAll: async (id) => {
      await edit(() => api.applyCueStyleToAll(id))
      set({ status: '이 자막의 스타일을 모든 자막에 적용했습니다.' })
    },
    saveSubtitleFile: async () => {
      const result = await api.saveSubtitleFile()
      set({ status: result.ok ? `자막 파일을 저장했습니다: ${result.name}` : result.error })
    },
    loadFonts: async () => {
      const fonts = await api.listFonts()
      set({ fonts })
      // fonts Windows doesn't know (the app's own fonts folder) are loaded from their files
      for (const f of fonts) {
        if (f.installed || f.family === FONT_FAMILY) continue
        for (const bold of [false, true]) {
          if (!(bold ? f.hasBold : f.hasRegular)) continue
          const data = await api.fontData(f.family, bold)
          if (!data) continue
          const face = new FontFace(f.family, data.slice().buffer, { weight: bold ? '700' : '400' })
          void face.load().then((loaded) => document.fonts.add(loaded)).catch(() => {})
        }
      }
    },

    importSubtitleFile: async () => {
      const result = await api.importSubtitleFile()
      if (!result) return
      if (result.ok) apply(result.project)
      set({ status: result.ok ? `불러옴: ${result.name} (${result.count}개)` : result.error })
    },
    setFileDraft: (style) => set({ fileDraft: style }),
    setFileStyle: (change) => edit(() => api.setFileStyle(change)),
    setFileSubtitlesOn: (on) => edit(() => api.setFileSubtitlesOn(on)),
    importOldData: async () => {
      const result = await api.importOldData()
      if (!result) return
      if (!result.ok) {
        set({ status: result.error })
        return
      }
      const kept = result.kept > 0 ? ` (이 버전의 작업이 더 최신인 ${result.kept}개는 그대로 둠)` : ''
      const drive = result.driveLinked ? ' 구글 드라이브 로그인도 그대로 이어받았습니다.' : ''
      void get().loadFonts()
      set({
        settings: result.settings,
        status: `기존 작업 기록을 가져왔습니다: 영상 ${result.imported}개${kept}.${drive} 그 영상을 열면 이어서 작업할 수 있습니다.`,
      })
    },
    setVolume: (times) => set({ volume: Math.max(1, Math.min(4, Math.round(times * 10) / 10)) }),

    exportSegments: async () => {
      const { project, unchecked, withSubtitles, volume } = get()
      if (!project) return
      const ids = project.segments.filter((s) => !unchecked.includes(s.id)).map((s) => s.id)
      await runExport(() => api.exportSegments(ids, { subtitles: withSubtitles, volume }), '구간 추출')
    },
    exportTimeline: () => runExport(() => api.exportTimeline({ volume: get().volume }), '편집한 영상 내보내기'),
    cancelExport: () => api.cancelExport(),

    loadSettings: async () => set({ settings: await api.getSettings() }),
    updateSettings: async (change) => set({ settings: await api.updateSettings(change) }),
    stepUiScale: (dir) => {
      const now = get().settings?.uiScale ?? 1
      const next = dir === 0 ? 1 : Math.round((now + dir * UI_SCALE_STEP) * 100) / 100
      if (next !== now && next >= UI_SCALE_MIN && next <= UI_SCALE_MAX) void get().updateSettings({ uiScale: next })
    },
    chooseOutputDir: async () => set({ settings: await api.chooseOutputDir() }),
  }
})
