/// `farcooler runner connect` (ov-1612; design reports/ov-1587.md, with the
/// owner's Dec 3 answers): a runner asks to be put in an account, and a
/// signed-in person types its code at the web app's /connect.
///
/// Five routes, all POST:
///
/// - `/v1/connect/start` (no session), `{install, name, runnerKey}`: the
///   runner's request. Answers `{secret, code, url, expiresAt, interval}`. The
///   secret (256 bits) is the runner's alone, to poll and finish with; the code
///   (8 letters, `XXXX-XXXX`) is what the person types. Both are kept as
///   hashes. `url` is the web app's /connect for this channel, or null.
/// - `/v1/connect/look` (session), `{code}`: the runner's name, where its
///   request came from and when, for the confirm page. `inAccount` is the name
///   and grant key the signed-in account already lists that runner under, or
///   null (ov-1907), so the page can say there is nothing to connect.
/// - `/v1/connect/confirm` (session), `{code}`: Connect Runner. Marks the
///   request confirmed by this account, once.
/// - `/v1/connect/poll` (secret), `{secret}`: 409 `waiting` before a confirm,
///   429 `slow_down` when asked faster than `interval`, then `{account, team,
///   email}`, which the runner shows its person before it finishes.
/// - `/v1/connect/finish` (secret), `{secret, claim, install, runnerKey,
///   issuedAt, proof}`: the runner's `y`. Signed by the key it started with,
///   as `register` (or, with `claim`, as `claim`) for the confirming account's
///   own team. Spent by one DELETE; then `register()` or `claimRunner()`'s
///   core, and the relay's own notice to the account's devices.
///
/// **What the code is worth.** It points at one waiting request; it is not a
/// credential. The runner's key says which runner is asking, the session says
/// which account takes it, and the runner's person says yes to that account by
/// name before anything is listed. Nothing here enrolls a client: a browser
/// still opens a runner only once the runner itself adds its key (ov-1588).
///
/// **Guessing.** A wrong code on look or confirm is a miss. An account may
/// miss `MISSES_PER_ACCOUNT_BURST` times in ten minutes and
/// `MISSES_PER_ACCOUNT_DAY` in a UTC day, and an address
/// `MISSES_PER_ADDRESS_DAY` in a UTC day; past any of them look and confirm
/// answer 429 `too_many`, even for a live code. A code that works doesn't
/// count. Every code that isn't live gets the same 404.

import { sha256, json, visitorKey, type Env } from './index'
import { audit, bodyOf, nameOf, requireUser, withoutUnshown } from './directory/common'
import { claim, proveRunner, register, runnerKey, type Proven } from './directory/runners'
import { readLimited } from './heartbeat-body'
import { parsePublicKey } from './sshsig'
import { CONNECTED, pushToApps } from './app-push'
import { emailConnected, webOrigin, type ConnectedRunner } from './connect-email'
import { tellBrowsers } from './web-push'

export const CONNECT_PREFIX = '/v1/connect/'

/// How long a code lives, from start: the window a runner's signed statement
/// already has (`STATEMENT_TTL_MS`). Confirming doesn't extend it.
export const CONNECT_TTL_MS = 10 * 60 * 1000

/// How often the runner asks whether its code was confirmed.
export const POLL_INTERVAL_S = 5

/// How much sooner than `POLL_INTERVAL_S` a poll may come and still be
/// answered, for a network that delivers two in a bunch.
const POLL_SLACK_MS = 1000

/// Wrong codes, as the design works them out (reports/ov-1587.md, "Guessing").
export const MISSES_PER_ACCOUNT_BURST = 10
export const MISSES_PER_ACCOUNT_DAY = 30
export const MISSES_PER_ADDRESS_DAY = 100
const BURST_MS = 10 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/// Waiting requests one address may hold at once.
export const WAITING_PER_ADDRESS = 10

/// The code's letters: no vowels and no look-alikes, as RFC 8628 suggests.
export const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'
const CODE_LENGTH = 8

const INSTALL = /^[A-Za-z0-9-]{1,64}$/
const SECRET = /^[0-9a-f]{64}$/
const BODY_MAX = 16 * 1024

