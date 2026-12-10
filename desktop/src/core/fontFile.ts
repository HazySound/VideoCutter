/**
 * Just enough of the TrueType / OpenType file format to list fonts for
 * subtitles: the family name (Korean name preferred), whether the file is a
 * bold face, and whether it can draw Korean at all.
 *
 * Reads through a callback so only the few tables needed are loaded (font
 * collections run to tens of megabytes). A .ttc collection is read as its
 * first font.
 */

/** Read `length` bytes at `offset` (fewer if the file ends). */
export type ReadAt = (offset: number, length: number) => Uint8Array

export interface FontInfo {
  family: string
  /** the name libass finds this file by (name 1; it doesn't look at name 16, which `family` prefers) */
  assFamily: string
  bold: boolean
  /** has a glyph for a Korean syllable */
  korean: boolean
}

const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength)
const tag = (b: Uint8Array, at: number): string => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])

const LANG_KO = 0x0412
const LANG_EN = 0x0409
const HAN = 0xd55c // '한'

interface NameRecord { platform: number; lang: number; id: number; text: string }

function readNames(table: Uint8Array): NameRecord[] {
  const v = view(table)
  if (table.length < 6) return []
  const count = v.getUint16(2)
  const strings = v.getUint16(4)
  const out: NameRecord[] = []
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 12
    if (at + 12 > table.length) break
    const platform = v.getUint16(at)
    const id = v.getUint16(at + 6)
    const start = strings + v.getUint16(at + 10)
    const bytes = table.subarray(start, start + v.getUint16(at + 8))
    // Windows and Unicode platforms store UTF-16BE; old Mac records are single-byte
    const text = platform === 1
      ? String.fromCharCode(...bytes)
      : new TextDecoder('utf-16be').decode(bytes)
    out.push({ platform, lang: v.getUint16(at + 4), id, text: text.replace(/\0/g, '').trim() })
  }
  return out
}

/** The name with this id: Korean first, then English, then whatever there is. */
function pickName(names: NameRecord[], ids: number[], preferKorean: boolean): string {
  const rank = (n: NameRecord): number => {
    const windows = n.platform === 3
    const language = windows && n.lang === LANG_KO && preferKorean ? 0
      : (windows && n.lang === LANG_EN) || (n.platform === 1 && n.lang === 0) ? 1 : 2
    return language * 10 + ids.indexOf(n.id)
  }
  const found = names.filter((n) => ids.includes(n.id) && n.text).sort((a, b) => rank(a) - rank(b))
  return found[0]?.text ?? ''
}

function hasGlyph(cmap: Uint8Array, code: number): boolean {
  const v = view(cmap)
  if (cmap.length < 4) return false
  const count = v.getUint16(2)
  for (let i = 0; i < count; i++) {
    const rec = 4 + i * 8
    if (rec + 8 > cmap.length) break
    const sub = v.getUint32(rec + 4)
    if (sub + 16 > cmap.length) continue
    const format = v.getUint16(sub)
    if (format === 4) {
      const segs = v.getUint16(sub + 6) / 2
      const ends = sub + 14
      const starts = ends + segs * 2 + 2
      const deltas = starts + segs * 2
      const offsets = deltas + segs * 2
      if (offsets + segs * 2 > cmap.length) continue
      for (let s = 0; s < segs; s++) {
        if (code > v.getUint16(ends + s * 2)) continue
        if (code < v.getUint16(starts + s * 2)) break
        const rangeOffset = v.getUint16(offsets + s * 2)
        if (rangeOffset === 0) {
          if (((code + v.getUint16(deltas + s * 2)) & 0xffff) !== 0) return true
        } else {
          const at = offsets + s * 2 + rangeOffset + (code - v.getUint16(starts + s * 2)) * 2
          if (at + 2 <= cmap.length && v.getUint16(at) !== 0) return true
        }
        break
      }
    } else if (format === 12) {
      const groups = v.getUint32(sub + 12)
      for (let g = 0; g < groups; g++) {
        const at = sub + 16 + g * 12
        if (at + 12 > cmap.length) break
        if (code >= v.getUint32(at) && code <= v.getUint32(at + 4)) return true
      }
    }
  }
  return false
}

/** null = not a font file we can read. */
export function readFontInfo(read: ReadAt): FontInfo | null {
  let base = 0
  let head = read(0, 16)
  if (head.length < 12) return null
  if (tag(head, 0) === 'ttcf') {
    base = view(head).getUint32(12)
    head = read(base, 12)
    if (head.length < 12) return null
  }
  const numTables = view(head).getUint16(4)
  const dir = read(base + 12, numTables * 16)
  const tables = new Map<string, { offset: number; length: number }>()
  for (let i = 0; i + 16 <= dir.length; i += 16) {
    tables.set(tag(dir, i), { offset: view(dir).getUint32(i + 8), length: view(dir).getUint32(i + 12) })
  }
  const name = tables.get('name')
  const cmap = tables.get('cmap')
  if (!name || !cmap || name.length > 4_000_000 || cmap.length > 8_000_000) return null
  const names = readNames(read(name.offset, name.length))
  // 16/17 = the family / style as shown in font menus; 1/2 = the older four-style grouping
  const family = pickName(names, [16, 1], true)
  if (!family) return null
  const style = pickName(names, [17, 2], false)
  return { family, assFamily: pickName(names, [1], false) || family, bold: /bold/i.test(style), korean: hasGlyph(read(cmap.offset, cmap.length), HAN) }
}
