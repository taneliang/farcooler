/// The phone's sign-in to the account, and every call it makes to the relay
/// (ov-2022, ov-2026's C-4). The tokens are kept in the Keychain or Keystore
/// and are added to a request here, on the native side. No page is handed
/// one: the hidden page asks for its three signaling calls by name
/// (runner/remote.ts) and hears back only the relay's answer.
///
/// The app talks to the relay itself, as the runners' own clients do, so the
/// web Worker's routes and its checks on a browser's origin are unchanged.
///
/// Signing in is WorkOS's own page in the system's browser sheet, with PKCE: the
/// code that comes back through the app's link scheme is worth nothing without
/// the verifier made here (services/relay auth-routes.ts).
///
/// No React Native imports: the Node tests run this over fakes.

import { sha256 } from '@noble/hashes/sha2.js'

import { toB64url } from '../signin/webauthn'
import type { Channel } from './channel'

/// Small secrets that outlive the app: the Keychain or Keystore (native.ts).
export interface Kept {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

export interface Answer {
  status: number
  body: any
}

export interface RelayDeps {
  kept: Kept
  channel: Channel
  fetch(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; json(): Promise<any> }>
  /// Shows a page in the system's browser sheet until it goes to `redirect`: that address, or null if the person closed it.
  browse(url: string, redirect: string): Promise<string | null>
  random(n: number): Uint8Array
}

export interface Account {
  id: string
  email: string
}

interface Tokens extends Account {
  access: string
  refresh: string
}

const TOKENS = 'fc.account'
const INSTALL = 'fc.install'
const WORKOS = 'https://api.workos.com/user_management/authorize'
const ascii = (text: string): Uint8Array => Uint8Array.from(text, c => c.charCodeAt(0))
const text = (value: unknown): value is string => typeof value === 'string' && value !== ''

export class Relay {
  private tokens: Tokens | null
  private refreshing: Promise<'ok' | 'ended' | 'unreachable'> | null = null
  private readonly listeners = new Set<() => void>()

  constructor(private readonly deps: RelayDeps) {
    this.tokens = this.read()
  }

  get account(): Account | null {
    return this.tokens && this.seen
  }
  /// One object per sign-in, so a screen can compare it.
  private seen: Account | null = null

