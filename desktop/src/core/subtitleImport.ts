/**
 * Reading subtitle files made elsewhere (SRT / SMI / ASS) as plain cues.
 *
 * Only the text, its line breaks and its timing are taken; the file's own
 * colours, fonts and positions are ignored — the look is chosen afterwards in
 * the app. Korean subtitle files are often CP949 rather than UTF-8, so decoding
 * tries both.
 */

export interface ImportedCue {
  start_ms: number
  end_ms: number
  /** may contain "\n" */
  text: string
}

export const UNKNOWN_FORMAT = '지원하지 않는 자막 형식입니다.'

/** The file's text: UTF-8 (with or without BOM), else Korean CP949, else UTF-16, else Latin-1. */
export function decodeSubtitleBytes(bytes: Uint8Array): string {
  const bom = bytes.length >= 2 ? (bytes[0] << 8) | bytes[1] : 0
  const order = bom === 0xfffe ? ['utf-16le'] : bom === 0xfeff ? ['utf-16be'] : ['utf-8', 'euc-kr', 'utf-16le']
  for (const encoding of order) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes)
    } catch { /* try the next one */ }
  }
  return new TextDecoder('latin1').decode(bytes)
}

/**
 * The cues of a subtitle file, sorted by start. The format comes from the
 * extension (".srt", ".smi", …); an unknown extension is judged by the content.
 * Throws if it is none of the three.
 */
export function parseSubtitleText(ext: string, text: string): ImportedCue[] {
  const kind = ext.toLowerCase()
  let cues: ImportedCue[]
  if (kind === '.srt') cues = parseSrt(text)
  else if (kind === '.smi' || kind === '.sami') cues = parseSmi(text)
  else if (kind === '.ass' || kind === '.ssa') cues = parseAss(text)
  else {
    const low = text.toLowerCase()
    if (low.includes('<sync') || low.includes('<sami')) cues = parseSmi(text)
    else if (low.includes('[events]') || low.includes('dialogue:')) cues = parseAss(text)
    else if (text.includes('-->')) cues = parseSrt(text)
    else throw new Error(UNKNOWN_FORMAT)
  }
  return cues
    .filter((c) => c.text.trim() !== '' && c.end_ms > c.start_ms)
    .sort((a, b) => a.start_ms - b.start_ms)
}

const lines = (s: string): string[] => s.split(/\r\n|\r|\n/)

// --- SRT -----------------------------------------------------------------------

const SRT_TIME = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/

/** "1:02:03" + a 1–3 digit fraction ("5" = 500ms) */
const hmsToMs = (h: string, m: string, s: string, fraction: string): number =>
  ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number((fraction + '00').slice(0, 3))

function parseSrt(text: string): ImportedCue[] {
  const cues: ImportedCue[] = []
  // blocks are separated by blank lines; the counter line above the times is ignored
  for (const block of text.trim().split(/\r?\n\r?\n+/)) {
    const rows = lines(block)
    const at = rows.findIndex((row) => SRT_TIME.test(row))
    if (at < 0) continue
    const m = SRT_TIME.exec(rows[at])!
    // (position tags like {\an8} are not text)
    const body = rows.slice(at + 1).join('\n').replace(/\{\\[^}]*\}/g, '')
    cues.push({ start_ms: hmsToMs(m[1], m[2], m[3], m[4]), end_ms: hmsToMs(m[5], m[6], m[7], m[8]), text: stripHtml(body) })
  }
  return cues
}

// --- SMI / SAMI ------------------------------------------------------------------

const SYNC = /<sync\s+start\s*=\s*(\d+)[^>]*>(.*?)(?=<sync\b|<\/body>|$)/gis

/** SMI only marks where a line starts: it ends where the next begins. An empty (&nbsp;) line just ends the one before. */
function parseSmi(text: string): ImportedCue[] {
  const raw = [...text.matchAll(SYNC)].map((m) => ({ start: Number(m[1]), body: stripHtml(m[2]) }))
  const cues: ImportedCue[] = []
  raw.forEach(({ start, body }, i) => {
    if (body.trim()) cues.push({ start_ms: start, end_ms: i + 1 < raw.length ? raw[i + 1].start : start + 3000, text: body })
  })
  return cues
}

// --- ASS / SSA -------------------------------------------------------------------

/** "0:01:02.34" — hundredths of a second */
function assTimeToMs(ts: string): number {
  const m = /^(\d+):(\d{2}):(\d{2})[.,](\d{1,2})/.exec(ts.trim())
  if (!m) return 0
  return ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number((m[4] + '00').slice(0, 2)) * 10
}

function parseAss(text: string): ImportedCue[] {
  const cues: ImportedCue[] = []
  let format = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text']
  let inEvents = false
  for (const line of lines(text)) {
    const s = line.trim()
    const low = s.toLowerCase()
    if (low.startsWith('[') && low.endsWith(']')) {
      inEvents = low === '[events]'
      continue
    }
    if (!inEvents) continue
    if (low.startsWith('format:')) {
      format = s.slice(s.indexOf(':') + 1).split(',').map((c) => c.trim())
      continue
    }
    if (!low.startsWith('dialogue:')) continue
    // exactly format.length fields: the last one (Text) keeps its commas
    const all = s.slice(s.indexOf(':') + 1).split(',')
    if (all.length < format.length) continue
    const parts = [...all.slice(0, format.length - 1), all.slice(format.length - 1).join(',')]
    const row = Object.fromEntries(format.map((name, i) => [name, parts[i]]))
    const body = (row.Text ?? '')
      .replace(/\{[^}]*\}/g, '') // {\override} tags
      .replace(/\\N/g, '\n').replace(/\\n/g, '\n').replace(/\\h/g, ' ')
    cues.push({ start_ms: assTimeToMs(row.Start ?? '0'), end_ms: assTimeToMs(row.End ?? '0'), text: body.trim() })
  }
  return cues
}

// --- shared ------------------------------------------------------------------------

const ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  hellip: '…', middot: '·', bull: '•', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  laquo: '«', raquo: '»', times: '×', deg: '°', hearts: '♥', copy: '©', reg: '®', trade: '™',
}

/** <br> becomes a line break, other tags go, &nbsp; and friends become characters, each line is trimmed. */
function stripHtml(s: string): string {
  const plain = s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (whole, name: string) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    })
    .replace(/\u00a0/g, ' ')
  return lines(plain).map((row) => row.trim()).join('\n').trim()
}
