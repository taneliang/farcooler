/// The session for the site's /app and for the web client (services/web):
/// WorkOS's own tokens, kept in an HttpOnly cookie. Shared by both Workers
/// rather than copied, so a fix to one is a fix to both (ov-764).
///
/// The cookie holds the access and refresh tokens WorkOS issued at sign-in,
/// exactly as the apps hold them in the Keychain. Nothing here mints a session
/// of its own (ov-480 design, "Least privilege"): the relay verifies the access
/// token on every directory call, and WorkOS decides whether the refresh token
/// still works. The Worker only carries the tokens between the browser and the
/// relay, and never logs or echoes them.
///
/// Not sealed with a key of our own. The access token is signed by WorkOS and
/// checked by the relay, and the refresh token is checked by WorkOS, so a
/// forged cookie gets nothing; a stolen one would be replayable sealed or not.
/// HttpOnly keeps page script away from it. The `__Host-` prefix makes the
/// browser refuse it unless it is `Secure`, has no `Domain` and has `Path=/`,
/// so no other farcooler.com host (relay, updates) can set or shadow it, and
/// each host's cookie is its own: www's session is not the web client's. On
/// www the cost of `Path=/` is that the browser also sends it with the
/// marketing page's requests; only the routes under /app ever read it.

export const SESSION_COOKIE = '__Host-fc_session'
/// The sign-in in flight: its state and PKCE verifier, read only by the callback.
export const SIGN_IN_COOKIE = '__Host-fc_signin'

/// Thirty days, WorkOS's default session length. The refresh token stops
/// working when WorkOS ends the session, whatever the cookie says.
const SESSION_MAX_AGE = 30 * 24 * 60 * 60
/// Ten minutes to finish signing in.
const SIGN_IN_MAX_AGE = 10 * 60

export interface Tokens {
  access: string
  refresh: string
  /// The CSRF token for this session (`csrfMatches`). Kept in the cookie with
  /// the tokens, so it lives and dies with the session and survives a refresh.
  /// Absent on a cookie made before it existed; `newCsrf` mints one then.
  csrf?: string
}

export interface SignIn {
  state: string
  verifier: string
  /// The invite code the visitor opened a join link with (ov-524). It rides
  /// through sign-in here, in the HttpOnly cookie, and never in a URL or a page.
  join?: string
  /// Where to land once signed in (ov-1612). Only the paths in RETURN_PATHS,
  /// never a query: a runner's code is typed on /connect, never carried.
  to?: ReturnPath
}

/// The pages a sign-in may come back to, other than '/'. A closed list, so the
/// callback can't be made to redirect anywhere else.
export const RETURN_PATHS = ['/connect', '/app', '/account'] as const
export type ReturnPath = (typeof RETURN_PATHS)[number] | `/account/${string}`

/// `/account` with one runner marked, the link in the connect email (ov-1611):
/// a runner's id and nothing else.
export const ACCOUNT_RUNNER = /^\/account\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/// The return path a value names, or null for '/' or anything not on the list.
export function returnPath(value: unknown): ReturnPath | null {
  const named = (RETURN_PATHS as readonly unknown[]).includes(value) || (typeof value === 'string' && ACCOUNT_RUNNER.test(value))
  return named ? (value as ReturnPath) : null
}

const INVITE_CODE = /^[0-9a-f]{64}$/

/// The value of one cookie on the request, or null.
export function cookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') ?? ''
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at < 0) continue
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return null
}

/// The session on the request, or null for none or one that doesn't parse.
export function readSession(request: Request): Tokens | null {
  const value = decode(cookie(request, SESSION_COOKIE))
  if (typeof value?.a !== 'string' || typeof value?.r !== 'string' || !value.a || !value.r) return null
  return { access: value.a, refresh: value.r, ...(typeof value.c === 'string' && value.c ? { csrf: value.c } : {}) }
}

export function readSignIn(request: Request): SignIn | null {
  const value = decode(cookie(request, SIGN_IN_COOKIE))
  if (typeof value?.s !== 'string' || typeof value?.v !== 'string' || !value.s || !value.v) return null
  const to = returnPath(value.t)
  return { state: value.s, verifier: value.v, ...joinOf(value), ...(to ? { to } : {}) }
}

/// The invite code waiting in the sign-in cookie, or null. A cookie that
/// carries one and no sign-in in flight is the join link opened, before the
/// visitor has been sent to sign in.
export function readJoin(request: Request): string | null {
  return joinOf(decode(cookie(request, SIGN_IN_COOKIE))).join ?? null
}

