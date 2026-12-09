/**
 * Signing in to Google (OAuth for an installed app) and keeping the sign-in.
 *
 * The browser does the signing in; Google sends the result back to a one-off
 * web server on this PC (127.0.0.1). What is kept is the refresh token only —
 * access tokens last an hour and are fetched again when needed.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'

/** The narrowest Drive permission: a hidden folder of this app's own, never the user's files. */
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
const LOGIN_TIMEOUT_MS = 5 * 60_000

export interface OAuthClient {
  client_id: string
  client_secret: string
  auth_uri: string
  token_uri: string
}

/** The app's OAuth client file as Google hands it out ({"installed": {...}}). null = missing or unusable. */
export function readOAuthClient(path: string): OAuthClient | null {
  if (!existsSync(path)) return null
  try {
    const c = (JSON.parse(readFileSync(path, 'utf-8')) as { installed?: Partial<OAuthClient> }).installed
    return c?.client_id && c.client_secret && c.auth_uri && c.token_uri ? (c as OAuthClient) : null
  } catch {
    return null
  }
}

/** Where the refresh token is kept between runs (null = signed out). */
export interface TokenStore {
  load(): string | null
  save(refreshToken: string | null): void
}

export const LOGIN_CANCELLED = '로그인을 취소했습니다.'
export const SIGNED_OUT_BY_GOOGLE = '구글 연결이 끊어졌습니다. 다시 로그인해 주세요.'

const page = (text: string): string =>
  `<!doctype html><meta charset="utf-8"><title>VideoCutter</title><body style="font-family:sans-serif;text-align:center;padding-top:20vh"><h2>${text}</h2><p>이 창을 닫고 VideoCutter로 돌아가세요.</p>`

export class GoogleAuth {
  private access: { token: string; expiresAt: number } | null = null
  private pending: { server: Server; reject: (e: Error) => void } | null = null

  constructor(private readonly client: OAuthClient | null,
              private readonly store: TokenStore,
              private readonly openBrowser: (url: string) => void) {}

  /** The app ships an OAuth client to sign in with. */
  get configured(): boolean {
    return this.client !== null
  }

  get linked(): boolean {
    return this.client !== null && this.store.load() !== null
  }

  /** Open the browser and wait for the user to sign in. Throws with a message for the user. */
  async login(): Promise<void> {
    const client = this.client
    if (!client) throw new Error('구글 연동 설정 파일이 없어 로그인할 수 없습니다.')
    this.cancelLogin()
    const verifier = randomBytes(48).toString('base64url')
    const state = randomBytes(16).toString('hex')
    const { code, redirect } = await new Promise<{ code: string; redirect: string }>((resolve, reject) => {
      let redirect = ''
      const server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', redirect)
        if (url.searchParams.get('state') !== state) {
          res.writeHead(404).end()
          return
        }
        const got = url.searchParams.get('code')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(page(got ? '구글 드라이브에 연결되었습니다.' : '연결하지 못했습니다.'))
        finish()
        if (got) resolve({ code: got, redirect })
        else reject(new Error(url.searchParams.get('error') === 'access_denied' ? LOGIN_CANCELLED : '구글 로그인에 실패했습니다.'))
      })
      const timer = setTimeout(() => {
        finish()
        reject(new Error('로그인 시간이 초과되었습니다. 다시 시도해 주세요.'))
      }, LOGIN_TIMEOUT_MS)
      const finish = (): void => {
        clearTimeout(timer)
        server.close()
        if (this.pending?.server === server) this.pending = null
      }
      this.pending = { server, reject: (e) => { finish(); reject(e) } }
      server.on('error', (e) => { finish(); reject(e) })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        redirect = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
        this.openBrowser(`${client.auth_uri}?${new URLSearchParams({
          client_id: client.client_id, redirect_uri: redirect, response_type: 'code', scope: SCOPE,
          access_type: 'offline', prompt: 'consent', state,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
        })}`)
      })
    })
    const token = await this.requestToken({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier })
    if (!token.refresh_token) throw new Error('구글에서 로그인 정보를 받지 못했습니다.')
    this.store.save(token.refresh_token)
  }

  /** Give up on a sign-in that is waiting for the browser. */
  cancelLogin(): void {
    this.pending?.reject(new Error(LOGIN_CANCELLED))
  }

  logout(): void {
    this.cancelLogin()
    this.access = null
    this.store.save(null)
  }

  /** Take over a sign-in made by the old program (same OAuth client). False = not usable here. */
  adopt(oldToken: { refresh_token?: unknown; client_id?: unknown }): boolean {
    if (!this.client || this.linked || oldToken.client_id !== this.client.client_id) return false
    if (typeof oldToken.refresh_token !== 'string' || !oldToken.refresh_token) return false
    this.store.save(oldToken.refresh_token)
    return true
  }

  /** A token for Drive calls. Throws if signed out, offline, or Google withdrew the sign-in (which also signs out). */
  async accessToken(): Promise<string> {
    if (this.access && this.access.expiresAt > Date.now() + 60_000) return this.access.token
    const refresh = this.store.load()
    if (!refresh) throw new Error('구글 드라이브에 연결되어 있지 않습니다.')
    await this.requestToken({ grant_type: 'refresh_token', refresh_token: refresh })
    return this.access!.token
  }

  private async requestToken(params: Record<string, string>): Promise<{ refresh_token?: string }> {
    const client = this.client!
    const res = await fetch(client.token_uri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret, ...params }),
    })
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; refresh_token?: string; error?: string }
    if (!res.ok || !body.access_token) {
      if (body.error === 'invalid_grant' && params.grant_type === 'refresh_token') {
        this.logout()
        throw new Error(SIGNED_OUT_BY_GOOGLE)
      }
      throw new Error(`구글 로그인 확인에 실패했습니다 (${body.error ?? res.status}).`)
    }
    this.access = { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 }
    return body
  }
}
