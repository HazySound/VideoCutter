/** App-wide preferences, kept in <data>/settings.json. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { PANEL_WIDTH_MAX, PANEL_WIDTH_MIN, UI_SCALE_MAX, UI_SCALE_MIN, type Settings } from '../shared/api'

export class SettingsStore {
  private current: Settings

  constructor(private readonly path: string, defaults: Settings) {
    this.current = { ...defaults, ...this.read() }
  }

  private read(): Partial<Settings> {
    if (!existsSync(this.path)) return {}
    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf-8')) as Partial<Settings>
      const out: Partial<Settings> = {}
      if (typeof raw.outputDir === 'string' && raw.outputDir.trim()) out.outputDir = raw.outputDir
      if (typeof raw.saveToSource === 'boolean') out.saveToSource = raw.saveToSource
      if (typeof raw.preciseCut === 'boolean') out.preciseCut = raw.preciseCut
      if (typeof raw.snap === 'boolean') out.snap = raw.snap
      if (typeof raw.uiScale === 'number' && raw.uiScale >= UI_SCALE_MIN && raw.uiScale <= UI_SCALE_MAX) out.uiScale = raw.uiScale
      if (typeof raw.panelWidth === 'number' && raw.panelWidth >= PANEL_WIDTH_MIN && raw.panelWidth <= PANEL_WIDTH_MAX) out.panelWidth = raw.panelWidth
      return out
    } catch {
      return {}
    }
  }

  get(): Settings {
    return { ...this.current }
  }

  update(change: Partial<Settings>): Settings {
    this.current = { ...this.current, ...change }
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileSync(this.path, JSON.stringify(this.current, null, 2), 'utf-8')
    return this.get()
  }

  /** Where exports of `videoPath` are written. */
  outputDirFor(videoPath: string): string {
    return this.current.saveToSource ? dirname(videoPath) : this.current.outputDir
  }
}
