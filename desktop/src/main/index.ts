/** App entry point: one window, the project session behind it, and the IPC that joins them. */
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron'
import { IPC_CALL, IPC_EVENT, PANEL_WIDTH, type AppEvents, type UpdateOffer } from '../shared/api'
import { findSource } from '../core/timeline'
import { createApi, presentProject } from './api'
import { DriveService } from './driveService'
import { DriveSync } from './driveSync'
import { ExportService } from './exportService'
import { probe } from './ffmpeg'
import { FontLibrary } from './fonts'
import { GoogleAuth, readOAuthClient, type TokenStore } from './googleAuth'
import { AppDataFolder } from './googleDrive'
import { JobRunner, type CpuQuestion } from './jobs'
import { MediaLibrary, registerMediaScheme } from './media'
import { MpvPreview } from './mpvPreview'
import { ProjectSession } from './session'
import { SettingsStore } from './settings'
import { downloadUpdate, findUpdate, installUpdateNow } from './updater'
import { computeVideoId } from './videoId'
import { loadWindowState, rememberWindowState } from './windowState'

// Window chrome colours (match --color-bg / --color-ink in the renderer's theme).
const CHROME_BG = '#f6f1e7'
const CHROME_INK = '#3d362d'
const TITLEBAR_HEIGHT = 41 // = the h-11 header in TitleBar.tsx (2.75rem of 15px)

let mainWindow: BrowserWindow | null = null

function emit<E extends keyof AppEvents>(event: E, payload: AppEvents[E]): void {
  mainWindow?.webContents.send(IPC_EVENT, event, payload)
}

/** The whole window larger or smaller; the OS window buttons follow the title bar's height. */
function applyUiScale(scale: number): void {
  mainWindow?.webContents.setZoomFactor(scale)
  mainWindow?.setTitleBarOverlay({ height: Math.round(TITLEBAR_HEIGHT * scale) })
}

/** "약 3분" — a rough time for a question, never exact */
function roughTime(ms: number | null): string {
  if (ms === null) return '알 수 없음'
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return '1분 이내'
  return minutes < 60 ? `약 ${minutes}분` : `약 ${Math.floor(minutes / 60)}시간 ${minutes % 60}분`
}