const hex = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('')
const hashed = (kind: 'code' | 'secret' | 'address', value: string) => sha256(`connect-${kind}:${value}`)
/// One answer for every code or secret that isn't live, so a guess learns nothing.
const gone = () => json({ error: 'not found' }, 404)

/// Eight letters from `CODE_ALPHABET`, each uniform: a byte past the last
/// whole multiple of 20 is drawn again.
export function newCode(): string {
  let code = ''
  while (code.length < CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < 240 && code.length < CODE_LENGTH) code += CODE_ALPHABET[byte % CODE_ALPHABET.length]
    }
  }
  return code
}

/// A typed code as stored: its letters, upper case, without the dash or
/// spaces; null when it can't be a code at all.
export function typedCode(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 64) return null
  const letters = value.toUpperCase().replace(/[\s-]/g, '')
  if (letters.length !== CODE_LENGTH) return null
  return [...letters].every(c => CODE_ALPHABET.includes(c)) ? letters : null
}

/// Where a request came from, as Cloudflare reports it: `Berlin, DE`, or the
/// country alone. Nothing that the requester wrote.
export function placeOf(request: Request): string | null {
  const cf = (request as { cf?: { city?: unknown; country?: unknown } }).cf
  const clean = (value: unknown, most: number) =>
    typeof value === 'string' ? [...withoutUnshown(value).replace(/\s+/g, ' ').trim()].slice(0, most).join('') || null : null
  const country = clean(cf?.country, 2)
  const city = clean(cf?.city, 40)
  return city && country ? `${city}, ${country}` : country
}

/// The web app's /connect for this relay's channel, or null for a channel
/// with no web app; the runner then names its own.
function connectUrl(env: Env): string | null {
  const origin = webOrigin(env)
  return origin && `${origin}/connect`
}

/// The address a miss counts against: the visitor the web Worker signs for,
/// or else the caller's own.
async function addressOf(request: Request, env: Env): Promise<string> {
  const address = (await visitorKey(request, env)) ?? request.headers.get('cf-connecting-ip') ?? 'unknown'
  return await hashed('address', address)
}

export async function connect(request: Request, env: Env, pathname: string, ctx?: ExecutionContext): Promise<Response> {
  switch (pathname.slice(CONNECT_PREFIX.length)) {
    case 'start':
      return await throttled(request, env, start)
    case 'look':
      return await typed(request, env, look)
    case 'confirm':
      return await typed(request, env, confirm)
    case 'poll':
      return await throttled(request, env, poll)
    case 'finish':
      return await throttled(request, env, (body, request, env) => finish(body, request, env, ctx))
    default:
      return gone()
  }
}

/// The routes a runner calls with no session, throttled by address before they
/// read anything, under the ceremony routes' limit and a key of their own.
async function throttled(request: Request, env: Env, route: (body: Record<string, unknown>, request: Request, env: Env) => Promise<Response>): Promise<Response> {
  const address = request.headers.get('cf-connecting-ip') ?? 'unknown'
  if (env.CEREMONY_REPLY_LIMIT && !(await env.CEREMONY_REPLY_LIMIT.limit({ key: `connect:${address}` })).success) {
    return json({ error: 'slow_down' }, 429)
  }
  const text = await readLimited(request, BODY_MAX)
  if (text === null) return json({ error: 'too large' }, 413)
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return json({ error: 'body' }, 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'body' }, 400)
  return await route(body as Record<string, unknown>, request, env)
}

