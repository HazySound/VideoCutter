/** Remembering where the window was: its size, position and whether it was maximised. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { screen, type BrowserWindow, type Rectangle } from 'electron'

interface WindowState {
  bounds: Rectangle
  maximized: boolean
}

/**
 * The saved place, pulled back onto a screen that is connected now (a monitor
 * may have been unplugged since). null = nothing saved: use the default.
 */
export function loadWindowState(path: string, min: { width: number; height: number }): WindowState | null {
  if (!existsSync(path)) return null
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as Partial<WindowState>
    const b = raw.bounds
    if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null
    const area = screen.getDisplayMatching(b).workArea
    const width = Math.min(Math.max(b.width, min.width), area.width)
    const height = Math.min(Math.max(b.height, min.height), area.height)
    return {
      bounds: {
        width, height,
        x: Math.min(Math.max(b.x, area.x), area.x + area.width - width),
        y: Math.min(Math.max(b.y, area.y), area.y + area.height - height),
      },
      maximized: raw.maximized === true,
    }
  } catch {
    return null
  }
}

/** Write the window's place when it closes (the un-maximised size, so restoring down still works next time). */
export function rememberWindowState(win: BrowserWindow, path: string): void {
  win.on('close', () => {
    try {
      mkdirSync(dirname(path), { recursive: true })
      const state: WindowState = { bounds: win.getNormalBounds(), maximized: win.isMaximized() }
      writeFileSync(path, JSON.stringify(state, null, 2), 'utf-8')
    } catch { /* not worth interrupting the exit for */ }
  })
}
