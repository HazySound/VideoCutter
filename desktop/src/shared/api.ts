/**
 * The contract between the window (renderer) and the app (main process).
 *
 * The renderer calls `api.<method>(...)`; every call is one IPC round trip to
 * the object implementing `Api` in src/main/api.ts. Anything that changes the
 * project returns the fresh `ProjectView`, so the UI just replaces its state.
 * Long-running work reports back through `AppEvents`.
 */
import type { Segment } from '../core/segments'
import type { SubtitleStyle, SubtitleTrack, TextSpan } from '../core/subtitle'
import type { Timeline } from '../core/timeline'

/** Everything the UI needs to draw the open project. */
export interface ProjectView {
  videoPath: string
  videoId: string
  timeline: Timeline
  /** cue times are SOURCE time — core/subtitleAxis.ts places them on the timeline */
  subtitles: SubtitleTrack
  /**
   * Subtitles read from a file: a layer of their own under the hand-made ones.
   * One shared look, no positions, not editable; times are SOURCE time too.
   */
  fileSubtitles: SubtitleTrack
  /** off = that layer is neither shown nor burned into exports (remembered per video) */
  fileSubtitlesOn: boolean
  /** the file they came from ('' = not known) */
  fileSubtitleName: string
  /** the extract list — ranges of the primary source, in SOURCE time */
  segments: Segment[]
  /** segment id → how many times that exact range has been exported */
  cutCounts: Record<string, number>
  /** segment id → image URL of its first frame */
  thumbnails: Record<string, string>
  canUndo: boolean
  canRedo: boolean
}

export type OpenResult = { ok: true; project: ProjectView } | { ok: false; error: string }
/** `mpv`: no URL; the mpv preview plays this source (src/shared/preview.ts) */
export type MediaUrlResult = { ok: true; url: string } | { ok: true; mpv: true } | { ok: false; error: string }

export interface Settings {
  /** folder exports go to (unless saveToSource) */
  outputDir: string
  /** write exports next to the source video instead */
  saveToSource: boolean
  /** true = frame-accurate cuts (re-encode); false = fast stream copy when possible */
  preciseCut: boolean
  /** the playhead (and a dragged range mark) sticks to clip edges and range marks */
  snap: boolean
  /** how large the whole window is drawn (1 = normal) */
  uiScale: number
  /** width of the right-hand panel (subtitles / extract list), in rem */
  panelWidth: number
}

export const PANEL_WIDTH = 23
export const PANEL_WIDTH_MIN = 18
export const PANEL_WIDTH_MAX = 42

export const UI_SCALE_MIN = 0.8
export const UI_SCALE_MAX = 1.4
export const UI_SCALE_STEP = 0.05

/** A change to a cue's times. Positions are timeline ms (what the user sees). */
export interface CueRetime {
  startTl?: number
  endTl?: number
  /** keep the start, make the cue this long */
  durationMs?: number
  /** move one end by this much (e.g. one frame) */
  nudge?: { which: 'start' | 'end'; ms: number }
}

/** A font subtitles can use. */
export interface FontEntry {
  family: string
  /** Windows knows it, so it can be drawn by name; otherwise the window loads the file via fontData() */
  installed: boolean
  hasRegular: boolean
  hasBold: boolean
}

/** A subtitle file was read as the file-subtitle layer. */
export type ImportResult = { ok: true; project: ProjectView; name: string; count: number } | { ok: false; error: string }

export type OldDataResult =
  /** imported = videos brought over; kept = videos whose work here was newer, left alone; driveLinked = its Google sign-in came along */
  | { ok: true; imported: number; kept: number; settings: Settings; driveLinked: boolean }
  | { ok: false; error: string }

/** Choices made for one export. */
export interface ExportOptions {
  /** burn the hand-made subtitles in (extract-list exports only; the whole-edit export always does) */
  subtitles?: boolean
  /** how many times louder the sound gets, 1–4 (1 = untouched) */
  volume?: number
}

export type SaveResult = { ok: true; name: string } | { ok: false; error: string }

