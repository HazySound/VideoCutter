/**
 * Google Drive backup as the app sees it: the sign-in state, one operation at a
 * time, and the automatic part —
 *   shortly after start   take newer work another PC sent
 *   every 10 minutes      back up if something changed
 *   on quit               one last backup
 * Every state change is reported through `hooks.changed`, so the window always
 * shows where things stand.
 */
import type { DriveStatus } from '../shared/api'
import type { BackupVersion, DriveSync } from './driveSync'
import { LOGIN_CANCELLED, type GoogleAuth } from './googleAuth'

const START_DELAY_MS = 3000
const AUTO_BACKUP_MS = 10 * 60_000
/** how long quitting waits for the last backup */
const QUIT_BACKUP_MS = 10_000

export interface DriveHooks {
  /** write pending edits to disk, so the bundle holds them */
  flush(): void
  /** local files were replaced: re-read the open project from disk */
  reload(): Promise<void>
  changed(status: DriveStatus): void
  /** another PC's newer work was taken (on its own, not because the user asked) */
  received(): void
}

/** (a failed `fetch` is a TypeError: the network, not Google, said no) */
const message = (e: unknown): string =>
  (e instanceof TypeError ? '인터넷에 연결할 수 없어 구글 드라이브에 닿지 못했습니다.' : e instanceof Error ? e.message : String(e))

export class DriveService {
  private busy: DriveStatus['busy'] = null
  private problem: string | null = null
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly auth: GoogleAuth, private readonly sync: DriveSync, private readonly hooks: DriveHooks) {}

  status(): DriveStatus {
    return {
      configured: this.auth.configured, linked: this.auth.linked, busy: this.busy,
      lastBackupAt: this.auth.linked ? this.sync.lastSyncedAt : null, problem: this.problem,
    }
  }

  /** Begin the automatic syncing (call once, when the app starts). */
  start(): void {
    setTimeout(() => void this.run('sync', () => this.receive()), START_DELAY_MS)
    this.timer = setInterval(() => void this.backupIfChanged(), AUTO_BACKUP_MS)
  }

  /**
   * Run one operation: refused while another runs or while signed out; its
   * failure becomes the status's `problem` (and the returned error).
   */
  private async run<T>(kind: NonNullable<DriveStatus['busy']>, work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    if (this.busy) return { ok: false, error: '다른 작업이 진행 중입니다. 잠시 뒤에 다시 해 주세요.' }
    if (kind !== 'login' && !this.auth.linked) return { ok: false, error: '구글 드라이브에 연결되어 있지 않습니다.' }
    this.busy = kind
    this.problem = null
    this.hooks.changed(this.status())
    try {
      return { ok: true, value: await work() }
    } catch (e) {
      if (message(e) !== LOGIN_CANCELLED) this.problem = message(e)
      return { ok: false, error: message(e) }
    } finally {
      this.busy = null
      this.hooks.changed(this.status())
    }
  }

  /** Take another PC's newer work, if there is any, and show it. */
  private async receive(): Promise<void> {
    this.hooks.flush()
    if (!(await this.sync.pull())) return
    await this.hooks.reload()
    this.hooks.received()
  }

  /** Just linked: first take what Drive already has, then send what is here. */
  private async firstSync(): Promise<void> {
    await this.run('sync', async () => {
      await this.receive()
      await this.sync.backup()
    })
  }

  private async backupIfChanged(): Promise<void> {
    if (!this.auth.linked || this.busy) return
    this.hooks.flush()
    await this.run('backup', () => this.sync.backup())
  }

  /**
   * Sign in. Then first take what Drive already has (so a newly set-up PC
   * receives the work instead of overwriting it with its empty state), then
   * send what is here.
   */
  async login(): Promise<DriveStatus> {
    const signedIn = await this.run('login', () => this.auth.login())
    if (signedIn.ok) await this.firstSync()
    return this.status()
  }

  cancelLogin(): void {
    this.auth.cancelLogin()
  }

  logout(): DriveStatus {
    this.auth.logout()
    this.problem = null
    this.hooks.changed(this.status())
    return this.status()
  }

  /** A sign-in was taken over from the old program: sync as after signing in. */
  async adopted(): Promise<void> {
    this.hooks.changed(this.status())
    await this.firstSync()
  }

  async versions(): Promise<BackupVersion[]> {
    try {
      return this.auth.linked ? await this.sync.listVersions() : []
    } catch (e) {
      this.problem = message(e)
      this.hooks.changed(this.status())
      return []
    }
  }

  async backupNow(): Promise<'done' | 'unchanged' | 'failed'> {
    this.hooks.flush()
    const result = await this.run('backup', () => this.sync.backup())
    return result.ok ? result.value : 'failed'
  }

  async restore(name: string): Promise<boolean> {
    this.hooks.flush()
    const result = await this.run('restore', async () => {
      const restored = await this.sync.restore(name)
      if (restored) await this.hooks.reload()
      return restored
    })
    return result.ok && result.value
  }

  async makeCurrent(name: string): Promise<boolean> {
    const result = await this.run('backup', () => this.sync.makeCurrent(name))
    return result.ok && result.value
  }

  /** The last backup before the app exits. Gives up after a few seconds: quitting must not hang. */
  async backupOnQuit(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    if (!this.auth.linked || this.busy) return
    this.hooks.flush()
    await Promise.race([
      this.sync.backup().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, QUIT_BACKUP_MS)),
    ])
  }
}
