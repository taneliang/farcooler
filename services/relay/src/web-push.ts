/// Web Push sends an empty wake-up message, so no runner identity or question
/// leaves for the push provider. On a wake the service worker asks
/// `/v1/account/notices` for the relay's own notices to the account (a runner
/// connected, ov-1612) and shows each it hasn't shown, in the relay's words;
/// with none, it shows the generic Needs You line. What each wake was for is a
/// notice too, in this file's fixed words (`WAKES`, ov-1904), and since
/// ov-1926 it may carry what the wake is about, sealed by the runner to the
/// owner's browsers (`sealedOf`): kept and handed back, never readable here.
import { requireAccount } from './session'
import { json, type Env } from './index'
import { readLimited } from './heartbeat-body'

const providers = new Map([
  ['fcm.googleapis.com', /^\/fcm\/send\/[A-Za-z0-9_.~-]+(?::[A-Za-z0-9_.~-]+)?$/],
  ['updates.push.services.mozilla.com', /^\/wpush\/v2\/[A-Za-z0-9_.~-]+$/],
  ['web.push.apple.com', /^\/[A-Za-z0-9_.~-]+$/],
])

function endpointOf(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    const path = providers.get(url.hostname)
    return path && url.origin === `https://${url.hostname}` && !url.username && !url.password
      && !url.search && !url.hash && path.test(url.pathname) ? url : null
  } catch {
    return null
  }
}

