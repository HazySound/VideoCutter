/**
 * The open project: one video's timeline + subtitles + extract list + undo history.
 *
 * Every edit goes through here, is saved to data/<video id>/info.json after a
 * short debounce, and each save is also an undo point (so a burst of changes,
 * like a drag, is one undo step). Free of Electron imports — tests drive it
 * with a temp folder and a fake probe.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { coversWholeSource } from '../core/extractPlan'
import type { MediaInfo } from '../core/mediaInfo'
import {
  addSegment, cutCount, historyFromSaved, recordCut, removeSegment, renameSegment, segmentsFromSaved,
  updateSegmentTimes, type CutHistoryEntry, type Segment,
} from '../core/segments'
import {
  baseFor, DEFAULT_STYLE, emptyTrack, trackFromSaved, type Cue, type SubtitleStyle, type SubtitleTrack, type TextSpan,
} from '../core/subtitle'
import { decodeSubtitleBytes, parseSubtitleText } from '../core/subtitleImport'
import {
  deleteCueSpan, endAt, migrateToSourceAxis, MIN_CUE_MS, newCueAt, startAt, withTimes,
} from '../core/subtitleAxis'
import {
  deleteClip, ensurePrimarySource, moveClip, newId, splitAt, timelineForSource, timelineFromSaved, totalDuration,
  type Source, type Timeline,
} from '../core/timeline'
import { UndoHistory, type Snapshot } from '../core/undo'
import type { BackupEntry, BackupKind, CueRetime, ProjectView } from '../shared/api'
import { createBackup, listBackups, loadBackup } from './backup'
import { loadProjectFile, projectDir, saveProjectFile, type ProjectFile } from './projectFile'

export interface SessionDeps {
  dataDir: string
  probe(path: string): Promise<MediaInfo>
  videoId(path: string): string
  /** debounce before a change is written (and becomes an undo point) */
  saveDelayMs?: number
}

interface OpenProject {
  videoPath: string
  videoId: string
  primary: Source
  /** the file as loaded — fields this class doesn't manage ride along untouched */
  file: ProjectFile
  timeline: Timeline
  /** cue times are source ms (see core/subtitleAxis.ts) */
  subtitles: SubtitleTrack
  /**
   * Subtitles read from a file. A layer separate from `subtitles` so the two
   * never mix: one look for all of them, no positions, source ms as well, and
   * not part of undo. (Saved as `encode_subtitles`, the Python version's name.)
   */
  fileSubtitles: SubtitleTrack
  /** off = hidden from the preview and left out of exports */
  fileSubtitlesOn: boolean
  /** name of the file they were read from ('' = unknown) */
  fileSubtitleName: string
  segments: Segment[]
  history: CutHistoryEntry[]
  undo: UndoHistory
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** a subtitle file next to the video with the same name is picked up by itself, in this order */
const SIDECAR_EXTENSIONS = ['.srt', '.smi', '.sami', '.ass', '.ssa']

/** The cues of a subtitle file (throws if it can't be read or isn't one). */
function readSubtitleFile(path: string): Cue[] {
  return parseSubtitleText(extname(path), decodeSubtitleBytes(readFileSync(path))).map((c) => ({
    id: newId(), start_ms: c.start_ms, end_ms: c.end_ms, text: c.text,
    x: null, y: null, spans: null, box_style: null, source_id: null,
  }))
}

/** text of a newly added cue */
const NEW_CUE_TEXT = '자막'

export class ProjectSession {
  private project: OpenProject | null = null
  private saveTimer: NodeJS.Timeout | null = null

  constructor(private readonly deps: SessionDeps) {}

  // --- loading ---------------------------------------------------------------