function joinOf(value: Record<string, any> | null): { join?: string } {
  return typeof value?.j === 'string' && INVITE_CODE.test(value.j) ? { join: value.j } : {}
}

export function sessionCookie(tokens: Tokens): string {
  return `${SESSION_COOKIE}=${encode({ a: tokens.access, r: tokens.refresh, ...(tokens.csrf ? { c: tokens.csrf } : {}) })}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}`
}

/// Ten minutes, for the callback.
export function signInCookie(signIn: SignIn): string {
  return `${SIGN_IN_COOKIE}=${encode({ s: signIn.state, v: signIn.verifier, ...(signIn.join ? { j: signIn.join } : {}), ...(signIn.to ? { t: signIn.to } : {}) })}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SIGN_IN_MAX_AGE}`
}

/// The cookie for a join link opened: the code, and the state and verifier of
/// a sign-in already in flight, which opening a link must not wipe.
export function joinCookie(code: string, pending?: SignIn | null): string {
  const flight = pending ? { s: pending.state, v: pending.verifier } : {}
  return `${SIGN_IN_COOKIE}=${encode({ ...flight, j: code })}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SIGN_IN_MAX_AGE}`
}

/// A new invite link, on its way from the POST that made it to the page that
/// shows it once. It is a cookie so the code is never in a URL, and a reload
/// of that page can't make a second invite.
export const INVITE_COOKIE = '__Host-fc_invite'
const INVITE_MAX_AGE = 60

export interface NewInvite {
  code: string
  team: string
  name: string
  role: string
  days: number
  uses: number
  expiresAt: number
  domain: string | null
}

export function readInvite(request: Request): NewInvite | null {
  const v = decode(cookie(request, INVITE_COOKIE))
  if (!v || typeof v.c !== 'string' || !INVITE_CODE.test(v.c) || typeof v.t !== 'string' || typeof v.n !== 'string') return null
  return {
    code: v.c,
    team: v.t,
    name: v.n,
    role: v.r === 'billing' ? 'billing' : 'member',
    days: Number(v.d),
    uses: Number(v.u),
    expiresAt: Number(v.e),
    domain: typeof v.m === 'string' ? v.m : null,
  }
}

export function inviteCookie(i: NewInvite): string {
  const value = encode({ c: i.code, t: i.team, n: i.name, r: i.role, d: i.days, u: i.uses, e: i.expiresAt, m: i.domain })
  return `${INVITE_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${INVITE_MAX_AGE}`
}

export function clearInvite(): string {
  return `${INVITE_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
}

export function clearSession(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
}

export function clearSignIn(): string {
  return `${SIGN_IN_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
}

/// A fresh state and PKCE pair, and the challenge to send WorkOS.
export async function newSignIn(): Promise<SignIn & { challenge: string }> {
  const verifier = randomToken()
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { state: randomToken(), verifier, challenge: base64Url(new Uint8Array(digest)) }
}

/// A fresh CSRF token for a session.
export function newCsrf(): string {
  return randomToken()
}

/// Whether the token a form sent is this session's, compared in constant time.
export function csrfMatches(session: Tokens, sent: string | null): boolean {
  if (!session.csrf || !sent || sent.length !== session.csrf.length) return false
  let diff = 0
  for (let i = 0; i < sent.length; i++) diff |= sent.charCodeAt(i) ^ session.csrf.charCodeAt(i)
  return diff === 0
}

/// Whether the access token expires within a minute, read without verifying
/// it. Only to refresh before the relay would refuse it; the relay is what
/// checks the signature. A token that can't be read is sent as it is.
export function expiresSoon(access: string, now = Date.now()): boolean {
  const exp = claims(access)?.exp
  return typeof exp === 'number' && exp * 1000 < now + 60_000
}

/// The WorkOS session id, which signing out ends at WorkOS too.
export function sessionId(access: string): string | null {
  const sid = claims(access)?.sid
  return typeof sid === 'string' && /^[A-Za-z0-9_]{1,128}$/.test(sid) ? sid : null
}

function claims(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const value = decode(parts[1])
  return value && typeof value === 'object' ? value : null
}

function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)))
}

function encode(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)))
}

function decode(text: string | null): Record<string, any> | null {
  if (!text || !/^[A-Za-z0-9_-]+$/.test(text)) return null
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(text.length / 4) * 4, '='))
    const value = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0))))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
