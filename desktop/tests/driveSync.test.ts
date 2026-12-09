/** The backup bundle logic against an in-memory remote folder (no network). */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DriveSync, isBundleMember, KEEP_VERSIONS } from '../src/main/driveSync'
import type { RemoteFolder } from '../src/main/googleDrive'

class FakeRemote implements RemoteFolder {
  files = new Map<string, { data: Uint8Array; stamp: string }>()
  private writes = 0
  async list() { return new Map([...this.files].map(([name, f]) => [name, f.stamp])) }
  async upload(name: string, data: Uint8Array) { this.files.set(name, { data, stamp: `stamp-${++this.writes}` }) }
  async download(name: string) { return this.files.get(name)?.data ?? null }
  async delete(name: string) { this.files.delete(name) }
  names(): string[] { return [...this.files.keys()].sort() }
}

let dir: string
let remote: FakeRemote
const put = (pc: string, rel: string, text: string): void => {
  mkdirSync(join(dir, pc, rel, '..'), { recursive: true })
  writeFileSync(join(dir, pc, rel), text)
}
const get = (pc: string, rel: string): string => readFileSync(join(dir, pc, rel), 'utf-8')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vc-drive-'))
  remote = new FakeRemote()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T03:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})
/** version names carry the second they were made in */
const later = (): void => void vi.setSystemTime(Date.now() + 1000)

test('only work-history json is bundled', () => {
  expect(['sha1p_a/info.json', 'sha1p_a/backups/timeline_1.json', 'encoded_library.json'].every(isBundleMember)).toBe(true)
  expect(['settings.json', 'google_token.json', 'window_state.json', 'gsync_meta.json', 'proxy/x.json', 'vendor/a.json',
    'extract_cache/a.json', 'sha1p_a/thumbnails/s.jpg', 'sha1p_a/info.json.tmp', 'sha1p_a/info.before-import.json',
    '../evil.json', 'a//b.json', ''].some(isBundleMember)).toBe(false)
})

test('backup sends current.zip plus a version, and skips when nothing changed', async () => {
  put('pc1', 'sha1p_a/info.json', '{"n":1}')
  put('pc1', 'settings.json', '{"local":true}')
  put('pc1', 'proxy/cache.json', '{}')
  const sync = new DriveSync(join(dir, 'pc1'), remote)
  expect(sync.lastSyncedAt).toBeNull()
  expect(await sync.backup()).toBe('done')
  expect(remote.names()).toEqual(['backup_20261209T030000Z.zip', 'current.zip'])
  expect(Object.keys(unzipSync(remote.files.get('current.zip')!.data))).toEqual(['sha1p_a/info.json'])
  expect(sync.lastSyncedAt).toBe('2026-12-09T03:00:00.000Z')
  expect(await sync.listVersions()).toEqual([{ name: 'backup_20261209T030000Z.zip', time: '2026-12-09T03:00:00Z' }])
  expect(await sync.backup()).toBe('unchanged')
  expect(sync.localChanged()).toBe(false)
  put('pc1', 'sha1p_a/info.json', '{"n":2}')
  expect(sync.localChanged()).toBe(true)
})

test('only the newest versions are kept', async () => {
  const sync = new DriveSync(join(dir, 'pc1'), remote)
  for (let i = 0; i < KEEP_VERSIONS + 3; i++) {
    put('pc1', 'sha1p_a/info.json', `{"n":${i}}`)
    await sync.backup()
    later()
  }
  const versions = await sync.listVersions()
  expect(versions).toHaveLength(KEEP_VERSIONS)
  expect(versions[0].name > versions[1].name).toBe(true)
  expect(remote.files.has('backup_20261209T030000Z.zip')).toBe(false) // the oldest went
})

test('another PC takes newer work; what it had is kept as a version first', async () => {
  put('pc1', 'sha1p_a/info.json', '{"from":"pc1"}')
  const pc1 = new DriveSync(join(dir, 'pc1'), remote)
  await pc1.backup()
  later()

  put('pc2', 'sha1p_a/info.json', '{"from":"pc2"}')
  put('pc2', 'sha1p_b/info.json', '{"only":"pc2"}')
  const pc2 = new DriveSync(join(dir, 'pc2'), remote)
  expect(await pc2.pull()).toBe(true)
  expect(get('pc2', 'sha1p_a/info.json')).toBe('{"from":"pc1"}')
  expect(get('pc2', 'sha1p_b/info.json')).toBe('{"only":"pc2"}') // files the bundle doesn't have stay
  const kept = (await pc2.listVersions())[0]
  expect(new TextDecoder().decode(unzipSync((await remote.download(kept.name))!)['sha1p_a/info.json'])).toBe('{"from":"pc2"}')
  expect(await pc2.pull()).toBe(false) // nothing newer now
  expect(await pc1.pull()).toBe(false) // pc1 wrote current.zip itself
  expect(await new DriveSync(join(dir, 'pc3'), new FakeRemote()).pull()).toBe(false) // nothing backed up yet
})

test('restore goes back to a version, keeping the present; makeCurrent hands it to the other PCs', async () => {
  const pc1 = new DriveSync(join(dir, 'pc1'), remote)
  put('pc1', 'sha1p_a/info.json', '{"v":1}')
  await pc1.backup()
  const first = (await pc1.listVersions())[0].name
  later()
  put('pc1', 'sha1p_a/info.json', '{"v":2}')
  await pc1.backup()
  later()
  put('pc1', 'sha1p_a/info.json', '{"v":3,"unsaved":true}')

  expect(await pc1.restore('backup_nope.zip')).toBe(false)
  expect(await pc1.restore(first)).toBe(true)
  expect(get('pc1', 'sha1p_a/info.json')).toBe('{"v":1}')
  expect(await pc1.listVersions()).toHaveLength(3) // v1, v2 and the v3 that was never backed up
  expect(pc1.localChanged()).toBe(false)

  const pc2 = new DriveSync(join(dir, 'pc2'), remote)
  await pc2.pull()
  expect(get('pc2', 'sha1p_a/info.json')).toBe('{"v":2}') // current.zip is still v2
  expect(await pc1.makeCurrent(first)).toBe(true)
  expect(await pc2.pull()).toBe(true)
  expect(get('pc2', 'sha1p_a/info.json')).toBe('{"v":1}')
})

test('a bundle can only write work-history files inside the data folder', async () => {
  const sync = new DriveSync(join(dir, 'pc1'), remote)
  const bytes = new TextEncoder().encode('{}')
  await remote.upload('current.zip', zipSync({ '../escaped.json': bytes, 'settings.json': bytes, 'sha1p_a/run.exe': bytes, 'sha1p_a/info.json': bytes }))
  expect(await sync.pull()).toBe(true)
  expect(existsSync(join(dir, 'pc1', 'sha1p_a', 'info.json'))).toBe(true)
  expect(existsSync(join(dir, 'escaped.json'))).toBe(false)
  expect(existsSync(join(dir, 'pc1', 'settings.json'))).toBe(false)
  expect(existsSync(join(dir, 'pc1', 'sha1p_a', 'run.exe'))).toBe(false)
})
