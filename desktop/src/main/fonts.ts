/**
 * The fonts subtitles can use: Korean-capable fonts installed on this PC, the
 * ones dropped into the app's own fonts folder, and the bundled Pretendard
 * (always first, always there).
 *
 * Also prepares the folder libass reads fonts from when subtitles are burned in.
 */
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { basename, join } from 'node:path'
import { readFontInfo } from '../core/fontFile'
import { FONT_FAMILY } from '../core/subtitle'
import type { FontEntry } from '../shared/api'

interface FontFiles {
  regular?: string
  bold?: string
  /** Windows already knows this font, so the window can draw it by name */
  installed: boolean
}

export class FontLibrary {
  private families: Map<string, FontFiles> | null = null
  /** font file -> the name libass knows it by, when that isn't the family name */
  private assNames = new Map<string, string>()

  /**
   * @param bundledDir the app's own Pretendard files
   * @param userDir    fonts the user dropped in for this app only (created if missing)
   */
  constructor(private readonly bundledDir: string, private readonly userDir: string) {}

  private scan(): Map<string, FontFiles> {
    if (this.families) return this.families
    const families = new Map<string, FontFiles>()
    const add = (family: string, path: string, bold: boolean, installed: boolean): void => {
      const entry = families.get(family) ?? { installed }
      entry[bold ? 'bold' : 'regular'] ??= path
      families.set(family, entry)
    }
    add(FONT_FAMILY, join(this.bundledDir, 'Pretendard-Regular.ttf'), false, false)
    add(FONT_FAMILY, join(this.bundledDir, 'Pretendard-Bold.ttf'), true, false)

    try {
      mkdirSync(this.userDir, { recursive: true })
    } catch { /* read-only location: just no user fonts */ }
    const dirs: [string, boolean][] = [
      [join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts'), true],
      [join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Windows', 'Fonts'), true],
      [this.userDir, false],
    ]
    const seen = new Set<string>()
    for (const [dir, installed] of dirs) {
      let names: string[] = []
      try {
        names = readdirSync(dir)
      } catch { /* folder doesn't exist */ }
      for (const name of names) {
        if (!/\.(ttf|otf|ttc)$/i.test(name) || seen.has(name.toLowerCase())) continue
        seen.add(name.toLowerCase())
        const path = join(dir, name)
        const info = readInfo(path)
        // "@…" = the vertical-writing twin of a font
        if (!info || !info.korean || info.family.startsWith('@') || info.family === FONT_FAMILY) continue
        add(info.family, path, info.bold, installed)
        if (info.assFamily !== info.family) this.assNames.set(path, info.assFamily)
      }
    }
    this.families = families
    return families
  }

  /** Bring the font files of another folder (the old program's "fonts") into the user's font folder. */
  adopt(dir: string): void {
    let names: string[] = []
    try {
      names = readdirSync(dir).filter((n) => /\.(ttf|otf|ttc)$/i.test(n))
      mkdirSync(this.userDir, { recursive: true })
    } catch { /* no such folder: nothing to bring */ }
    for (const name of names) {
      try {
        if (!existsSync(join(this.userDir, name))) copyFileSync(join(dir, name), join(this.userDir, name))
      } catch { /* skip a file that can't be copied */ }
    }
    if (names.length > 0) this.families = null
  }

  /** Where the user can put font files of their own (read when the app starts). */
  get folder(): string {
    return this.userDir
  }

  /** Pretendard first, then by name. */
  list(): FontEntry[] {
    return [...this.scan().entries()]
      .sort(([a], [b]) => (a === FONT_FAMILY ? -1 : b === FONT_FAMILY ? 1 : a.localeCompare(b, 'ko', { sensitivity: 'base' })))
      .map(([family, f]) => ({ family, installed: f.installed, hasRegular: !!f.regular, hasBold: !!f.bold }))
  }

  /** The font file for a family (unknown family → Pretendard; no bold file → the regular one). */
  pathFor(family: string, bold: boolean): string {
    const map = this.scan()
    const f = map.get(family) ?? map.get(FONT_FAMILY)!
    return (bold ? f.bold ?? f.regular : f.regular ?? f.bold)!
  }

  /** How an .ass script should ask for this family, so libass picks its file (see FontLookup). */
  assFont(family: string, bold: boolean): { name: string; fakeBold: boolean } {
    const f = this.scan().get(family)
    if (!f) return { name: family, fakeBold: false }
    return { name: this.assNames.get(this.pathFor(family, bold)) ?? family, fakeBold: bold && !f.bold }
  }

  /** A font file's bytes, for the window to draw a font Windows doesn't know. */
  data(family: string, bold: boolean): Uint8Array | null {
    try {
      return readFileSync(this.pathFor(family, bold))
    } catch {
      return null
    }
  }

  /** Copy every font these families need (plus Pretendard as the fallback) into `dir` for libass. */
  collect(familyNames: Iterable<string>, dir: string): void {
    mkdirSync(dir, { recursive: true })
    const paths = new Set<string>()
    for (const family of [FONT_FAMILY, ...familyNames]) {
      paths.add(this.pathFor(family, false))
      paths.add(this.pathFor(family, true))
    }
    for (const path of paths) {
      try {
        if (existsSync(path)) copyFileSync(path, join(dir, basename(path)))
      } catch { /* a font that can't be copied just falls back to Pretendard */ }
    }
  }
}

function readInfo(path: string): ReturnType<typeof readFontInfo> {
  let fd: number | null = null
  try {
    fd = openSync(path, 'r')
    const file = fd
    return readFontInfo((offset, length) => {
      const buf = Buffer.alloc(length)
      return buf.subarray(0, readSync(file, buf, 0, length, offset))
    })
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}
