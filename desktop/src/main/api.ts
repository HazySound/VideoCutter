/** The implementation of `Api` (src/shared/api.ts): what the window can ask the app to do. */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { dialog, shell, type BrowserWindow } from 'electron'
import { buildThumbnailArgs } from '../core/exportFilter'
import { findSource } from '../core/timeline'
import type { Api, OpenResult, ProjectView, UpdateOffer } from '../shared/api'
import type { ExportService } from './exportService'
import type { FontLibrary } from './fonts'
import { runFfmpeg } from './ffmpeg'
import type { MediaLibrary } from './media'
import type { MpvPreview } from './mpvPreview'
import type { DriveService } from './driveService'
import type { GoogleAuth } from './googleAuth'
import { findOldDataDir, importOldVideos, readOldGoogleToken, readOldSettings } from './oldData'
import { projectDir } from './projectFile'
import type { ProjectSession } from './session'
import type { SettingsStore } from './settings'

const VIDEO_EXTENSIONS = ['mp4', 'mkv', 'mov', 'avi', 'flv', 'webm', 'wmv', 'm4v', 'ts', 'mpg', 'mpeg']

export interface ApiDeps {
  dataDir: string
  session: ProjectSession
  media: MediaLibrary
  mpv: MpvPreview
  settings: SettingsStore
  applyUiScale: (scale: number) => void
  exporter: ExportService
  fonts: FontLibrary
  auth: GoogleAuth
  drive: DriveService
  getWindow: () => BrowserWindow | null
  version: string
  checkForUpdate: () => Promise<string | null>
  updateOffer: () => UpdateOffer | null
  startUpdate: () => Promise<string | null>
}

/** The session's view plus what only this layer knows: URLs for the thumbnail files. */
export function presentProject(session: ProjectSession, media: MediaLibrary): ProjectView | null {
  const view = session.view()
  if (!view) return null
  const thumbnails: Record<string, string> = {}
  for (const s of view.segments) {
    if (!s.thumbnail_path || !existsSync(s.thumbnail_path)) continue
    // ?v= changes when the picture is regenerated, so the window doesn't show a cached one
    thumbnails[s.id] = `${media.urlFor(s.thumbnail_path)}?v=${Math.trunc(statSync(s.thumbnail_path).mtimeMs)}`
  }
  return { ...view, thumbnails }
}