async function start(body: Record<string, unknown>, request: Request, env: Env): Promise<Response> {
  const install = body.install
  if (typeof install !== 'string' || !INSTALL.test(install)) return json({ error: 'install' }, 400)
  const name = body.name === undefined ? 'Runner' : nameOf(body.name)
  if (!name) return json({ error: 'name' }, 400)
  const key = await parsePublicKey(body.runnerKey)
  if (!key) return json({ error: 'runnerKey' }, 400)

  const now = Date.now()
  const address = await hashed('address', request.headers.get('cf-connecting-ip') ?? 'unknown')
  const [, , waiting] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM connect_requests WHERE expires_at <= ?`).bind(now),
    env.DB.prepare(`DELETE FROM connect_misses WHERE window_start < ?`).bind(now - 2 * DAY_MS),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM connect_requests WHERE address_key = ?`).bind(address),
  ])
  if (((waiting.results?.[0] as { n: number } | undefined)?.n ?? 0) >= WAITING_PER_ADDRESS) return json({ error: 'slow_down' }, 429)

  const place = placeOf(request)
  const secret = hex()
  const expiresAt = now + CONNECT_TTL_MS
  // A new code that happens to be a live one's is drawn again; the odds of a
  // second clash are nil at any count of live codes this relay will see.
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = newCode()
    const inserted = await env.DB.prepare(
      `INSERT INTO connect_requests (secret_hash, code_hash, install_key, name, runner_key_fingerprint, place, address_key, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code_hash) DO NOTHING`,
    )
      .bind(await hashed('secret', secret), await hashed('code', code), await runnerKey(install), name, key.fingerprint, place, address, now, expiresAt)
      .run()
    if ((inserted.meta?.changes ?? 0) === 1) {
      return json({ secret, code: `${code.slice(0, 4)}-${code.slice(4)}`, url: connectUrl(env), expiresAt, interval: POLL_INTERVAL_S })
    }
  }
  return json({ error: 'busy' }, 503)
}

interface Live {
  secret_hash: string
  name: string
  place: string | null
  created_at: number
  expires_at: number
  runner_key_fingerprint: string
}

/// Look and confirm: a session, then the guessing limits, then the code. A
/// code that isn't live is a miss, counted against the account and the
/// address before the 404 goes back.
async function typed(
  request: Request,
  env: Env,
  route: (account: string, code: string, env: Env, now: number) => Promise<Response | null>,
): Promise<Response> {
  const account = await requireUser(request, env, env.CEREMONY_REPLY_LIMIT)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  const now = Date.now()
  const address = await addressOf(request, env)
  const burst = Math.floor(now / BURST_MS) * BURST_MS
  const day = Math.floor(now / DAY_MS) * DAY_MS
  const windows: [string, number, number][] = [
    [`account-burst:${account}`, burst, MISSES_PER_ACCOUNT_BURST],
    [`account-day:${account}`, day, MISSES_PER_ACCOUNT_DAY],
    [`address-day:${address}`, day, MISSES_PER_ADDRESS_DAY],
  ]
  // Counted before the code is looked at, one statement per window in one
  // transaction, so each guess sees its own place in the count: fifty at once
  // can't all read the count before any of them adds to it. A guess past a
  // cap, and a code that works, take their count back off.
  const counted = await env.DB.batch(
    windows.map(([key, start]) =>
      env.DB.prepare(
        `INSERT INTO connect_misses (key, window_start, misses) VALUES (?, ?, 1)
         ON CONFLICT (key, window_start) DO UPDATE SET misses = misses + 1
         RETURNING misses`,
      ).bind(key, start),
    ),
  )
  const takeBack = async () => {
    await env.DB.batch(
      windows.map(([key, start]) =>
        env.DB.prepare(`UPDATE connect_misses SET misses = misses - 1 WHERE key = ? AND window_start = ? AND misses > 0`).bind(key, start),
      ),
    )
  }
  const over = counted.some((result, i) => ((result.results?.[0] as { misses: number } | undefined)?.misses ?? Infinity) > windows[i][2])
  if (over) {
    await takeBack()
    return json({ error: 'too_many' }, 429)
  }

  const code = typedCode(body?.code)
  const answer = code ? await route(account, code, env, now) : null
  if (answer) {
    await takeBack()
    return answer
  }
  return gone()
}

async function liveByCode(env: Env, code: string, now: number): Promise<Live | null> {
  return await env.DB.prepare(
    `SELECT secret_hash, name, place, created_at, expires_at, runner_key_fingerprint FROM connect_requests
     WHERE code_hash = ? AND confirmed_at IS NULL AND expires_at > ?`,
  )
    .bind(await hashed('code', code), now)
    .first<Live>()
}