  /** Open a video (and its saved project, if any). Throws if it isn't a readable video. */
  async open(path: string): Promise<ProjectView> {
    const info = await this.deps.probe(path)
    if (info.width <= 0 || info.durationMs <= 0) throw new Error('영상 정보를 읽을 수 없습니다.')
    this.flush()

    const videoId = this.deps.videoId(path)
    const file = loadProjectFile(this.deps.dataDir, videoId)
    const primary: Source = {
      id: videoId, path, video_id: videoId,
      duration_ms: info.durationMs, fps: info.fps || 30,
      width: info.width, height: info.height, has_audio: info.acodec !== null,
    }
    file.video_id = videoId
    file.video_meta = {
      original_path: path, size_bytes: statSync(path).size, duration_ms: primary.duration_ms,
      fps: primary.fps, width: primary.width, height: primary.height,
    }
    const timeline = this.loadTimeline(file.timeline, primary)
    let subtitles = trackFromSaved(file.subtitles)
    // files from before cues were glued to their footage hold timeline times
    if (subtitles.cues.length > 0 && file.subtitle_axis !== 'source') subtitles = migrateToSourceAxis(subtitles, timeline)
    let fileSubtitles = trackFromSaved(file.encode_subtitles)
    let fileSubtitleName = typeof file.file_subtitle_name === 'string' ? file.file_subtitle_name : ''
    if (fileSubtitles.cues.length === 0) {
      const stem = path.slice(0, path.length - extname(path).length)
      const sidecar = SIDECAR_EXTENSIONS.map((ext) => stem + ext).find((p) => existsSync(p))
      try {
        if (sidecar) {
          fileSubtitles = { ...fileSubtitles, cues: readSubtitleFile(sidecar) }
          fileSubtitleName = basename(sidecar)
        }
      } catch { /* not a usable subtitle file: carry on without it */ }
    }
    const project: OpenProject = {
      videoPath: path, videoId, primary, file,
      timeline, subtitles, fileSubtitles, fileSubtitleName,
      fileSubtitlesOn: file.file_subtitles_on !== false,
      segments: segmentsFromSaved(file.segments),
      history: historyFromSaved(file.cut_history),
      undo: new UndoHistory(),
    }
    this.project = project
    if (!project.undo.load(file.undo)) project.undo.reset(this.snapshot(project))
    this.save(project)
    return this.view()!
  }

  /**
   * The project's files were replaced from outside (a restored backup): drop
   * what is in memory WITHOUT saving it and read the video's project again.
   */
  async reload(): Promise<void> {
    const path = this.project?.videoPath
    if (!path) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.project = null
    await this.open(path)
  }

  /** Save and forget the open project. */
  close(): void {
    this.flush()
    this.project = null
  }

  private loadTimeline(saved: unknown, primary: Source): Timeline {
    return ensurePrimarySource(timelineFromSaved(saved, primary.duration_ms, primary.fps), primary)
  }

  // --- what the UI sees --------------------------------------------------------

  view(): ProjectView | null {
    const p = this.project
    if (!p) return null
    return {
      videoPath: p.videoPath, videoId: p.videoId,
      timeline: p.timeline, subtitles: p.subtitles, segments: p.segments,
      fileSubtitles: p.fileSubtitles, fileSubtitlesOn: p.fileSubtitlesOn, fileSubtitleName: p.fileSubtitleName,
      cutCounts: Object.fromEntries(p.segments.map((s) => [s.id, cutCount(p.history, s.start_ms, s.end_ms)])),
      thumbnails: {}, // file paths are in segments[].thumbnail_path; the api layer turns them into URLs
      canUndo: p.undo.canUndo(), canRedo: p.undo.canRedo(),
    }
  }

  /** The open project's state, for code that plans exports / serves media. */
  get current(): Readonly<Pick<OpenProject, 'videoPath' | 'videoId' | 'primary' | 'timeline' | 'subtitles' | 'fileSubtitles' | 'fileSubtitlesOn' | 'segments'>> | null {
    return this.project
  }

  // --- timeline edits ----------------------------------------------------------

  split(timelineMs: number): boolean {
    return this.editTimeline((tl) => splitAt(tl, Math.trunc(timelineMs)))
  }

  /** The last remaining clip can't be deleted (an empty timeline has nothing to show). */
  deleteClip(clipId: string): boolean {
    return this.editTimeline((tl) => (tl.clips.length <= 1 ? null : deleteClip(tl, clipId)))
  }

  moveClip(clipId: string, newIndex: number): boolean {
    return this.editTimeline((tl) => moveClip(tl, clipId, Math.trunc(newIndex)))
  }

  /** Back to the whole video as one clip. An edited timeline is backed up first. */
  resetTimeline(): boolean {
    if (this.project) this.backupCurrent(this.project, 'timeline')
    return this.editTimeline((_tl, p) => timelineForSource(p.primary))
  }

  // --- backups of the work history ------------------------------------------------

  private backupDir(p: OpenProject): string {
    return join(projectDir(this.deps.dataDir, p.videoId), 'backups')
  }

  /** Keep what is about to be replaced — unless there is nothing worth keeping. */
  private backupCurrent(p: OpenProject, kind: BackupKind): void {
    if (kind === 'timeline') {
      if (!coversWholeSource(p.timeline, p.primary.duration_ms)) createBackup(this.backupDir(p), kind, p.timeline)
    } else if (p.segments.length > 0) {
      createBackup(this.backupDir(p), kind, p.segments)
    }
  }

  listBackups(kind: BackupKind): BackupEntry[] {
    return this.project ? listBackups(this.backupDir(this.project), kind) : []
  }

  /** Replace the edit / extract list with a backup. False if the backup can't be read. */
  restoreBackup(kind: BackupKind, name: string): boolean {
    const p = this.project
    const data = p && loadBackup(this.backupDir(p), name)
    if (!p || data == null) return false
    this.backupCurrent(p, kind)
    if (kind === 'timeline') p.timeline = this.loadTimeline(data, p.primary)
    else p.segments = segmentsFromSaved(data)
    this.scheduleSave()
    return true
  }

