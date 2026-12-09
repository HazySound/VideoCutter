/**
 * Work-history backups, one folder per video: <data>/<video id>/backups/.
 *
 * Resetting (or restoring over) the edit or the extract list first writes what
 * was there to `<kind>_<YYYYMMDD_HHMMSS>.json` = { kind, created_at, data }, so
 * it can be brought back later. Same files as the Python app wrote.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { BackupEntry, BackupKind } from '../shared/api'

const pad = (n: number): string => String(n).padStart(2, '0')

/** Write a backup; returns its file name (null if it could not be written). */
export function createBackup(dir: string, kind: BackupKind, data: unknown, now = new Date()): string | null {
  const day = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const stamp = `${day}_${time}`
  let name = `${kind}_${stamp}.json`
  for (let n = 2; existsSync(join(dir, name)); n++) name = `${kind}_${stamp}_${n}.json` // same second
  const created_at = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, name), JSON.stringify({ kind, created_at, data }, null, 2), 'utf-8')
    return name
  } catch {
    return null
  }
}

/** Backups of one kind, newest first. */
export function listBackups(dir: string, kind: BackupKind): BackupEntry[] {
  if (!existsSync(dir)) return []
  const prefix = `${kind}_`
  return readdirSync(dir)
    .filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
    .sort()
    .reverse()
    .map((name) => {
      let label = name.slice(prefix.length, -5)
      try {
        const meta = JSON.parse(readFileSync(join(dir, name), 'utf-8')) as { created_at?: unknown }
        if (typeof meta.created_at === 'string') label = meta.created_at
      } catch { /* keep the name-derived label */ }
      return { name, label }
    })
}

/** The saved data of a backup, or null if it can't be read. */
export function loadBackup(dir: string, name: string): unknown {
  try {
    const meta = JSON.parse(readFileSync(join(dir, basename(name)), 'utf-8')) as { data?: unknown }
    return meta.data ?? null
  } catch {
    return null
  }
}
