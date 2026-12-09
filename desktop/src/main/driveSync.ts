/**
 * Backing up the work history as one zip bundle, the way the Python version
 * does (bundles are interchangeable between the two).
 *
 * A bundle = every work-history .json under the data folder. All small, so the
 * whole thing is sent at once. The remote folder holds:
 *   current.zip             the latest state — what other PCs follow
 *   backup_<utc stamp>.zip  the history, for going back by hand (30 kept)
 *
 * Safety: before local data is replaced, what was there is uploaded as a
 * version of its own, so syncing can never lose work.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import type { RemoteFolder } from './googleDrive'

const CURRENT = 'current.zip'
const VERSION = /^backup_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.zip$/
const META = 'gsync_meta.json'
/** top-level files that belong to this PC only */
const LOCAL_ONLY = new Set(['google_token.json', 'window_state.json', META, 'settings.json'])
/** top-level folders that are caches of this PC */
const SKIP_DIRS = new Set(['vendor', 'extract_cache', 'proxy'])
/** left behind when an import replaced newer-looking work (see oldData.ts): not work history */
const SKIP_NAMES = new Set(['info.before-import.json'])
export const KEEP_VERSIONS = 30

/** Is this data-folder-relative path ("a/b.json") a work-history file that is synced? */
export function isBundleMember(rel: string): boolean {
  const parts = rel.split('/')
  if (!rel.endsWith('.json') || parts.some((p) => p === '' || p === '.' || p === '..')) return false
  if (parts.length === 1 && LOCAL_ONLY.has(parts[0])) return false
  return !SKIP_DIRS.has(parts[0]) && !SKIP_NAMES.has(parts[parts.length - 1])
}

interface Meta {
  /** hash of the local bundle when it last matched the remote one */
  synced_hash?: string
  /** current.zip's stamp at that moment */
  synced_modtime?: string
  /** when that was (ISO) */
  synced_at?: string
}

export interface BackupVersion {
  name: string
  /** when it was made (ISO), from its name */
  time: string
}

export class DriveSync {
  constructor(private readonly dataDir: string, private readonly remote: RemoteFolder) {}

  // --- the local bundle ---

  private members(dir = ''): string[] {
    const here = join(this.dataDir, dir)
    if (!existsSync(here)) return []
    const out: string[] = []
    for (const e of readdirSync(here, { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (dir || !SKIP_DIRS.has(e.name)) out.push(...this.members(rel))
      } else if (isBundleMember(rel)) out.push(rel)
    }
    return out.sort()
  }

  private bundle(): Uint8Array {
    return zipSync(Object.fromEntries(this.members().map((rel) => [rel, new Uint8Array(readFileSync(join(this.dataDir, rel)))])))
  }

  private hash(): string {
    const h = createHash('sha256')
    for (const rel of this.members()) h.update(rel, 'utf-8').update(readFileSync(join(this.dataDir, rel)))
    return h.digest('hex')
  }

  /** Unpack a bundle over the data folder: work-history files only, each written whole or not at all. */
  private apply(data: Uint8Array): void {
    for (const [name, bytes] of Object.entries(unzipSync(data))) {
      const rel = name.replace(/\\/g, '/')
      if (isAbsolute(rel) || !isBundleMember(rel)) continue
      const dst = join(this.dataDir, ...rel.split('/'))
      mkdirSync(dirname(dst), { recursive: true })
      writeFileSync(`${dst}.tmp`, bytes)
      renameSync(`${dst}.tmp`, dst)
    }
  }

  // --- what this PC last synced ---

  private meta(): Meta {
    try {
      return JSON.parse(readFileSync(join(this.dataDir, META), 'utf-8')) as Meta
    } catch {
      return {}
    }
  }

  private setMeta(change: Meta): void {
    mkdirSync(this.dataDir, { recursive: true })
    writeFileSync(join(this.dataDir, META), JSON.stringify({ ...this.meta(), ...change, synced_at: new Date().toISOString() }), 'utf-8')
  }

  /** When the local work last matched the remote copy (ISO); null = never. */
  get lastSyncedAt(): string | null {
    return this.meta().synced_at ?? null
  }

  localChanged(): boolean {
    return this.hash() !== this.meta().synced_hash
  }

  // --- operations ---

  private versionName(): string {
    return `backup_${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.zip`
  }

  /** Keep what is on this PC as a version of its own, if it isn't on the remote already. */
  private async keepLocal(): Promise<void> {
    if (this.localChanged()) await this.remote.upload(this.versionName(), this.bundle())
  }

  /** The history, newest first. */
  async listVersions(): Promise<BackupVersion[]> {
    return [...(await this.remote.list()).keys()]
      .flatMap((name) => {
        const m = VERSION.exec(name)
        return m ? [{ name, time: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` }] : []
      })
      .sort((a, b) => b.name.localeCompare(a.name))
  }

  /** Send the work history (current.zip + a new version). 'unchanged' = nothing new since the last sync. */
  async backup(): Promise<'done' | 'unchanged'> {
    const hash = this.hash()
    if (hash === this.meta().synced_hash) return 'unchanged'
    const data = this.bundle()
    await this.remote.upload(CURRENT, data)
    // remembered right away: if the rest is cut short (quitting, the network), the next start
    // must not mistake this PC's own upload for another PC's newer work and pull it back
    this.setMeta({ synced_hash: hash, synced_modtime: (await this.remote.list()).get(CURRENT) })
    await this.remote.upload(this.versionName(), data)
    for (const old of (await this.listVersions()).slice(KEEP_VERSIONS)) await this.remote.delete(old.name).catch(() => {})
    return 'done'
  }

  /** Go back to a version (what is here now is kept as a version first). False = that version is gone. */
  async restore(name: string): Promise<boolean> {
    const data = await this.remote.download(name)
    if (!data) return false
    await this.keepLocal()
    this.apply(data)
    this.setMeta({ synced_hash: this.hash() })
    return true
  }

  /** Make a version the latest state, so other PCs pick it up. */
  async makeCurrent(name: string): Promise<boolean> {
    const data = await this.remote.download(name)
    if (!data) return false
    await this.remote.upload(CURRENT, data)
    this.setMeta({ synced_modtime: (await this.remote.list()).get(CURRENT) })
    return true
  }

  /**
   * If another PC sent newer work, take it (what is here is kept as a version
   * first). True = local data was replaced.
   */
  async pull(): Promise<boolean> {
    const stamp = (await this.remote.list()).get(CURRENT)
    if (stamp === undefined || stamp === this.meta().synced_modtime) return false
    await this.keepLocal()
    const data = await this.remote.download(CURRENT)
    if (!data) return false
    this.apply(data)
    this.setMeta({ synced_hash: this.hash(), synced_modtime: stamp })
    return true
  }
}