  private editTimeline(edit: (tl: Timeline, p: OpenProject) => Timeline | null): boolean {
    const p = this.project
    const next = p && edit(p.timeline, p)
    if (!p || !next) return false
    p.timeline = next
    this.scheduleSave()
    return true
  }

  // --- extract list (times are source ms of the primary video) -------------------

  addSegment(startMs: number, endMs: number): Segment | null {
    const p = this.project
    if (!p || Math.abs(endMs - startMs) < 1) return null
    const { segments, added } = addSegment(p.segments, startMs, endMs, p.primary.fps)
    p.segments = segments
    this.scheduleSave()
    return added
  }

  removeSegment(id: string): boolean {
    return this.editSegments((segs) => removeSegment(segs, id))
  }

  /** Remove several at once: one change, so one Ctrl+Z brings them all back. */
  removeSegments(ids: string[]): boolean {
    return this.editSegments((segs) => ids.reduce(removeSegment, segs))
  }

  /** Empty the extract list (backed up first; the cut history is kept). */
  resetSegments(): boolean {
    if (this.project) this.backupCurrent(this.project, 'segments')
    return this.editSegments(() => [])
  }

  renameSegment(id: string, title: string): boolean {
    return this.editSegments((segs) => renameSegment(segs, id, title))
  }

  setSegmentTimes(id: string, startMs: number, endMs: number): boolean {
    return this.editSegments((segs, p) => updateSegmentTimes(segs, id, p.primary.fps, { startMs, endMs }))
  }

  setSegmentThumbnail(id: string, path: string): boolean {
    const p = this.project
    if (!p) return false
    const withPicture = (segs: Segment[]): Segment[] => segs.map((s) => (s.id === id ? { ...s, thumbnail_path: path } : s))
    // A picture is not an edit of its own: if the edit that needed it is already an undo
    // point, the picture joins that point (else one Ctrl+Z would only take the picture away).
    const point = p.undo.current()
    if (!this.saveTimer && point && Array.isArray(point.segments)) point.segments = withPicture(point.segments as Segment[])
    return this.editSegments(withPicture)
  }

  /** Remember that this range was exported (survives deleting the segment). */
  recordCut(startMs: number, endMs: number, outputPath: string): void {
    const p = this.project
    if (!p) return
    p.history = recordCut(p.history, startMs, endMs, outputPath)
    this.scheduleSave()
  }

  private editSegments(edit: (segs: Segment[], p: OpenProject) => Segment[]): boolean {
    const p = this.project
    if (!p) return false
    p.segments = edit(p.segments, p)
    this.scheduleSave()
    return true
  }

  // --- subtitles (cue times are source ms; the UI talks in timeline ms) -------------

  /** A new cue starting at the playhead. null = no video there. */
  addCue(timelineMs: number): Cue | null {
    const p = this.project
    // (at the very end of the video there is no frame to start on: use the last one)
    const cue = p && newCueAt(p.timeline, Math.min(timelineMs, totalDuration(p.timeline.clips) - 1), NEW_CUE_TEXT)
    if (!p || !cue) return null
    p.subtitles = { ...p.subtitles, cues: [...p.subtitles.cues, cue] }
    this.scheduleSave()
    return cue
  }

  /** Delete a cue — or only its part inside a source range (one row of a scattered cue). */
  removeCue(id: string, srcStart?: number, srcEnd?: number): boolean {
    const p = this.project
    const next = p && deleteCueSpan(p.subtitles, id, srcStart, srcEnd)
    if (!p || !next) return false
    p.subtitles = next
    this.scheduleSave()
    return true
  }

  setCueText(id: string, text: string, spans: TextSpan[] | null): boolean {
    return this.editCue(id, (c) => ({ ...c, text, spans }))
  }

  retimeCue(id: string, change: CueRetime): boolean {
    return this.editCue(id, (c, p) => {
      let start: number | null = null
      let end: number | null = null
      if (change.startTl !== undefined) start = startAt(p.timeline, change.startTl)?.ms ?? null
      if (change.endTl !== undefined) end = endAt(p.timeline, change.endTl)?.ms ?? null
      if (change.durationMs !== undefined) end = c.start_ms + Math.max(MIN_CUE_MS, Math.trunc(change.durationMs))
      if (change.nudge?.which === 'start') start = c.start_ms + Math.trunc(change.nudge.ms)
      if (change.nudge?.which === 'end') end = c.end_ms + Math.trunc(change.nudge.ms)
      return start === null && end === null ? c : withTimes(c, start, end)
    })
  }