/** Which work a backup holds: the edit (clips), or the extract list. */
export type BackupKind = 'timeline' | 'segments'

export interface BackupEntry {
  /** file name — pass it back to restore */
  name: string
  /** when it was made, for display */
  label: string
}

/** Progress of the running export, pushed while it works. */
export interface JobProgress {
  /** which file of the batch (0-based) and how many there are */
  index: number
  total: number
  title: string
  /** 0..1 of the current file */
  fraction: number
  elapsedMs: number
  /** estimated time left for the current file (0 = unknown) */
  etaMs: number
}

export interface JobFileResult {
  title: string
  ok: boolean
  /** why it failed (ok = false) */
  error?: string
}

/** How an export ended. `started: false` = it could not begin (nothing was written). */
export type JobResult =
  | { started: false; error: string }
  | {
      started: true
      cancelled: boolean
      files: JobFileResult[]
      /** extract-list entries that could not be exported, and why */
      skipped: { title: string; reason: string }[]
      outputDir: string
    }

/** Project edits answer with the new view (null = no project is open). */
type Edit = Promise<ProjectView | null>

export interface Api {
  getProject(): Edit
  /** Show the open-file dialog, then load the chosen video. null = cancelled. */
  openVideoDialog(): Promise<OpenResult | null>
  /**
   * Pick the old (Python) program's folder and copy its work history and
   * settings into this version. Only while no video is open. null = cancelled.
   */
  importOldData(): Promise<OldDataResult | null>
  openVideo(path: string): Promise<OpenResult>
  /** Save and close the open video. */
  closeVideo(): Promise<void>
  /** How to preview this source: a URL the <video> element can play (converted copy if needed), or mpv. */
  mediaUrl(sourceId: string, forceConvert?: boolean): Promise<MediaUrlResult>

  split(timelineMs: number): Edit
  deleteClip(clipId: string): Edit
  moveClip(clipId: string, newIndex: number): Edit
  /** Back to the whole video as one clip. What was there is backed up first. */
  resetTimeline(): Edit
  /** Empty the extract list. What was there is backed up first. */
  resetSegments(): Edit
  listBackups(kind: BackupKind): Promise<BackupEntry[]>
  /** Replace the edit / extract list with a backup (the current one is backed up first). */
  restoreBackup(kind: BackupKind, name: string): Promise<OpenResult>
  undo(): Edit
  redo(): Edit

  /** Extract list. Times are source ms of the primary video. */
  addSegment(startMs: number, endMs: number): Edit
  removeSegment(segmentId: string): Edit
  removeSegments(segmentIds: string[]): Edit
  renameSegment(segmentId: string, title: string): Edit
  setSegmentTimes(segmentId: string, startMs: number, endMs: number): Edit

  /** Subtitles. A new cue starts at the given timeline position. */
  addCue(timelineMs: number): Edit
  /** Delete a cue, or (given a source range) only the part of it inside that range. */
  removeCue(cueId: string, srcStart?: number, srcEnd?: number): Edit
  setCueText(cueId: string, text: string, spans: TextSpan[] | null): Edit
  retimeCue(cueId: string, change: CueRetime): Edit
  /** Centre of the text, as fractions of the picture. */
  setCuePosition(cueId: string, x: number, y: number): Edit
  setCueStyle(cueId: string, change: Partial<SubtitleStyle>): Edit
  /** This cue's base style becomes the style of every cue. */
  applyCueStyleToAll(cueId: string): Edit
  listFonts(): Promise<FontEntry[]>
  /** The font file, for fonts Windows doesn't know (FontEntry.installed = false). */
  fontData(family: string, bold: boolean): Promise<Uint8Array | null>
  /** Write the subtitles (as they play in the edit) to "<video name>.ass" in the output folder. */
  saveSubtitleFile(): Promise<SaveResult>