export function createApi({ dataDir, session, media, mpv, settings, exporter, fonts, auth, drive, getWindow, applyUiScale, version, checkForUpdate, updateOffer, startUpdate }: ApiDeps): Api {
  const present = (): ProjectView | null => presentProject(session, media)
  /** Run an edit, then answer with the fresh project. */
  const edit = async (change: () => unknown): Promise<ProjectView | null> => {
    await change()
    return present()
  }

  const openVideo = async (path: string): Promise<OpenResult> => {
    try {
      await session.open(path)
      return { ok: true, project: present()! }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  /** Grab the segment's first frame for its list row. Failing just leaves it without a picture. */
  const makeThumbnail = async (segmentId: string, startMs: number): Promise<void> => {
    const p = session.current
    if (!p) return
    const dir = join(projectDir(dataDir, p.videoId), 'thumbnails')
    mkdirSync(dir, { recursive: true })
    const out = join(dir, `${segmentId}.jpg`)
    let done = await runFfmpeg(buildThumbnailArgs(p.videoPath, startMs, out))
    // some files can't jump straight to the time: read up to it instead (slower)
    if (done.code !== 0 || !existsSync(out)) done = await runFfmpeg(buildThumbnailArgs(p.videoPath, startMs, out, true))
    if (done.code === 0 && existsSync(out)) session.setSegmentThumbnail(segmentId, out)
  }

  return {
    getProject: async () => present(),

    openVideoDialog: async () => {
      const win = getWindow()
      if (!win) return null
      const picked = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: '영상 파일', extensions: VIDEO_EXTENSIONS }, { name: '모든 파일', extensions: ['*'] }],
      })
      return picked.canceled || !picked.filePaths[0] ? null : openVideo(picked.filePaths[0])
    },
    openVideo,
    closeVideo: async () => session.close(),
    importOldData: async () => {
      const win = getWindow()
      if (!win) return null
      // an open project would write its own state back over what was just copied
      if (session.current) return { ok: false, error: '열어 둔 영상을 닫은 뒤에 가져올 수 있습니다.' }
      const picked = await dialog.showOpenDialog(win, {
        title: '기존 VideoCutter 프로그램이 있는 폴더 선택',
        properties: ['openDirectory'],
      })
      if (picked.canceled || !picked.filePaths[0]) return null
      const oldDataDir = findOldDataDir(picked.filePaths[0])
      if (!oldDataDir) return { ok: false, error: '이 폴더에서 기존 프로그램의 작업 기록(data 폴더)을 찾지 못했습니다.' }
      try {
        const counts = importOldVideos(oldDataDir, dataDir)
        fonts.adopt(join(dirname(oldDataDir), 'fonts'))
        const token = readOldGoogleToken(oldDataDir)
        const driveLinked = !!token && auth.adopt(token)
        if (driveLinked) void drive.adopted()
        return { ok: true, ...counts, settings: settings.update(readOldSettings(oldDataDir)), driveLinked }
      } catch (e) {
        return { ok: false, error: `가져오지 못했습니다: ${e instanceof Error ? e.message : e}` }
      }
    },

    mediaUrl: async (sourceId, forceConvert = false) => {
      const source = session.current && findSource(session.current.timeline, sourceId)
      if (!source) return { ok: false, error: '영상을 찾을 수 없습니다.' }
      // what Chromium cannot play, mpv plays as it is: nothing to convert, nothing to wait for
      if (mpv.available && (forceConvert || await media.needsConverting(source.path))) return { ok: true, mpv: true }
      const url = await media.playableUrl(source.path, source.video_id || source.id, forceConvert)
      return url ? { ok: true, url } : { ok: false, error: '이 영상은 미리보기용으로 변환할 수 없습니다.' }
    },

    split: (ms) => edit(() => session.split(ms)),
    deleteClip: (id) => edit(() => session.deleteClip(id)),
    moveClip: (id, index) => edit(() => session.moveClip(id, index)),
    resetTimeline: () => edit(() => session.resetTimeline()),
    resetSegments: () => edit(() => session.resetSegments()),
    listBackups: async (kind) => session.listBackups(kind),
    restoreBackup: async (kind, name) => (session.restoreBackup(kind, name)
      ? { ok: true, project: present()! }
      : { ok: false, error: '백업 파일을 읽을 수 없습니다.' }),
    undo: () => edit(() => session.undo()),
    redo: () => edit(() => session.redo()),

    addSegment: (startMs, endMs) => edit(async () => {
      const added = session.addSegment(startMs, endMs)
      if (added) await makeThumbnail(added.id, added.start_ms)
    }),
    removeSegment: (id) => edit(() => session.removeSegment(id)),
    removeSegments: (ids) => edit(() => session.removeSegments(ids)),
    renameSegment: (id, title) => edit(() => session.renameSegment(id, title)),
    setSegmentTimes: (id, startMs, endMs) => edit(async () => {
      if (session.setSegmentTimes(id, startMs, endMs)) await makeThumbnail(id, Math.min(startMs, endMs))
    }),

    addCue: (timelineMs) => edit(() => session.addCue(timelineMs)),
    removeCue: (id, srcStart, srcEnd) => edit(() => session.removeCue(id, srcStart, srcEnd)),
    setCueText: (id, text, spans) => edit(() => session.setCueText(id, text, spans)),
    retimeCue: (id, change) => edit(() => session.retimeCue(id, change)),
    setCuePosition: (id, x, y) => edit(() => session.setCuePosition(id, x, y)),
    setCueStyle: (id, change) => edit(() => session.setCueStyle(id, change)),
    applyCueStyleToAll: (id) => edit(() => session.applyCueStyleToAll(id)),
    listFonts: async () => fonts.list(),
    fontData: async (family, bold) => fonts.data(family, bold),
    saveSubtitleFile: async () => exporter.saveSubtitleFile(),

    importSubtitleFile: async () => {
      const win = getWindow()
      if (!win) return null
      if (!session.current) return { ok: false, error: '영상을 먼저 불러오세요.' }
      const picked = await dialog.showOpenDialog(win, {
        title: '자막 파일 선택',
        properties: ['openFile'],
        filters: [{ name: '자막 파일', extensions: ['srt', 'smi', 'sami', 'ass', 'ssa'] }, { name: '모든 파일', extensions: ['*'] }],
      })
      const path = picked.filePaths[0]
      if (picked.canceled || !path) return null
      try {
        const count = session.importSubtitleFile(path)
        if (count === 0) return { ok: false, error: '자막을 찾지 못했습니다.' }
        return { ok: true, project: present()!, name: basename(path), count }
      } catch (e) {
        return { ok: false, error: `자막을 불러올 수 없습니다: ${e instanceof Error ? e.message : e}` }
      }
    },
    setFileStyle: (change) => edit(() => session.setFileStyle(change)),
    setFileSubtitlesOn: (on) => edit(() => session.setFileSubtitlesOn(on)),

    exportSegments: (ids, options) => exporter.exportSegments(ids, options),
    exportTimeline: (options) => exporter.exportTimeline(options),
    cancelExport: async () => exporter.cancel(),

    driveStatus: async () => drive.status(),
    driveLogin: () => drive.login(),
    driveCancelLogin: async () => drive.cancelLogin(),
    driveLogout: async () => drive.logout(),
    driveVersions: () => drive.versions(),
    driveBackupNow: () => drive.backupNow(),
    driveRestore: (name) => drive.restore(name),
    driveMakeCurrent: (name) => drive.makeCurrent(name),

    appVersion: async () => version,
    checkForUpdate,
    updateOffer: async () => updateOffer(),
    startUpdate,

    getSettings: async () => settings.get(),
    updateSettings: async (change) => {
      const next = settings.update(change)
      if (change.uiScale !== undefined) applyUiScale(next.uiScale)
      return next
    },
    chooseOutputDir: async () => {
      const win = getWindow()
      if (!win) return settings.get()
      const picked = await dialog.showOpenDialog(win, {
        title: '내보낸 영상을 저장할 폴더 선택',
        defaultPath: settings.get().outputDir,
        properties: ['openDirectory', 'createDirectory'],
      })
      return picked.canceled || !picked.filePaths[0] ? settings.get() : settings.update({ outputDir: picked.filePaths[0] })
    },
    openFontsDir: async () => void (await shell.openPath(fonts.folder)),
    openOutputDir: async () => {
      const dir = session.current ? settings.outputDirFor(session.current.videoPath) : settings.get().outputDir
      try {
        mkdirSync(dir, { recursive: true })
      } catch { /* openPath reports it */ }
      // '' = opened
      return (await shell.openPath(dir)) === '' ? null : `폴더를 열 수 없습니다: ${dir}`
    },
  }
}
