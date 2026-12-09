/** Importing the old program's data folder. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { findOldDataDir, importOldVideos, readOldSettings } from '../src/main/oldData'

let dir: string
let old: string
let mine: string
const read = (path: string): any => JSON.parse(readFileSync(path, 'utf-8'))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vc-old-'))
  old = join(dir, '예전 프로그램', 'data')
  mine = join(dir, 'new', 'data')
  mkdirSync(join(old, 'sha1p_aaa', 'thumbnails'), { recursive: true })
  mkdirSync(join(old, 'sha1p_aaa', 'backups'))
  mkdirSync(join(old, 'vendor', 'vlc'), { recursive: true })
  writeFileSync(join(old, 'sha1p_aaa', 'thumbnails', 's1.jpg'), 'jpg')
  writeFileSync(join(old, 'sha1p_aaa', 'backups', 'timeline_1.json'), '{}')
  writeFileSync(join(old, 'sha1p_aaa', 'info.json'), JSON.stringify({
    video_id: 'sha1p:aaa',
    segments: [{ id: 's1', title: '장면', thumbnail_path: 'D:\\예전 프로그램\\data\\sha1p_aaa\\thumbnails\\s1.jpg' }, { id: 's2', thumbnail_path: '' }],
    subtitles: { cues: [{ text: '자막' }] },
  }))
  writeFileSync(join(old, 'google_token.json'), 'secret')
  writeFileSync(join(old, 'window_state.json'), JSON.stringify({ output_dir: 'C:\\내보내기', save_to_source: true, snap: false, geometry: '1x1+0+0', view: 'edit' }))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('the old data folder is found from itself or from the program folder', () => {
  expect(findOldDataDir(old)).toBe(old)
  expect(findOldDataDir(join(dir, '예전 프로그램'))).toBe(old)
  expect(findOldDataDir(dir)).toBeNull()
  expect(findOldDataDir(join(dir, '없는 폴더'))).toBeNull()
})

test('each video folder is copied whole; thumbnails point at the copies; nothing else comes along', () => {
  expect(importOldVideos(old, mine)).toEqual({ imported: 1, kept: 0 })
  const info = read(join(mine, 'sha1p_aaa', 'info.json'))
  expect(info.subtitles.cues[0].text).toBe('자막')
  expect(info.segments.map((s: any) => s.thumbnail_path)).toEqual([join(mine, 'sha1p_aaa', 'thumbnails', 's1.jpg'), ''])
  expect(existsSync(join(mine, 'sha1p_aaa', 'backups', 'timeline_1.json'))).toBe(true)
  expect(existsSync(join(mine, 'vendor'))).toBe(false)
  expect(existsSync(join(mine, 'google_token.json'))).toBe(false)
  // the old folder is untouched
  expect(read(join(old, 'sha1p_aaa', 'info.json')).segments[0].thumbnail_path).toContain('예전 프로그램')
  // a second import finds this version's copy newer and leaves it
  expect(importOldVideos(old, mine)).toEqual({ imported: 0, kept: 1 })
})

test('where both versions have the video, the later save wins and the replaced work is kept', () => {
  mkdirSync(join(mine, 'sha1p_aaa'), { recursive: true })
  writeFileSync(join(mine, 'sha1p_aaa', 'info.json'), JSON.stringify({ video_id: 'sha1p:aaa', note: '새 버전에서 한 작업', segments: [{ id: 'n1' }] }))
  const past = new Date(Date.now() - 60_000)
  utimesSync(join(old, 'sha1p_aaa', 'info.json'), past, past)
  expect(importOldVideos(old, mine)).toEqual({ imported: 0, kept: 1 })
  expect(read(join(mine, 'sha1p_aaa', 'info.json')).note).toBe('새 버전에서 한 작업')

  utimesSync(join(mine, 'sha1p_aaa', 'info.json'), new Date(Date.now() - 120_000), new Date(Date.now() - 120_000))
  expect(importOldVideos(old, mine)).toEqual({ imported: 1, kept: 0 })
  expect(read(join(mine, 'sha1p_aaa', 'info.json')).segments).toHaveLength(2)
  expect(read(join(mine, 'sha1p_aaa', 'info.before-import.json')).note).toBe('새 버전에서 한 작업')
})

test('the old settings this version also has are read', () => {
  expect(readOldSettings(old)).toEqual({ outputDir: 'C:\\내보내기', saveToSource: true, snap: false })
  expect(readOldSettings(mine)).toEqual({})
})

test('a video that was only opened here (nothing done to it) is replaced by the old work, however new its file', () => {
  mkdirSync(join(mine, 'sha1p_aaa'), { recursive: true })
  writeFileSync(join(mine, 'sha1p_aaa', 'info.json'), JSON.stringify({ video_id: 'sha1p:aaa', timeline: { clips: [{ id: 'c1' }] }, segments: [], subtitles: null }))
  const past = new Date(Date.now() - 60_000)
  utimesSync(join(old, 'sha1p_aaa', 'info.json'), past, past)
  expect(importOldVideos(old, mine)).toEqual({ imported: 1, kept: 0 })
  expect(read(join(mine, 'sha1p_aaa', 'info.json')).segments).toHaveLength(2)
})
