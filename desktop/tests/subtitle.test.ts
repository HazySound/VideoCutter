/** Subtitles: model, per-character styling, .ass text, timeline placement, font files. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { readFontInfo } from '../src/core/fontFile'
import {
  baseFor, charStyles, clearRange, DEFAULT_STYLE, emptyTrack, fontsUsed, retext, runsOf, styleRange, toAss,
  trackFromSaved, type Cue, type SubtitleStyle, type SubtitleTrack,
} from '../src/core/subtitle'
import {
  cueDisplayRange, cueRows, deleteCueSpan, endAt, migrateToSourceAxis, newCueAt, startAt, trackPieces,
  trackToTimeline, withTimes,
} from '../src/core/subtitleAxis'
import { deleteClip, moveClip, splitAt, wholeTimeline, type Timeline } from '../src/core/timeline'

const cue = (start: number, end: number, text: string, more: Partial<Cue> = {}): Cue => ({
  id: `c${start}`, start_ms: start, end_ms: end, text, x: null, y: null, spans: null, box_style: null, source_id: null, ...more,
})
const track = (...cues: Cue[]): SubtitleTrack => ({ ...emptyTrack(), cues })

/** Source 3s split into 3 clips, middle deleted → the timeline is 2s. */
function edited(): Timeline {
  let tl = wholeTimeline(3000, 30)
  tl = splitAt(tl, 1000)!
  tl = splitAt(tl, 2000)!
  return deleteClip(tl, tl.clips[1].id)!
}

/** Source 3s as clips 1000-2000, 2000-3000, 0-1000. */
function reordered(): Timeline {
  let tl = wholeTimeline(3000, 30)
  tl = splitAt(tl, 1000)!
  tl = splitAt(tl, 2000)!
  return moveClip(tl, tl.clips[0].id, 2)!
}

test('saved tracks load the way the old app wrote them, and style layers resolve in order', () => {
  const saved = {
    style: { font_size: 40, bogus: 1 },
    cues: [{
      id: 'a', start_ms: 1000, end_ms: 2000, text: '안녕', x: null, y: null,
      spans: [{ text: '안', style: { color: '#FF0000' } }, { text: '녕', style: null }],
      box_style: { font_size: 20 }, source_id: '',
    }, { text: 'no times' }],
  }
  const t = trackFromSaved(saved)
  expect(t.style).toEqual({ ...DEFAULT_STYLE, font_size: 40 })
  expect(t.cues).toHaveLength(1)
  expect(baseFor(t, t.cues[0]).font_size).toBe(20)
  expect(baseFor(t, t.cues[0]).font_family).toBe('Pretendard')
  expect(runsOf(t.cues[0])).toEqual([{ text: '안', style: { color: '#FF0000' } }, { text: '녕', style: null }])
  expect(t.cues[0].source_id).toBeNull()
  expect(trackFromSaved(null)).toEqual(emptyTrack())
  expect(trackFromSaved(JSON.parse(JSON.stringify(t)))).toEqual(t)
  expect(fontsUsed(track(cue(0, 1, 'a', { spans: [{ text: 'a', style: { font_family: 'Batang' } }] }))))
    .toEqual(new Set(['Pretendard', 'Batang']))
})

test('.ass: positions, styles and times match what the old app burned', () => {
  const t: SubtitleTrack = {
    style: { ...DEFAULT_STYLE, font_size: 36, box: true, box_opacity: 50 },
    cues: [
      cue(61_500, 62_000, '둘째\n줄'),
      cue(1000, 2000, '첫', { x: 0.5, y: 0.9, box_style: { ...DEFAULT_STYLE, font_size: 18, font_family: 'Batang', outline_width: 2 } }),
    ],
  }
  const ass = toAss(t, 1920, 1080)
  expect(ass).toContain('PlayResX: 1920\nPlayResY: 1080')
  expect(ass).toContain('Style: Default,Pretendard,48,&H00FFFFFF,&H00FFFFFF,&H80000000,&HFF000000,-1,0,0,0,100,100,0,0,3,6,0,2,20,20,28,1')
  expect(ass).toContain('Style: Cue0,Batang,24,')
  expect(ass).toContain(',1,2,0,2,20,20,28,1')
  const lines = ass.split('\n').filter((l) => l.startsWith('Dialogue:'))
  expect(lines[0]).toBe('Dialogue: 0,0:00:01.00,0:00:02.00,Cue0,,0,0,0,,{\\an5\\pos(960,972)}{\\fnBatang\\fs24\\c&H00FFFFFF\\b1\\i0}첫')
  expect(lines[1]).toBe('Dialogue: 0,0:01:01.50,0:01:02.00,Default,,0,0,0,,{\\fnPretendard\\fs48\\c&H00FFFFFF\\b1\\i0}둘째\\N줄')
})