/** Encoding on the CPU is slow: never start it without asking. */
async function confirmCpu(q: CpuQuestion): Promise<boolean> {
  if (!mainWindow) return false
  const picked = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: 'CPU로 인코딩',
    message: q.reason === 'failed'
      ? '지금 그래픽카드로는 이 영상을 정상적으로 인코딩해 내보낼 수 없습니다.'
      : '이 PC에서 쓸 수 있는 그래픽카드 인코더를 찾지 못했습니다.',
    detail: [
      '대신 CPU로 인코딩할 수 있습니다. 결과물은 같지만 시간이 더 걸립니다.',
      '',
      `대상: ${q.title}${q.count > 1 ? ` 외 ${q.count - 1}개` : ''}`,
      `예상 시간: ${roughTime(q.etaMs)}`,
      '',
      'CPU로 진행할까요?',
    ].join('\n'),
    buttons: ['예, CPU로 진행', '아니요'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  return picked.response === 0
}

const MIN_SIZE = { width: 1080, height: 680 }

function createWindow(uiScale: () => number): void {
  const statePath = join(app.getPath('userData'), 'window.json')
  const saved = loadWindowState(statePath, MIN_SIZE)
  const win = new BrowserWindow({
    width: 1480, height: 920, ...saved?.bounds, minWidth: MIN_SIZE.width, minHeight: MIN_SIZE.height,
    show: false,
    backgroundColor: CHROME_BG,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: CHROME_BG, symbolColor: CHROME_INK, height: TITLEBAR_HEIGHT },
    webPreferences: { preload: join(__dirname, '../preload/index.js') },
  })
  mainWindow = win
  if (saved?.maximized) win.maximize()
  rememberWindowState(win, statePath)
  win.once('ready-to-show', () => win.show())
  win.webContents.on('did-finish-load', () => applyUiScale(uiScale()))
  win.on('closed', () => (mainWindow = null))
  // Links open in the real browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

registerMediaScheme()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })

  void app.whenReady().then(() => {
    // VC_DATA_DIR lets development point at an existing data folder.
    const dataDir = process.env.VC_DATA_DIR || join(app.getPath('userData'), 'data')
    const session = new ProjectSession({ dataDir, probe, videoId: computeVideoId })
    const media = new MediaLibrary(join(dataDir, 'proxy'), (text) => emit('status', text))
    media.serve()
    // installed: real files beside the app (libass reads the fonts from disk, not from inside the archive)
    const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
    const mpv = new MpvPreview(
      app.isPackaged ? join(resources, 'mpv', 'mpv_addon.node') : join(app.getAppPath(), 'native/mpv-addon/build/Release/mpv_addon.node'),
      (sourceId) => (session.current ? findSource(session.current.timeline, sourceId)?.path : undefined))

    const settings = new SettingsStore(join(dataDir, 'settings.json'), {
      outputDir: join(app.getPath('videos'), 'VideoCutter'), saveToSource: false, preciseCut: true, snap: true, uiScale: 1, panelWidth: PANEL_WIDTH,
    })
    const fonts = new FontLibrary(join(resources, 'fonts'), join(app.getPath('userData'), 'fonts'))
    const exporter = new ExportService(session, settings, new JobRunner(), fonts,
      (progress) => emit('progress', progress),
      () => emit('project', presentProject(session, media)), confirmCpu)

    // Google Drive backup. The sign-in is kept encrypted for this Windows user, outside the synced data.
    const tokenPath = join(app.getPath('userData'), 'google_token.bin')
    const tokenStore: TokenStore = {
      load: () => {
        try {
          return safeStorage.decryptString(readFileSync(tokenPath)) || null
        } catch {
          return null
        }
      },
      save: (token) => (token ? writeFileSync(tokenPath, safeStorage.encryptString(token)) : rmSync(tokenPath, { force: true })),
    }
    const auth = new GoogleAuth(readOAuthClient(join(resources, 'google_oauth.json')), tokenStore,
      (url) => void shell.openExternal(url))
    const drive = new DriveService(auth, new DriveSync(dataDir, new AppDataFolder(() => auth.accessToken())), {
      flush: () => session.flush(),
      reload: async () => {
        // (the video may be unreadable right now, e.g. on an unplugged drive: then nothing is open)
        await session.reload().catch(() => {})
        emit('project', presentProject(session, media))
      },
      received: () => emit('status', '다른 PC에서 한 작업을 구글 드라이브에서 받아왔습니다. (받기 전 상태는 백업 내역에 남아 있습니다)'),
      changed: (status) => emit('drive', status),
    })
    drive.start()

    let backedUp = false
    // Updates (installed copies only): looked for once, right after starting, and when the version label is clicked.
    // Nothing is downloaded until the user says so.
    let offer: UpdateOffer | null = null
    const lookForUpdate = async (): Promise<UpdateOffer | null | 'failed'> => {
      const found = await findUpdate()
      if (found && found !== 'failed') {
        offer = found
        emit('update', found)
      }
      return found
    }
    if (app.isPackaged) void lookForUpdate()
    const checkForUpdate = async (): Promise<string | null> => {
      if (!app.isPackaged) return '설치한 프로그램에서만 새 버전을 확인합니다.'
      const found = await lookForUpdate()
      if (found === 'failed') return '새 버전을 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.'
      return found ? null : `지금 버전(${app.getVersion()})이 최신입니다.`
    }
    const startUpdate = async (): Promise<string | null> => {
      if (!offer) return '받을 새 버전이 없습니다.'
      // The window is locked from here on, so the last backup to Drive can run while the
      // download does — closing then doesn't have to wait for it.
      exporter.cancel()
      session.flush()
      const backup = drive.backupOnQuit()
      if (!(await downloadUpdate((percent) => emit('updateProgress', percent)))) {
        return '새 버전을 내려받지 못했습니다. 인터넷 연결을 확인한 뒤 다시 해 주세요.'
      }
      emit('updateProgress', 100)
      await backup
      backedUp = true
      installUpdateNow()
      return null
    }

    const api = createApi({
      dataDir, session, media, mpv, settings, exporter, fonts, auth, drive, getWindow: () => mainWindow, applyUiScale,
      version: app.getVersion(), checkForUpdate, updateOffer: () => offer, startUpdate,
    }) as unknown as
      Record<string, (...args: unknown[]) => unknown>
    ipcMain.handle(IPC_CALL, (_event, method: string, args: unknown[]) => {
      if (!Object.hasOwn(api, method)) throw new Error(`unknown api method: ${method}`)
      return api[method](...args)
    })

    app.on('before-quit', (event) => {
      mpv.close() // or its sound would play on
      exporter.cancel()
      session.flush()
      if (backedUp) return
      // one last backup to Drive, then really quit
      event.preventDefault()
      backedUp = true
      void drive.backupOnQuit().finally(() => app.quit())
    })
    createWindow(() => settings.get().uiScale)
    const win = mainWindow!
    win.webContents.on('did-finish-load', () => mpv.connect(win.webContents))
    win.on('closed', () => mpv.close())
  })

  app.on('window-all-closed', () => app.quit())
}