  /** Pick a subtitle file (.srt .smi .ass) and replace the file subtitles with it (turning them on). null = cancelled. */
  importSubtitleFile(): Promise<ImportResult | null>
  /** The look of every file subtitle. */
  setFileStyle(change: Partial<SubtitleStyle>): Edit
  /** Show / hide the file subtitles, in the preview and in exports alike. */
  setFileSubtitlesOn(on: boolean): Edit

  /** Write each listed extract-list entry to its own file. File subtitles that are on are always burned in. */
  exportSegments(segmentIds: string[], options?: ExportOptions): Promise<JobResult>
  /** Write the whole edited timeline to one file, with every subtitle that shows in the preview. */
  exportTimeline(options?: ExportOptions): Promise<JobResult>
  cancelExport(): Promise<void>

  driveStatus(): Promise<DriveStatus>
  /** Open the browser to sign in to Google; resolves when that is over (either way). */
  driveLogin(): Promise<DriveStatus>
  driveCancelLogin(): Promise<void>
  driveLogout(): Promise<DriveStatus>
  /** The backup history, newest first. */
  driveVersions(): Promise<DriveVersion[]>
  /** 'unchanged' = nothing new since the last backup. */
  driveBackupNow(): Promise<'done' | 'unchanged' | 'failed'>
  /** Replace the work history with a version (what is here is kept as a version first). */
  driveRestore(name: string): Promise<boolean>
  /** Make a version what every PC follows. */
  driveMakeCurrent(name: string): Promise<boolean>

  appVersion(): Promise<string>
  /** Look for a newer version now. One found = an `update` event, and null here; else what to tell the user. */
  checkForUpdate(): Promise<string | null>
  /** The newer version found so far, if any (looked for once, right after the app starts). */
  updateOffer(): Promise<UpdateOffer | null>
  /**
   * Download the offered version (progress comes as `updateProgress`), then close and
   * install it. Returns only if that failed, with what to tell the user.
   */
  startUpdate(): Promise<string | null>

  getSettings(): Promise<Settings>
  updateSettings(change: Partial<Settings>): Promise<Settings>
  /** Folder picker for `outputDir`. Returns the (possibly unchanged) settings. */
  chooseOutputDir(): Promise<Settings>
  /** Open the folder exports currently go to in Explorer. */
  /** null = opened; else why not */
  openOutputDir(): Promise<string | null>
  /** Open the folder where the user can put font files of their own. */
  openFontsDir(): Promise<void>
}

/** Where the Google Drive backup stands. */
export interface DriveStatus {
  /** false = this copy of the app has no Google sign-in set up, so the feature is unavailable */
  configured: boolean
  /** signed in */
  linked: boolean
  /** what is running now ('sync' = taking newer work from Drive) */
  busy: 'login' | 'backup' | 'restore' | 'sync' | null
  /** when the work here last matched the copy on Drive (ISO); null = never / signed out */
  lastBackupAt: string | null
  /** why the last operation failed (cleared when the next one starts) */
  problem: string | null
}

/** One entry of the backup history on Drive. */
export interface DriveVersion {
  name: string
  /** when it was made (ISO) */
  time: string
}

/** A newer version, and what its release says changed (plain text, may be empty). */
export interface UpdateOffer {
  version: string
  notes: string
}

/** Messages pushed from the main process to the window. */
export interface AppEvents {
  /** One-line progress text for the status bar ('' clears it). */
  status: string
  /** Export progress; null when no export is running. */
  progress: JobProgress | null
  /** The project changed outside a direct call (e.g. an export recorded a cut). */
  project: ProjectView | null
  /** The Google Drive backup's state changed. */
  drive: DriveStatus
  /** A newer version is out. */
  update: UpdateOffer
  /** How much of the update is downloaded, 0–100. */
  updateProgress: number
}

/** What the preload script puts on `window.bridge`. */
export interface Bridge {
  invoke(method: string, args: unknown[]): Promise<unknown>
  on(listener: (event: string, payload: unknown) => void): () => void
  /** Real path of a file dropped onto the window. */
  pathForFile(file: File): string
}

export const IPC_CALL = 'api:call'
export const IPC_EVENT = 'api:event'
