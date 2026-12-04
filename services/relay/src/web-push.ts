/// Web Push sends an empty wake-up message, so no runner identity or question
/// leaves for the push provider. On a wake the service worker asks
/// `/v1/account/notices` for the relay's own notices to the account (a runner
/// connected, ov-1612) and shows each it hasn't shown, in the relay's words;
/// with none, it shows the generic Needs You line.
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
const holdSeconds = 24 * 60 * 60

/// A push service's words, safe to keep: no address, no key, no token. A
/// service may quote what it was sent, so any address, any long unbroken run,
/// and any piece of 8 or more characters of what we sent goes.
function scrub(text: string, sent: string[]): string {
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
/// must already be free of the subscription's address and of every key.
async function refused(env: Env, account: string, host: string, status: number, reason: string): Promise<void> {
  console.error('web push refused', host, status, reason)
  await env.DB.prepare(`
    INSERT INTO web_push_refusals (account_id, host, status, reason, last_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (account_id, host, status) DO UPDATE SET reason = excluded.reason, count = count + 1, last_at = excluded.last_at
  `).bind(account, host, status, reason, Date.now()).run()
}

/// An error's class, which says what broke and quotes nothing.
function kind(error: unknown): string {
  return error instanceof Error ? error.name : 'Error'
}

/// What a wake is for, as the push service's `topic`: a pending wake replaces
/// one of its own topic, so an account notice never stands in for a Needs You
/// wake or the other way round. The worker reads notices on every wake.
export type WakeTopic = 'needs-you' | 'account-notice'

export async function deliverWebPush(env: Env, account: string, send = fetch, topic: WakeTopic = 'needs-you'): Promise<void> {
  if (!env.WEB_PUSH_PUBLIC_KEY || !env.WEB_PUSH_PRIVATE_JWK) return
  const { results } = await env.DB.prepare('SELECT endpoint FROM web_push WHERE account_id = ?').bind(account).all<{ endpoint: string }>()
  if (!results.length) return
  let key: CryptoKey
  try {
    key = await crypto.subtle.importKey('jwk', JSON.parse(env.WEB_PUSH_PRIVATE_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  } catch (error) {
    // The class alone: a parser's message quotes the text it choked on, which
    // here is the private key.
    await refused(env, account, '', 0, `The relay couldn’t read its Web Push key (${kind(error)})`)
    return
  }
  await Promise.allSettled(results.map(async ({ endpoint }) => {
    const url = endpointOf(endpoint)
    if (!url) return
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
      await refused(env, account, url.hostname, 0, scrub(`${kind(error)}: ${error instanceof Error ? error.message : ''}`, sent))
      return
    }
    if (response.ok) return
    if (response.status === 404 || response.status === 410) {
      await env.DB.prepare('DELETE FROM web_push WHERE account_id = ? AND endpoint = ?').bind(account, endpoint).run()
    }
    const body = await response.text().catch(() => '')
    await refused(env, account, url.hostname, response.status, scrub(body || response.statusText, sent))
  }))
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
/// only, and nothing a runner or a page wrote.
export async function listNotices(request: Request, env: Env): Promise<Response> {
  const account = await requireAccount(request, env)
  if (account instanceof Response) return account
  const { results } = await env.DB.prepare(
    'SELECT id, kind, title, body, created_at AS createdAt FROM account_notices WHERE account_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 5',
  ).bind(account, Date.now() - NOTICE_HOLD_MS).all()
  return json({ notices: results })
}
