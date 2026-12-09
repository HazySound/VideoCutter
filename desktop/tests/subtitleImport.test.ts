/** Reading SRT / SMI / ASS files (the cases of the Python tests, plus each format's rules). */
import { expect, test } from 'vitest'
import { decodeSubtitleBytes, parseSubtitleText, UNKNOWN_FORMAT } from '../src/core/subtitleImport'

const SRT = `1
00:00:01,000 --> 00:00:02,500
첫 줄
둘째 줄

2
00:00:00,200 --> 00:00:00,900
<i>앞</i>

3
00:00:05,000 --> 00:00:04,000
거꾸로(버려짐)
`
/** the same text as a Korean Windows program would save it (CP949) */
const SRT_CP949 = Uint8Array.from(Buffer.from('310a30303a30303a30312c303030202d2d3e2030303a30303a30322c3530300ac3b920c1d90ab5d1c2b020c1d90a0a320a30303a30303a30302c323030202d2d3e2030303a30303a30302c3930300a3c693ebed53c2f693e0a0a330a30303a30303a30352c303030202d2d3e2030303a30303a30342c3030300ab0c5b2d9b7ce28b9f6b7c1c1fc290a', 'hex'))

test('srt: a CP949 file is read, tags go, backwards cues are dropped, the rest is sorted', () => {
  expect(decodeSubtitleBytes(SRT_CP949)).toBe(SRT)
  expect(parseSubtitleText('.SRT', SRT)).toEqual([
    { start_ms: 200, end_ms: 900, text: '앞' },
    { start_ms: 1000, end_ms: 2500, text: '첫 줄\n둘째 줄' },
  ])
})

test('text encodings: UTF-8 with a BOM, UTF-16 either way round', () => {
  const text = '가나다 abc'
  expect(decodeSubtitleBytes(Uint8Array.from([0xef, 0xbb, 0xbf, ...Buffer.from(text, 'utf-8')]))).toBe(text)
  const le = Buffer.from(text, 'utf16le')
  expect(decodeSubtitleBytes(Uint8Array.from([0xff, 0xfe, ...le]))).toBe(text)
  expect(decodeSubtitleBytes(Uint8Array.from([0xfe, 0xff, ...Buffer.from(le).swap16()]))).toBe(text)
})

test('srt: short fractions, dots, CRLF, and position tags are not text', () => {
  const cues = parseSubtitleText('.srt', '7\r\n0:00:01.5 --> 0:00:02.25\r\n{\\an8}위쪽 &amp; 아래\r\n\r\n')
  expect(cues).toEqual([{ start_ms: 1500, end_ms: 2250, text: '위쪽 & 아래' }])
})

test('an unknown extension is judged by its content; nonsense is refused', () => {
  expect(parseSubtitleText('.txt', SRT)).toHaveLength(2)
  expect(parseSubtitleText('', '<SAMI><BODY><SYNC Start=0><P>가</BODY></SAMI>')).toHaveLength(1)
  expect(parseSubtitleText('.txt', '[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,가')).toHaveLength(1)
  expect(() => parseSubtitleText('.txt', '그냥 글')).toThrow(UNKNOWN_FORMAT)
})

test('smi: a line lasts until the next one, an empty one only ends it, the last gets 3 seconds', () => {
  const smi = `<SAMI><BODY>
<SYNC Start=1000><P Class=KRCC>첫째<br>둘째
<SYNC Start=2500><P Class=KRCC>&nbsp;
<SYNC Start=4000><P Class=KRCC><font color="red">셋째</font>
</BODY></SAMI>`
  expect(parseSubtitleText('.smi', smi)).toEqual([
    { start_ms: 1000, end_ms: 2500, text: '첫째\n둘째' },
    { start_ms: 4000, end_ms: 7000, text: '셋째' },
  ])
})

test('ass: only Dialogue lines of [Events], in the Format order, tags removed, commas in the text kept', () => {
  const ass = `[Script Info]
Title: x
[V4+ Styles]
Format: Name, Fontname
Style: Default,Arial
[Events]
Format: Layer, Start, End, Style, Text
Comment: 0,0:00:00.00,0:00:01.00,Default,무시
Dialogue: 0,0:00:01.50,0:00:03.00,Default,{\\pos(1,2)}안녕, 세상\\N둘째\\h줄
[Fonts]
Dialogue: 0,0:00:09.00,0:00:10.00,Default,여기는 아님`
  expect(parseSubtitleText('.ass', ass)).toEqual([{ start_ms: 1500, end_ms: 3000, text: '안녕, 세상\n둘째 줄' }])
})