  onAccount(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private read(): Tokens | null {
    try {
      const kept = JSON.parse(this.deps.kept.get(TOKENS) ?? 'null')
      if (!text(kept?.id) || !text(kept.access) || !text(kept.refresh)) return null
      this.seen = { id: kept.id, email: String(kept.email ?? '') }
      return { ...this.seen, access: kept.access, refresh: kept.refresh }
    } catch {
      return null
    }
  }

  private keep(tokens: Tokens | null): void {
    const was = this.tokens?.id
    this.tokens = tokens
    if (tokens) this.deps.kept.set(TOKENS, JSON.stringify(tokens))
    else this.deps.kept.remove(TOKENS)
    if (was === tokens?.id) return
    this.seen = tokens && { id: tokens.id, email: tokens.email }
    for (const listener of [...this.listeners]) listener()
  }

  /// This install's own secret (ov-2150): made once, and kept through every
  /// sign-out, so the relay knows the phone again under another account. A push
  /// token alone moves and deletes nothing there.
  installSecret(): string {
    const kept = this.deps.kept.get(INSTALL)
    if (kept) return kept
    const made = toB64url(this.deps.random(32))
    this.deps.kept.set(INSTALL, made)
    return made
  }

  /// Sign in to the account. Rejects with `declined` when the person closed the
  /// sheet, `unreachable`, or `failed`.
  async signIn(): Promise<Account> {
    const { channel, random, browse } = this.deps
    const verifier = toB64url(random(32))
    const state = toB64url(random(16))
    const query = {
      client_id: channel.workosClient, redirect_uri: channel.redirect, response_type: 'code', provider: 'authkit',
      code_challenge: toB64url(sha256(ascii(verifier))), code_challenge_method: 'S256', state,
    }
    const back = await browse(`${WORKOS}?${Object.entries(query).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`, channel.redirect)
    if (back === null) throw new Error('declined')
    const answer = answerOf(back, channel.redirect)
    // Another sign-in's answer, or one nobody here asked for.
    if (!answer || answer.state !== state || !answer.code) throw new Error('failed')
    const got = await this.post('auth/token', { code: answer.code, verifier })
    if (got.status !== 200) throw new Error(got.status === 0 || got.status >= 500 || got.status === 429 ? 'unreachable' : 'failed')
    const tokens = tokensOf(got.body)
    if (!tokens) throw new Error('failed')
    this.keep(tokens)
    return this.seen!
  }

  /// Forget the account here, and end its session at WorkOS. The phone's own
  /// copy goes first and whatever the relay says. Answers whether the relay heard.
  /// `pushToken` is where Apple reaches this phone: the relay forgets it with the session.
  async signOut(pushToken: string | null = null): Promise<boolean> {
    const refresh = this.tokens?.refresh
    this.keep(null)
    if (!refresh) return true
    const phone = pushToken ? { pushToken, installSecret: this.installSecret() } : {}
    return (await this.post('auth/logout', { refreshToken: refresh, ...phone })).status === 200
  }

  /// One of the relay's account routes, as the web client names them: `web/pins`
  /// is read, the rest are sent `body`. A 401 is tried once more on a fresh
  /// token. Status 0 is a relay that couldn't be reached; 401 that the sign-in ended.
  readonly call = async (route: string, body?: unknown): Promise<Answer> => {
    const token = this.tokens?.access
    if (!token) return { status: 401, body: null }
    const first = await this.ask(route, body, token)
    if (first.status !== 401) return first
    // Another call may have refreshed it meanwhile.
    if (this.tokens?.access === token) {
      const how = await this.refresh()
      if (how !== 'ok') return { status: how === 'ended' ? 401 : 0, body: null }
    }
    return this.tokens ? await this.ask(route, body, this.tokens.access) : { status: 401, body: null }
  }

  private ask(route: string, body: unknown, token: string): Promise<Answer> {
    if (!/^[a-z]+(\/[a-z]+)+$/.test(route)) return Promise.resolve({ status: 404, body: null })
    return this.send(route, route === 'web/pins' ? undefined : body ?? {}, { authorization: `Bearer ${token}` })
  }

  /// One refresh at a time: WorkOS takes each refresh token once.
  private refresh(): Promise<'ok' | 'ended' | 'unreachable'> {
    this.refreshing ??= (async () => {
      const had = this.tokens
      if (!had) return 'ended'
      const got = await this.post('auth/refresh', { refreshToken: had.refresh })
      // Signed out while it was asked: what came back is nobody's.
      if (this.tokens !== had) return 'ended'
      const tokens = got.status === 200 ? tokensOf(got.body) : null
      if (tokens && tokens.id === had.id) {
        this.keep({ ...tokens, email: tokens.email || had.email })
        return 'ok'
      }
      if (got.status !== 401 && !tokens) return 'unreachable'
      this.keep(null)
      return 'ended'
    })().finally(() => { this.refreshing = null })
    return this.refreshing
  }

  private post(route: string, body: unknown): Promise<Answer> {
    return this.send(route, body, {})
  }

  private async send(route: string, body: unknown, headers: Record<string, string>): Promise<Answer> {
    try {
      const response = await this.deps.fetch(`${this.deps.channel.relay}/v1/${route}`, body === undefined
        ? { method: 'GET', headers }
        : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: response.status, body: await response.json().catch(() => null) }
    } catch {
      return { status: 0, body: null }
    }
  }
}

function tokensOf(body: any): Tokens | null {
  return text(body?.accessToken) && text(body.refreshToken) && text(body.userId)
    ? { id: body.userId, email: String(body.email ?? ''), access: body.accessToken, refresh: body.refreshToken } : null
}

/// The code and state in the address the sheet ended on, only if that is `redirect`.
function answerOf(back: string, redirect: string): { code?: string; state?: string } | null {
  const [address, query = ''] = back.split('#', 1)[0]!.split('?')
  if (address !== redirect && address !== `${redirect}/`) return null
  try {
    return Object.fromEntries(query.split('&').map(pair => pair.split('=', 2).map(decodeURIComponent)))
  } catch {
    return null
  }
}