/// What the confirm page shows before its button. Null for a code that isn't
/// live, which `typed` counts as a miss.
async function look(account: string, code: string, env: Env, now: number): Promise<Response | null> {
  const row = await liveByCode(env, code, now)
  if (!row) return null
  // Only the signed-in account's own roles are read: another account's runner
  // answers as a new one.
  const mine = await env.DB.prepare(
    `SELECT n.name, n.grant_key FROM runners n JOIN runner_roles r ON r.runner_id = n.id AND r.account_id = ?
     WHERE n.runner_key_fingerprint = ?`,
  )
    .bind(account, row.runner_key_fingerprint)
    .first<{ name: string; grant_key: string | null }>()
  const inAccount = mine ? { name: mine.name, grantKey: mine.grant_key } : null
  return json({ name: row.name, place: row.place, createdAt: row.created_at, expiresAt: row.expires_at, inAccount })
}

/// Connect Runner: one UPDATE that only an unconfirmed, live request takes, so
/// two confirms can't both win. The line in the account's own team's log goes
/// in with it.
async function confirm(account: string, code: string, env: Env, now: number): Promise<Response | null> {
  const row = await liveByCode(env, code, now)
  if (!row) return null
  const team = await env.DB.prepare(`SELECT id FROM teams WHERE personal_of = ?`).bind(account).first<{ id: string }>()
  if (!team) return null
  const [taken] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE connect_requests SET account_id = ?1, confirmed_at = ?2 WHERE secret_hash = ?3 AND confirmed_at IS NULL AND expires_at > ?2`,
    ).bind(account, now, row.secret_hash),
    audit(
      env,
      { team: team.id, actor: account, action: 'runner.connect_confirmed', subject: row.name, detail: { place: row.place } },
      { sql: `EXISTS (SELECT 1 FROM connect_requests WHERE secret_hash = ? AND account_id = ? AND confirmed_at = ?)`, binds: [row.secret_hash, account, now] },
    ),
  ])
  if ((taken.meta?.changes ?? 0) !== 1) return null
  return json({ ok: true, name: row.name })
}

async function poll(body: Record<string, unknown>, _request: Request, env: Env): Promise<Response> {
  if (typeof body.secret !== 'string' || !SECRET.test(body.secret)) return gone()
  const secretHash = await hashed('secret', body.secret)
  const now = Date.now()
  const row = await env.DB.prepare(`SELECT account_id, confirmed_at, polled_at FROM connect_requests WHERE secret_hash = ? AND expires_at > ?`)
    .bind(secretHash, now)
    .first<{ account_id: string | null; confirmed_at: number | null; polled_at: number | null }>()
  if (!row) return gone()
  if (row.polled_at !== null && now - row.polled_at < POLL_INTERVAL_S * 1000 - POLL_SLACK_MS) return json({ error: 'slow_down' }, 429)
  await env.DB.prepare(`UPDATE connect_requests SET polled_at = ? WHERE secret_hash = ?`).bind(now, secretHash).run()
  if (row.confirmed_at === null || row.account_id === null) return json({ error: 'waiting' }, 409)
  const who = await env.DB.prepare(
    `SELECT a.email, t.id AS team FROM accounts a JOIN teams t ON t.personal_of = a.id WHERE a.id = ?`,
  )
    .bind(row.account_id)
    .first<{ email: string | null; team: string }>()
  if (!who) return gone()
  return json({ account: row.account_id, team: who.team, email: who.email })
}

async function finish(body: Record<string, unknown>, request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (typeof body.secret !== 'string' || !SECRET.test(body.secret)) return gone()
  const secretHash = await hashed('secret', body.secret)
  const row = await env.DB.prepare(
    `SELECT r.account_id, r.name, r.place, r.install_key, r.runner_key_fingerprint, t.id AS team
     FROM connect_requests r JOIN teams t ON t.personal_of = r.account_id
     WHERE r.secret_hash = ? AND r.confirmed_at IS NOT NULL AND r.expires_at > ?`,
  )
    .bind(secretHash, Date.now())
    .first<{ account_id: string; name: string; place: string | null; install_key: string; runner_key_fingerprint: string; team: string }>()
  if (!row) return gone()

  // The key and the install the runner started with, and no other: a request
  // someone else started can't be finished with another box's signature.
  const key = await parsePublicKey(body.runnerKey)
  if (!key || key.fingerprint !== row.runner_key_fingerprint) return json({ error: 'proof' }, 403)
  if (typeof body.install !== 'string' || (await runnerKey(body.install)) !== row.install_key) return json({ error: 'proof' }, 403)

  const claiming = body.claim === true
  // The name is the relay's record from start, never this body's.
  const proven = await proveRunner(request, env, claiming ? 'claim' : 'register', row.account_id, { ...body, team: row.team, name: row.name })
  if (proven instanceof Response) return proven

  // Spent by one DELETE whose change count decides, once the proof is good, so
  // a request lists one runner and a stale proof doesn't use it up.
  const spent = await env.DB.prepare(`DELETE FROM connect_requests WHERE secret_hash = ? AND confirmed_at IS NOT NULL`).bind(secretHash).run()
  if ((spent.meta?.changes ?? 0) !== 1) return gone()

  const answer = claiming ? await claimOrAdd(env, proven) : ((await inAnotherTeam(env, proven)) ?? (await register(env, proven)))
  if (answer.status !== 200) return answer
  const added = (await answer.clone().json()) as { runner: string }
  await env.DB.prepare(`UPDATE runners SET connected_from = ? WHERE id = ?`).bind(row.place, added.runner).run()
  await tellConnected(env, row.account_id, { id: added.runner, fingerprint: key.fingerprint, name: row.name }, row.place, ctx)
  return answer
}

/// Every device on the account hears that a runner joined it, by `runner
/// connect` or, for a new runner, by `join` (ov-1907): each browser by a Web
/// Push wake whose worker reads this notice back from the relay
/// (`tellBrowsers`). The iPhone app
/// hears only that it happened (`CONNECTED`): Apple would see the name and place.
/// The owner is emailed too (ov-1611, `connect-email.ts`), without the name.
export async function tellConnected(env: Env, account: string, runner: ConnectedRunner & { name: string }, place: string | null, ctx?: ExecutionContext): Promise<void> {
  const notice = connectNotice(runner.name, place)
  const telling = Promise.allSettled([
    tellBrowsers(env, account, 'runner_connected', notice),
    pushToApps(env, account, CONNECTED),
    emailConnected(env, account, runner, place),
  ])
  if (ctx) ctx.waitUntil(telling)
  else await telling
}

/// `--claim`: take the runner back from whoever lists it, or, when nobody
/// does, add it as a plain connect would.
async function claimOrAdd(env: Env, p: Proven): Promise<Response> {
  const listed = await env.DB.prepare(`SELECT 1 FROM runners WHERE runner_key_fingerprint = ?`).bind(p.key.fingerprint).first()
  return listed ? await claim(env, p) : await register(env, p)
}

/// A runner already in another team the person is in, which isn't theirs:
/// they already see it there, so a plain connect adds nothing. Unlike
/// `join`'s check, it takes no invitation away: connect enrolls no browser,
/// so an invitation hasn't done its job.
async function inAnotherTeam(env: Env, p: Proven): Promise<Response | null> {
  const runner = await env.DB.prepare(
    `SELECT 1 FROM runners n
     JOIN memberships m ON m.team_id = n.team_id AND m.account_id = ?1 AND m.role IN ('admin', 'member')
     WHERE n.runner_key_fingerprint = ?2 AND n.team_id != ?3
       AND NOT EXISTS (SELECT 1 FROM runner_roles r WHERE r.runner_id = n.id AND r.account_id = ?1 AND r.role = 'owner')`,
  )
    .bind(p.account, p.key.fingerprint, p.team)
    .first()
  return runner ? json({ error: 'in_team' }, 409) : null
}

/// The relay's own words for a connect, to every device on the account: the
/// runner's name as the relay recorded it at start, cut to 40 characters, and
/// where the request came from. Nothing the runner sent at finish.
export function connectNotice(name: string, place: string | null): { title: string; subtitle: string } {
  const plain = withoutUnshown(name).replace(/\s+/g, ' ').trim()
  const shown = [...plain].slice(0, 40).join('').trim() || 'A runner'
  return {
    title: 'A runner was connected to your account',
    subtitle: place
      ? `${shown} connected from ${place}. If that wasn’t you, open Far Cooler and remove it.`
      : `${shown} was connected. If that wasn’t you, open Far Cooler and remove it.`,
  }
}
