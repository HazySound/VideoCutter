/**
 * Reading and writing a project: data/<video id>/info.json.
 *
 * The file format is the one the Python version wrote, unchanged. Fields this
 * version doesn't manage yet (subtitles, …) are carried through untouched, so
 * saving never loses data written by another version.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type ProjectFile = Record<string, unknown>

export const projectDir = (dataDir: string, videoId: string): string =>
  join(dataDir, videoId.replace(/:/g, '_'))

export const projectPath = (dataDir: string, videoId: string): string =>
  join(projectDir(dataDir, videoId), 'info.json')

/** The saved project, or {} if there is none (or it is unreadable). */
export function loadProjectFile(dataDir: string, videoId: string): ProjectFile {
  const path = projectPath(dataDir, videoId)
  if (!existsSync(path)) return {}
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf-8'))
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as ProjectFile) : {}
  } catch {
    return {}
  }
}

/** Atomic write: a crash mid-save can never leave a half-written project. */
export function saveProjectFile(dataDir: string, videoId: string, data: ProjectFile): void {
  const path = projectPath(dataDir, videoId)
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
  renameSync(tmp, path)
}