  /** Centre of the text as a fraction of the picture. */
  setCuePosition(id: string, x: number, y: number): boolean {
    const clamp = (v: number): number => Math.max(0, Math.min(1, v))
    return this.editCue(id, (c) => ({ ...c, x: clamp(x), y: clamp(y) }))
  }

  /** Change this cue's base style. The first change gives it its own copy of the global style. */
  setCueStyle(id: string, change: Partial<SubtitleStyle>): boolean {
    return this.editCue(id, (c, p) => ({ ...c, box_style: { ...baseFor(p.subtitles, c), ...change } }))
  }

  /** Make this cue's base style the global one, for every cue (their own base styles are dropped). */
  applyCueStyleToAll(id: string): boolean {
    const p = this.project
    const cue = p?.subtitles.cues.find((c) => c.id === id)
    if (!p || !cue) return false
    p.subtitles = {
      style: { ...baseFor(p.subtitles, cue) },
      cues: p.subtitles.cues.map((c) => ({ ...c, box_style: null })),
    }
    this.scheduleSave()
    return true
  }

  private editCue(id: string, edit: (cue: Cue, p: OpenProject) => Cue): boolean {
    const p = this.project
    if (!p || !p.subtitles.cues.some((c) => c.id === id)) return false
    p.subtitles = { ...p.subtitles, cues: p.subtitles.cues.map((c) => (c.id === id ? edit(c, p) : c)) }
    this.scheduleSave()
    return true
  }

  // --- subtitles from a file (their own layer; not part of undo) --------------------

  /** Replace the file subtitles with a file's (their look is kept) and turn them on. Returns how many; throws if unreadable. */
  importSubtitleFile(path: string): number {
    const p = this.project
    if (!p) return 0
    const cues = readSubtitleFile(path)
    if (cues.length === 0) return 0
    p.fileSubtitles = { ...p.fileSubtitles, cues }
    p.fileSubtitleName = basename(path)
    p.fileSubtitlesOn = true
    this.scheduleSave()
    return cues.length
  }

  /** Show / hide the file subtitles (preview and exports). */
  setFileSubtitlesOn(on: boolean): boolean {
    const p = this.project
    if (!p) return false
    p.fileSubtitlesOn = on
    this.scheduleSave()
    return true
  }

  /** The one look shared by every file subtitle. */
  setFileStyle(change: Partial<SubtitleStyle>): boolean {
    const p = this.project
    if (!p) return false
    p.fileSubtitles = { ...p.fileSubtitles, style: { ...p.fileSubtitles.style, ...change } }
    this.scheduleSave()
    return true
  }

  // --- undo / redo -------------------------------------------------------------

  undo(): boolean {
    return this.step((h) => h.undo())
  }

  redo(): boolean {
    return this.step((h) => h.redo())
  }

  private step(move: (h: UndoHistory) => Snapshot | null): boolean {
    this.flush() // a change still waiting to be saved must become its own undo point first
    const p = this.project
    const snap = p && move(p.undo)
    if (!p || !snap) return false
    p.timeline = this.loadTimeline(snap.timeline, p.primary)
    p.segments = segmentsFromSaved(snap.segments)
    p.subtitles = snap.subtitles == null ? emptyTrack() : trackFromSaved(snap.subtitles)
    this.save(p)
    return true
  }

  // --- persistence -------------------------------------------------------------

  private snapshot(p: OpenProject): Snapshot {
    return {
      timeline: p.timeline,
      // "no subtitles" is always written the same way, so undoing back to it isn't seen as a new change
      subtitles: p.subtitles.cues.length === 0 && sameJson(p.subtitles.style, DEFAULT_STYLE) ? null : p.subtitles,
      segments: p.segments,
      selected_sub: null,
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.flush(), this.deps.saveDelayMs ?? 200)
  }

  /** Write pending changes now (recording an undo point). Safe to call anytime. */
  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    const p = this.project
    if (!p) return
    p.undo.record(this.snapshot(p))
    this.save(p)
  }

  private save(p: OpenProject): void {
    p.file.timeline = p.timeline
    if (p.subtitles.cues.length > 0 || p.file.subtitles != null) {
      p.file.subtitles = p.subtitles
      p.file.subtitle_axis = 'source'
    }
    if (p.fileSubtitles.cues.length > 0 || p.file.encode_subtitles != null) p.file.encode_subtitles = p.fileSubtitles
    if (p.fileSubtitleName) p.file.file_subtitle_name = p.fileSubtitleName
    // only written once it was ever turned off, so files that never used it stay as they were
    if (!p.fileSubtitlesOn || p.file.file_subtitles_on != null) p.file.file_subtitles_on = p.fileSubtitlesOn
    p.file.segments = p.segments
    p.file.cut_history = p.history
    p.file.undo = p.undo.toJSON()
    saveProjectFile(this.deps.dataDir, p.videoId, p.file)
  }
}