test('.ass: what the user typed is never read as a tag, and runs carry their own styling', () => {
  const t = track(cue(0, 1000, '{a}\\N', {
    spans: [{ text: '{a}', style: { color: '#ff0000', bold: false, font_size: 72 } }, { text: '\\N', style: null }],
  }))
  const line = toAss(t, 100, 100).split('\n').find((l) => l.startsWith('Dialogue:'))!
  expect(line).toContain('{\\fnPretendard\\fs96\\c&H000000FF\\b0\\i0}\\{a\\}')
  expect(line.endsWith('＼N')).toBe(true)
})

test('per-character styling follows the characters through edits', () => {
  const c = { text: '가나다라', spans: null }
  const red = styleRange(c, 1, 3, { color: '#FF0000' })!
  expect(red).toEqual([{ text: '가', style: null }, { text: '나다', style: { color: '#FF0000' } }, { text: '라', style: null }])
  const styled = { text: c.text, spans: red }
  // a second property on part of the run splits it
  expect(styleRange(styled, 2, 4, { bold: false })!.map((s) => [s.text, s.style])).toEqual([
    ['가', null], ['나', { color: '#FF0000' }], ['다', { color: '#FF0000', bold: false }], ['라', { bold: false }],
  ])
  // typing inside the styled run takes its style; typing at its edge does not
  expect(retext(styled, '가나X다라')).toEqual([{ text: '가', style: null }, { text: '나X다', style: { color: '#FF0000' } }, { text: '라', style: null }])
  expect(retext(styled, '가X나다라')![0]).toEqual({ text: '가X', style: null })
  // deleting characters keeps the rest styled; deleting all the styled ones leaves plain text
  expect(retext(styled, '가다라')).toEqual([{ text: '가', style: null }, { text: '다', style: { color: '#FF0000' } }, { text: '라', style: null }])
  expect(retext(styled, '가라')).toBeNull()
  expect(clearRange(styled, 0, 4)).toBeNull()
  expect(clearRange(styled, 0, 2)!.map((s) => s.text)).toEqual(['가나', '다', '라'])
  expect(charStyles(styled)).toHaveLength(4)
  expect(retext({ text: 'abc', spans: null }, 'abcd')).toBeNull()
})

test('cues stay with their footage: cut away, trimmed, scattered', () => {
  const tl = edited()
  const a = cue(500, 2500, 'hi')
  const gone = cue(1200, 1800, 'gone')
  expect(cueDisplayRange(tl, a)).toEqual({ start: 500, end: 1500 })
  expect(cueDisplayRange(tl, gone)).toBeNull()
  expect(trackPieces(track(a, gone), tl).map((p) => [p.cue.id, p.tlStart, p.tlEnd])).toEqual([['c500', 500, 1500]])
  expect(trackToTimeline(track(a, gone), tl).cues.map((c) => [c.start_ms, c.end_ms])).toEqual([[500, 1500]])

  const scattered = cue(500, 1500, 's')
  const rows = cueRows(track(scattered, cue(2100, 2200, 'later')), reordered())
  expect(rows.map((r) => [r.cue.text, r.piece!.tlStart, r.piece!.srcStart, `${r.piece!.part + 1}/${r.piece!.parts}`])).toEqual([
    ['s', 0, 1000, '1/2'], ['later', 1100, 2100, '1/1'], ['s', 2500, 500, '2/2'],
  ])
  const withGone = cueRows(track(gone, a), tl)
  expect(withGone.map((r) => r.key)).toEqual(['c500#0', 'c1200#x'])
  expect(withGone[1].piece).toBeNull()
})

test('times typed on the timeline become moments of the video; an end on a cut stays with its clip', () => {
  const tl = reordered() // 1000-2000 | 2000-3000 | 0-1000
  expect(startAt(tl, 2000)).toEqual({ sourceId: '', ms: 0 })
  expect(endAt(tl, 2000)).toEqual({ sourceId: '', ms: 3000 }) // not 0, the start of the next clip
  expect(endAt(edited(), 1500)!.ms).toBe(2500)
  const made = newCueAt(wholeTimeline(3000, 30), 2500, '자막')!
  expect([made.start_ms, made.end_ms, made.source_id]).toEqual([2500, 4500, null])

  const c = cue(1000, 2000, 't')
  expect(withTimes(c, null, 900)).toMatchObject({ start_ms: 1000, end_ms: 1100 }) // end gives way
  expect(withTimes(c, 2500, null)).toMatchObject({ start_ms: 1900, end_ms: 2000 }) // start gives way
  expect(withTimes(c, -5, 3000)).toMatchObject({ start_ms: 0, end_ms: 3000 })

  const legacy = migrateToSourceAxis(track(cue(1200, 1400, 'tl-time')), edited())
  expect([legacy.cues[0].start_ms, legacy.cues[0].end_ms]).toEqual([2200, 2400])
})

