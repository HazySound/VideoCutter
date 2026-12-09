/**
 * Bringing over the work of the old (Python) program.
 *
 * It kept everything in a "data" folder beside its exe: one folder per video
 * (info.json + thumbnails + backups) and window_state.json with its settings.
 * The per-video format is the one this version reads and writes, so importing
 * is a copy — nothing in the old folder is changed. Left behind on purpose:
 * the VLC download, caches and the exported-videos list.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Settings } from '../shared/api'

const INFO = 'info.json'
const OLD_SETTINGS = 'window_state.json'

const videoFolders = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, INFO)))
    .map((e) => e.name)

/** The old data folder, given it or the program folder that holds it. null = neither. */
export function findOldDataDir(picked: string): string | null {
  for (const dir of [picked, join(picked, 'data')]) {
    try {
      if (existsSync(join(dir, OLD_SETTINGS)) || videoFolders(dir).length > 0) return dir
    } catch { /* not a readable folder */ }
  }
  return null
}

/**
 * Copy each video's folder into `dataDir`. Where this version already has that
 * video, the more recently saved side wins; work that gets replaced is kept
 * beside it as "info.before-import.json". Importing twice changes nothing.
 */
export function importOldVideos(oldDataDir: string, dataDir: string): { imported: number; kept: number } {
  let imported = 0
  let kept = 0
  for (const name of videoFolders(oldDataDir)) {
    const from = join(oldDataDir, name)
    const to = join(dataDir, name)
    const mine = join(to, INFO)
    if (existsSync(mine)) {
      // (just opening a video here writes its file: that alone is not work worth keeping)
      if (holdsWork(mine) && statSync(mine).mtimeMs >= statSync(join(from, INFO)).mtimeMs) {
        kept++
        continue
      }
      copyFileSync(mine, join(to, 'info.before-import.json'))
    }
    copyFolder(from, to)
    repointThumbnails(to)
    imported++
  }
  return { imported, kept }
}

/** Has anything been done to this video (cut, extract list, subtitles, exports)? Unreadable counts as yes. */
function holdsWork(infoPath: string): boolean {
  try {
    const file = JSON.parse(readFileSync(infoPath, 'utf-8')) as Record<string, unknown>
    const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0)
    const clips = count((file.timeline as { clips?: unknown } | null)?.clips)
    const cues = count((file.subtitles as { cues?: unknown } | null)?.cues)
    return clips > 1 || cues > 0 || count(file.segments) > 0 || count(file.cut_history) > 0
  } catch {
    return true
  }
}

/** (fs.cpSync crashes the process on Korean paths in some Node versions, hence by hand.) */
function copyFolder(from: string, to: string): void {
  mkdirSync(to, { recursive: true })
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) copyFolder(join(from, e.name), join(to, e.name))
    else if (e.isFile()) copyFileSync(join(from, e.name), join(to, e.name))
  }
}

/** The extract list names its pictures by full path: make them the copied files. */
function repointThumbnails(videoDir: string): void {
  const path = join(videoDir, INFO)
  try {
    const file = JSON.parse(readFileSync(path, 'utf-8')) as { segments?: { thumbnail_path?: unknown }[] }
    for (const s of Array.isArray(file.segments) ? file.segments : []) {
      if (typeof s.thumbnail_path !== 'string' || !s.thumbnail_path) continue
      const copied = join(videoDir, 'thumbnails', basename(s.thumbnail_path.replace(/\\/g, '/')))
      if (existsSync(copied)) s.thumbnail_path = copied
    }
    writeFileSync(path, JSON.stringify(file, null, 2), 'utf-8')
  } catch { /* an unreadable project is copied as it is */ }
}

/** The old program's Google sign-in file, as it is (null = it never signed in). */
export function readOldGoogleToken(oldDataDir: string): { refresh_token?: unknown; client_id?: unknown } | null {
  try {
    return JSON.parse(readFileSync(join(oldDataDir, 'google_token.json'), 'utf-8')) as { refresh_token?: unknown; client_id?: unknown }
  } catch {
    return null
  }
}

/** The old program's preferences that this version has too. */
export function readOldSettings(oldDataDir: string): Partial<Settings> {
  const out: Partial<Settings> = {}
  try {
    const raw = JSON.parse(readFileSync(join(oldDataDir, OLD_SETTINGS), 'utf-8')) as Record<string, unknown>
    if (typeof raw.output_dir === 'string' && raw.output_dir.trim()) out.outputDir = raw.output_dir
    if (typeof raw.save_to_source === 'boolean') out.saveToSource = raw.save_to_source
    if (typeof raw.snap === 'boolean') out.snap = raw.snap
  } catch { /* no settings to bring */ }
  return out
}