export async function configureWebPush(request: Request, env: Env, action: string): Promise<Response> {
  const account = await requireAccount(request, env)
  if (account instanceof Response) return account
  const text = await readLimited(request, 4096)
  let endpoint: URL | null
  try { endpoint = endpointOf(text && JSON.parse(text)?.endpoint) } catch { endpoint = null }
  if (action === 'key') {
    const enrolled = endpoint && await env.DB.prepare('SELECT 1 FROM web_push WHERE endpoint = ? AND account_id = ?')
      .bind(endpoint.href, account).first()
    return json({ key: env.WEB_PUSH_PRIVATE_JWK ? env.WEB_PUSH_PUBLIC_KEY ?? null : null, enrolled: Boolean(enrolled) })
  }
  if (!endpoint) return json({ error: 'endpoint' }, 400)
  if (action === 'remove') {
    await env.DB.prepare('DELETE FROM web_push WHERE account_id = ? AND endpoint = ?').bind(account, endpoint.href).run()
    return json({ ok: true })
  }
  if (!env.WEB_PUSH_PUBLIC_KEY || !env.WEB_PUSH_PRIVATE_JWK) return json({ error: 'unavailable' }, 503)
  const inserted = await env.DB.prepare(`
    INSERT INTO web_push (endpoint, account_id)
    SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM web_push WHERE account_id = ?2) < 16
    ON CONFLICT (endpoint) DO NOTHING
  `).bind(endpoint.href, account).run()
  if (inserted.meta.changes || await env.DB.prepare('SELECT 1 FROM web_push WHERE endpoint = ? AND account_id = ?')
    .bind(endpoint.href, account).first()) return json({ ok: true })
  return json({ error: 'subscription refused' }, 409)
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function authorize(key: CryptoKey, origin: string): Promise<string> {
  const encode = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)))
  const claims = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode({ aud: origin, exp: Math.floor(Date.now() / 1000) + 600, sub: 'https://farcooler.com' })}`
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(claims))
  return `${claims}.${base64url(new Uint8Array(signature))}`
}

/// How long the push service keeps a wake-up for a browser it can't reach
/// (ov-1545). One `topic`, so what waits is the newest one, not a pile.
export const holdSeconds = 24 * 60 * 60

/// A push service's words, safe to keep: no address, no key, no token. A
/// service may quote what it was sent, so any address, any long unbroken run,
/// and any piece of 8 or more characters of what we sent goes.
export function scrub(text: string, sent: string[]): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*/gi, '[redacted]')
    .replace(/[A-Za-z0-9_+/=.:~%-]{8,}/g, run => {
      const bare = run.replace(/^[.:=]+|[.:=]+$/g, '')
      return run.length >= 32 || (bare.length >= 8 && sent.some(secret => secret.includes(bare))) ? '[redacted]' : run
    })
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
    .slice(0, 200)
}

/// Keeps a refusal where it can be read afterwards (ov-1556): Workers Logs, and
/// `web_push_refusals` (README, "Refused Web Pushes"). `host` and `reason`
/// must already be free of the subscription's address and of every key. APNs'
/// are kept here too (app-push.ts), under Apple's host.
export interface Refusal { host: string; status: number; reason: string }
export async function refused(env: Env, account: string, { host, status, reason }: Refusal): Promise<void> {
  console.error('web push refused', host, status, reason)
  await env.DB.prepare(`
    INSERT INTO web_push_refusals (account_id, host, status, reason, last_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (account_id, host, status) DO UPDATE SET reason = excluded.reason, count = count + 1, last_at = excluded.last_at
  `).bind(account, host, status, reason, Date.now()).run()
}

/// An error's class, which says what broke and quotes nothing.
export function kind(error: unknown): string {
  return error instanceof Error ? error.name : 'Error'
}

/// What a wake is for, as the push service's `topic`: a pending wake replaces
/// one of its own topic, so an account notice never stands in for a Needs You
/// wake or the other way round. The worker reads notices on every wake.
export type WakeTopic = 'needs-you' | 'account-notice' | 'orchestrator-finished' | 'landed' | 'main-red' | 'resumed' | 'login' | 'approval'

/// How many of the account's browsers a wake was sent to: `taken` by their
/// push service, or `refused` (or unanswered; see `refused` for why).
export interface Woken { taken: number; refused: number }

export async function deliverWebPush(env: Env, account: string, send = fetch, topic: WakeTopic = 'needs-you'): Promise<Woken> {
  const woken = { taken: 0, refused: 0 }
  if (!env.WEB_PUSH_PUBLIC_KEY || !env.WEB_PUSH_PRIVATE_JWK) return woken
  const { results } = await env.DB.prepare('SELECT endpoint FROM web_push WHERE account_id = ?').bind(account).all<{ endpoint: string }>()
  if (!results.length) return woken
  let key: CryptoKey
  try {
    key = await crypto.subtle.importKey('jwk', JSON.parse(env.WEB_PUSH_PRIVATE_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  } catch (error) {
    // The class alone: a parser's message quotes the text it choked on, which
    // here is the private key.
    await refused(env, account, { host: '', status: 0, reason: `The relay couldn’t read its Web Push key (${kind(error)})` })
    return { taken: 0, refused: results.length }
  }
  await Promise.allSettled(results.map(async ({ endpoint }) => {
    const url = endpointOf(endpoint)
    if (!url) return
    woken.refused += 1
    const token = await authorize(key, url.origin)
    const sent = [url.href, token, env.WEB_PUSH_PUBLIC_KEY!, env.WEB_PUSH_PRIVATE_JWK!]
    let response: Response
    try {
      response = await send(url.href, {
        method: 'POST',
        // Not 'error': Workers refuses that value, so every send threw and
        // nothing was ever delivered (ov-1545). 'manual' follows nothing either.
        redirect: 'manual',
        signal: AbortSignal.timeout(3000),
        headers: {
          ttl: String(holdSeconds),
          // Apple refuses `needs-you` as BadWebPushTopic (ov-1607): it seems to
          // decode a topic as base64url, which 9 characters can't be. It gets
          // none, so a waiting wake isn't replaced there; the worker's tag
          // still folds them into one notice on the phone.
          ...url.hostname === 'web.push.apple.com' ? {} : { topic },
          authorization: `vapid t=${token}, k=${env.WEB_PUSH_PUBLIC_KEY}`,
        },
      })
    } catch (error) {
      await refused(env, account, { host: url.hostname, status: 0, reason: scrub(`${kind(error)}: ${error instanceof Error ? error.message : ''}`, sent) })
      return
    }
    if (response.ok) {
      woken.taken += 1
      woken.refused -= 1
      return
    }
    if (response.status === 404 || response.status === 410) {
      await env.DB.prepare('DELETE FROM web_push WHERE account_id = ? AND endpoint = ?').bind(account, endpoint).run()
    }
    const body = await response.text().catch(() => '')
    await refused(env, account, { host: url.hostname, status: response.status, reason: scrub(body || response.statusText, sent) })
  }))
  return woken
}

/// What a runner's notice may wake browsers for, and the fixed words each is
/// shown in: a runner chooses which, never what it says. `sealedOnly`: the
/// words say nothing by themselves, so a phone that can't open it isn't sent one
/// (app-push.ts; a browser's push can't say beforehand whether it will).
/// `each`: every one is kept and shown, never replaced by a newer one.
///
/// The key and member kinds (ov-2130) go by their own routes (key-notice.ts,
/// member-notice.ts). Their words name no runner: that is in what is sealed.
export const WAKES = {
  needs_you: { topic: 'needs-you', title: 'Far Cooler', body: 'Something needs your attention.', sealedOnly: false },
  orchestrator_finished: {
    topic: 'orchestrator-finished',
    title: 'Orchestrator finished',
    body: 'Its turn ended. Open Far Cooler to read it.',
    sealedOnly: false,
  },
  // Sent only sealed (ov-1926), so a browser that can't open one says what it
  // always has.
  landed: { topic: 'landed', title: 'Far Cooler', body: 'Something needs your attention.', sealedOnly: true },
  main_red: { topic: 'main-red', title: 'Far Cooler', body: 'Something needs your attention.', sealedOnly: true },
  // Work a usage limit had stopped is going again (ov-2052).
  resumed: { topic: 'resumed', title: 'Far Cooler', body: 'Something needs your attention.', sealedOnly: true },
  // A new key on a runner. `each`: a second one, which may be the owner's own,
  // must not take the place of one that isn't.
  device_added: {
    topic: 'account-notice',
    title: 'A device was added to one of your runners',
    body: 'If you didn’t add it, remove it on the web: Settings, then Devices.',
    sealedOnly: false,
    each: true,
  },
  session_key_added: {
    topic: 'account-notice',
    title: 'A browser or phone got a 7-day key to a runner',
    body: 'It can connect without a passkey. If that wasn’t you, remove it on the web: Settings, then Devices.',
    sealedOnly: false,
    each: true,
  },
  // To a member of a runner's team, about what is theirs on it.
  login: { topic: 'login', title: 'Your Claude login on a runner stopped working', body: 'Sign in again in Far Cooler.', sealedOnly: false },
  approval: { topic: 'approval', title: 'Approve a change on a runner', body: 'Open Far Cooler to review it.', sealedOnly: false },
} as const satisfies Record<string, { topic: WakeTopic; title: string; body: string; sealedOnly: boolean; each?: true }>
export type Wake = keyof typeof WAKES
/// Whether every notice of `wake` is kept, not only a runner's newest.
export const keepsEach = (wake: Wake): boolean => 'each' in WAKES[wake]
const wakes = Object.keys(WAKES) as Wake[]
/// `some`, as SQL lists them.
const named = (some: Wake[]) => `(${some.map(kind => `'${kind}'`).join(', ')})`
/// The most wake notices `listNotices` hands back: one of each kind for each
/// of this many runners, newest first.
const RUNNERS_MOST = 16
/// The most notices of one `each` kind kept for each runner's token, which can
/// send any number. Per token, so one can't push another runner's out.
const EACH_MOST = 16
/// The most of the relay's own notices `listNotices` hands back.
const OWN_MOST = 16

/// Whether a `/v1/notify` wakes browsers, and for what. The runner says so
/// itself in `web` (ov-1904): `needs` for an item no other notice told of, and
/// `finished` for an orchestrator's turn; and since ov-1926 `landed` and
/// `main_red`, and since ov-2052 `resumed`, which only a sealed summary can explain. The rest are the notices that always
/// did, from a runner of any age: a blocked agent, a decision, a block or a
/// review. `quiet` is a notice that interrupts nobody.
export function wakeFor(
  notice: { status?: unknown; web?: unknown; sealed?: unknown },
  kind: string | undefined,
  event: string | undefined,
  quiet: boolean,
): Wake | null {
  if (quiet) return null
  if (notice.web === 'finished') return 'orchestrator_finished'
  if (notice.web === 'landed' || notice.web === 'main_red' || notice.web === 'resumed') return sealedOf(notice.sealed) ? notice.web : null
  const needs = notice.web === 'needs' || kind === 'decision'
    || (kind === 'task' && (event === 'decision' || event === 'blocked' || event === 'review'))
    || (kind === undefined && notice.status === 'blocked')
  return needs ? 'needs_you' : null
}

/// The most browsers a wake is sealed to (crates/daemon `notice_seal::MOST`).
const SEALED_MOST = 8
/// A session key's fingerprint, as `ssh-keygen -l` writes a P-256 key's.
export const SEALED_KEY = /^SHA256:[A-Za-z0-9+/]{43}$/
/// base64url of an ephemeral point, a nonce, at least a tag, and at most a
/// 2 KiB summary.
const SEALED_TEXT = /^[A-Za-z0-9_-]{124,2900}$/

/// A runner's `sealed` (ov-1926) as the relay keeps it: a JSON list of at most
/// eight `{k, c}`, a browser's session key fingerprint and ciphertext only
/// that browser's notice key opens. Anything else in it is dropped; nothing
/// left is `null`, a wake shown in the relay's words.
export function sealedOf(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null
  const kept = raw
    .filter((s): s is { k: string; c: string } => typeof s?.k === 'string' && SEALED_KEY.test(s.k) && typeof s.c === 'string' && SEALED_TEXT.test(s.c))
    .slice(0, SEALED_MOST)
    .map(({ k, c }) => ({ k, c }))
  return kept.length ? JSON.stringify(kept) : null
}

/// Wake the account's browsers for `wake`. What it was for is kept as a notice
/// first, because the wake itself carries nothing and the worker must not call
/// a finished turn something that needs you. Only the newest of each is kept
/// per runner, so a phone that was off all day hears of one, not a pile; and
/// `listNotices` counts these apart from the others, so however many runners
/// keep one they never crowd a connect notice out. `null` from a relay with no
/// key, which can wake nobody: not the same as nobody having asked.
///
/// `sealed` is what `sealedOf` kept of the runner's, and `source` the runner it
/// came from: the newest of each kind is kept per runner, so one runner's wake
/// doesn't take another's summary away. A runner is its install
/// (`daemons.install_id`), never its token, so one paired again replaces its
/// own. `null` is a runner too old to name its install, which seals nothing:
/// all of those share one notice of each kind.
export async function wakeBrowsers(env: Env, account: string, wake: Wake, send = fetch, sealed: string | null = null, source: string | null = null): Promise<Woken | null> {
  if (!env.WEB_PUSH_PUBLIC_KEY || !env.WEB_PUSH_PRIVATE_JWK) return null
  const { topic, title, body } = WAKES[wake]
  const each = keepsEach(wake)
  await env.DB.batch([
    each
      ? env.DB.prepare(`
          DELETE FROM account_notices WHERE account_id = ?1 AND kind = ?2 AND source IS ?3
            AND id NOT IN (SELECT id FROM account_notices WHERE account_id = ?1 AND kind = ?2 AND source IS ?3 ORDER BY created_at DESC LIMIT ${EACH_MOST - 1})
        `).bind(account, wake, source)
      : env.DB.prepare('DELETE FROM account_notices WHERE account_id = ? AND kind = ? AND (source IS ? OR source IS NULL)').bind(account, wake, source),
    env.DB.prepare(`
      INSERT INTO account_notices (id, account_id, kind, title, body, created_at, sealed, source)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE EXISTS (SELECT 1 FROM web_push WHERE account_id = ?2)
    `).bind(crypto.randomUUID(), account, wake, title, body, Date.now(), sealed, source),
  ])
  return await deliverWebPush(env, account, send, topic)
}

/// A runner's needs-you count went down (`was` to `now`): something it sealed
/// a summary of was handled, so that summary goes. Kept, the worker would put
/// the handled item back on the lock screen beside the next runner's wake. Its
/// next wake brings a fresh one; until then its other items go unnamed, which
/// is better than naming one already done. `was` is `null` on a token's first
/// count: a runner paired again may have handled something in between, so that
/// goes the same way.
export async function forgetNeeds(env: Env, account: string, source: string | null, was: number | null, now: number): Promise<void> {
  if (now > 0 && was !== null && now >= was) return
  await forget(env, account, 'needs_you', source)
  // The count is the whole runner's, so what went may be a member's, whose
  // summary is under their own account. `source` names one runner of one owner's.
  if (source !== null) await env.DB.prepare("DELETE FROM account_notices WHERE kind = 'needs_you' AND source = ?").bind(source).run()
}

/// The runner `source`'s notice of `wake` is over: a browser that wakes later
/// doesn't hear of it. Main is green again (`web: "main_green"`), say.
export async function forget(env: Env, account: string, wake: Wake, source: string | null): Promise<void> {
  await env.DB.prepare('DELETE FROM account_notices WHERE account_id = ? AND kind = ? AND source IS ?')
    .bind(account, wake, source).run()
}

/// Drop `account`'s notices from runners it no longer has: to run after a
/// token row is deleted or moved to another account. Such a runner can never
/// say that what it sealed was handled. One with another token left on the
/// account is still the account's, and keeps its own; so does one of a team
/// the account is in, which tells it of what is theirs (member-notice.ts). An
/// `each` notice stays: whoever added a key can't take its notice back by
/// removing the runner's pairing.
export function forgetGoneRunners(env: Env, account: string): D1PreparedStatement {
  return env.DB.prepare(`
    DELETE FROM account_notices WHERE account_id = ?1 AND source IS NOT NULL AND kind NOT IN ${named(wakes.filter(keepsEach))}
      AND source NOT IN (SELECT install_id FROM daemons WHERE account_id = ?1 AND install_id IS NOT NULL)
      AND source NOT IN (SELECT d.install_id FROM memberships m JOIN runners n ON n.team_id = m.team_id JOIN daemons d ON d.id = n.daemon_id
                         WHERE m.account_id = ?1 AND d.install_id IS NOT NULL)
  `).bind(account)
}

/// How long the relay keeps an account notice for a browser to read: as long
/// as a push service holds its wake-up.
export const NOTICE_HOLD_MS = holdSeconds * 1000

/// Keep `notice` for the account's browsers and wake each of them. The text
/// is the relay's, chosen by the caller from its own records; a browser
/// reads it back with `listNotices` and shows it as it is.
export async function tellBrowsers(
  env: Env,
  account: string,
  kind: string,
  notice: { title: string; subtitle: string },
  send = fetch,
): Promise<void> {
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM account_notices WHERE created_at <= ?').bind(now - NOTICE_HOLD_MS),
    env.DB.prepare('INSERT INTO account_notices (id, account_id, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), account, kind, notice.title, notice.subtitle, now),
  ])
  await deliverWebPush(env, account, send, 'account-notice')
}

/// `/v1/account/notices`: the session's account's notices from the last day,
/// newest first, for the service worker to show on a wake. Its own account's
/// only, and no words a runner or a page wrote in the clear: a runner's are
/// `sealed`, for the browser to open.
export async function listNotices(request: Request, env: Env): Promise<Response> {
  const account = await requireAccount(request, env)
  if (account instanceof Response) return account
  // The relay's own notices, the wakes, and new keys, each with a limit of its
  // own: with one, a few runners' wakes would leave no room for a runner that
  // just connected, or for a key.
  const [each, newest] = [wakes.filter(keepsEach), wakes.filter(kind => !keepsEach(kind))]
  const since = Date.now() - NOTICE_HOLD_MS
  const read = (which: string, most: number) => env.DB.prepare(
    `SELECT id, kind, title, body, sealed, created_at AS createdAt FROM account_notices WHERE account_id = ? AND created_at > ? AND kind ${which} ORDER BY created_at DESC LIMIT ${most}`,
  ).bind(account, since)
  const read3 = await env.DB.batch<{ sealed: string | null; createdAt: number } & Record<string, unknown>>([
    read(`NOT IN ${named(wakes)}`, OWN_MOST), read(`IN ${named(newest)}`, newest.length * RUNNERS_MOST), read(`IN ${named(each)}`, each.length * EACH_MOST * RUNNERS_MOST),
  ])
  const results = read3.flatMap(r => r.results).sort((a, b) => b.createdAt - a.createdAt)
  return json({ notices: results.map(({ sealed, ...notice }) => (sealed ? { ...notice, sealed: JSON.parse(sealed) } : notice)) })
}
