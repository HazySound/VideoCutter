/**
 * The app's private folder on Google Drive ("appDataFolder"): a flat set of
 * small files the user never sees and no other app can read. Plain Drive v3
 * REST calls; every failure throws.
 */

/** What the backup needs from wherever backups are kept (the tests use one in memory). */
export interface RemoteFolder {
  /** name → when it was last written (an opaque stamp that changes on every write) */
  list(): Promise<Map<string, string>>
  /** Create or replace. */
  upload(name: string, data: Uint8Array): Promise<void>
  /** null = no such file */
  download(name: string): Promise<Uint8Array | null>
  delete(name: string): Promise<void>
}

const API = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'

export class AppDataFolder implements RemoteFolder {
  constructor(private readonly accessToken: () => Promise<string>) {}

  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${await this.accessToken()}` } })
    if (!res.ok) throw new Error(`구글 드라이브 요청 실패 (${res.status})`)
    return res
  }

  private async files(): Promise<{ id: string; name: string; modifiedTime?: string }[]> {
    const res = await this.call(`${API}?${new URLSearchParams({ spaces: 'appDataFolder', fields: 'files(id,name,modifiedTime)', pageSize: '1000' })}`)
    return ((await res.json()) as { files?: { id: string; name: string; modifiedTime?: string }[] }).files ?? []
  }

  private async idOf(name: string): Promise<string | null> {
    return (await this.files()).find((f) => f.name === name)?.id ?? null
  }

  async list(): Promise<Map<string, string>> {
    return new Map((await this.files()).map((f) => [f.name, f.modifiedTime ?? '']))
  }

  async upload(name: string, data: Uint8Array): Promise<void> {
    const id = await this.idOf(name)
    const body = new Blob([data.slice().buffer], { type: 'application/zip' })
    if (id) {
      await this.call(`${UPLOAD}/${id}?uploadType=media`, { method: 'PATCH', headers: { 'content-type': 'application/zip' }, body })
      return
    }
    const form = new FormData()
    form.append('metadata', new Blob([JSON.stringify({ name, parents: ['appDataFolder'] })], { type: 'application/json' }))
    form.append('file', body)
    await this.call(`${UPLOAD}?uploadType=multipart`, { method: 'POST', body: form })
  }

  async download(name: string): Promise<Uint8Array | null> {
    const id = await this.idOf(name)
    if (!id) return null
    return new Uint8Array(await (await this.call(`${API}/${id}?alt=media`)).arrayBuffer())
  }

  async delete(name: string): Promise<void> {
    const id = await this.idOf(name)
    if (id) await this.call(`${API}/${id}`, { method: 'DELETE' })
  }
}