test('deleting one row of a scattered cue removes only that part', () => {
  const c = cue(1000, 2000, 't', { x: 0.3, y: 0.4, box_style: { ...DEFAULT_STYLE, font_size: 20 }, source_id: 'other' })
  const t = track(c)
  expect(deleteCueSpan(t, 'nope')).toBeNull()
  expect(deleteCueSpan(t, c.id, 3000, 4000)).toBeNull()
  expect(deleteCueSpan(t, c.id, 1000, 1200)!.cues[0]).toMatchObject({ start_ms: 1200, end_ms: 2000 })
  expect(deleteCueSpan(t, c.id, 1900, 2000)!.cues[0]).toMatchObject({ start_ms: 1000, end_ms: 1900 })
  const [left, right] = deleteCueSpan(t, c.id, 1400, 1500)!.cues
  expect([left.start_ms, left.end_ms, right.start_ms, right.end_ms]).toEqual([1000, 1400, 1500, 2000])
  expect(right).toMatchObject({ x: 0.3, y: 0.4, source_id: 'other', box_style: { font_size: 20 } })
  expect(right.id).not.toBe(left.id)
  expect(right.box_style).not.toBe(left.box_style)
  expect(deleteCueSpan(t, c.id)!.cues).toEqual([])
  expect(deleteCueSpan(t, c.id, 0, 99999)!.cues).toEqual([])
})

test('the .ass names each font the way the renderer knows its file', () => {
  const t = track(cue(0, 1000, '가', { box_style: { ...DEFAULT_STYLE, font_family: 'Galmuri9', bold: false } }))
  const ass = toAss(t, 100, 100, (family) => ({ name: family === 'Galmuri9' ? 'Galmuri9 Regular' : family, fakeBold: false }))
  expect(ass).toContain('Style: Default,Pretendard,')
  expect(ass).toContain('Style: Cue0,Galmuri9 Regular,')
  expect(ass).toContain('{\\fnGalmuri9 Regular\\fs')
})

test('.ass: a bold with no bold file is thickened by a border in the text colour, over any outline or box', () => {
  const noBoldFile = (name: string, bold: boolean) => ({ name, fakeBold: bold })
  const lines = (style: Partial<SubtitleStyle>): string[] =>
    toAss(track(cue(0, 1000, '가', { box_style: { ...DEFAULT_STYLE, font_size: 90, color: '#ff0000', ...style } })), 100, 100, noBoldFile)
      .split('\n').filter((l) => /^(Dialogue|Style: Cue)/.test(l))

  // 90pt = 120px, em 102px -> 1/32 em of extra stroke, half of it on each side
  const [, plain, ...rest] = lines({ bold: true })
  expect(rest).toEqual([])
  expect(plain).toContain('\\b0\\i0\\bord1.59\\3c&H000000FF}가')

  expect(lines({ bold: false })[1]).toContain('\\b0\\i0}가')

  const [, under, over] = lines({ bold: true, outline_width: 3 })
  expect(under.startsWith('Dialogue: 0,')).toBe(true)
  expect(under.endsWith('\\b0\\i0\\bord4.59}가')).toBe(true)
  expect(over.startsWith('Dialogue: 1,')).toBe(true)
  expect(over.endsWith('\\bord1.59\\3c&H000000FF}가')).toBe(true)

  const boxed = lines({ bold: true, box: true })
  expect(boxed.filter((l) => l.startsWith('Style:')).map((l) => l.split(',')[0])).toEqual(['Style: Cue0', 'Style: Cue0Text'])
  expect(boxed[2]).toContain(',Cue0,,')
  expect(boxed[2].endsWith('\\b0\\i0}가')).toBe(true)
  expect(boxed[3]).toContain(',Cue0Text,,')
  expect(boxed[3].endsWith('\\bord1.59\\3c&H000000FF}가')).toBe(true)
})

const fromFile = (path: string) => {
  const bytes = readFileSync(path)
  return readFontInfo((offset, length) => bytes.subarray(offset, offset + length))
}

test('font files: family name (Korean preferred), bold face, Korean support', () => {
  const fonts = join(__dirname, '..', 'resources', 'fonts')
  expect(fromFile(join(fonts, 'Pretendard-Regular.ttf'))).toEqual({ family: 'Pretendard', assFamily: 'Pretendard', bold: false, korean: true })
  expect(fromFile(join(fonts, 'Pretendard-Bold.ttf'))).toEqual({ family: 'Pretendard', assFamily: 'Pretendard', bold: true, korean: true })
  expect(readFontInfo(() => new Uint8Array(4))).toBeNull()

  const win = join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts')
  if (existsSync(join(win, 'malgun.ttf'))) {
    expect(fromFile(join(win, 'malgun.ttf'))).toEqual({ family: '맑은 고딕', assFamily: 'Malgun Gothic', bold: false, korean: true })
    expect(fromFile(join(win, 'malgunbd.ttf'))).toEqual({ family: '맑은 고딕', assFamily: 'Malgun Gothic', bold: true, korean: true })
  }
  if (existsSync(join(win, 'arial.ttf'))) expect(fromFile(join(win, 'arial.ttf'))!.korean).toBe(false)
})
