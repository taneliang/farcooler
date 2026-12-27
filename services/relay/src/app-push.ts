/// The iPhone app's pushes (ov-2075): the notices a browser is woken for
/// (web-push.ts), through APNs.
///
/// - **The relay can't read them.** Each push says the relay's own fixed words
///   and carries what the runner sealed to this phone alone (crates/daemon
///   `push::notice_seal`), as it came. The app's notification extension opens
///   it on the phone and puts the real words in place of the fixed ones
///   (services/native modules/fc-device/notify/). Neither this relay nor Apple holds a
///   key. No name, place or word of a runner's is sent in the clear: every
///   `title` and `body` here is the relay's own (`WAKES`, `CONNECTED`, `tellAll`).
/// - **The ciphertext is in the push,** where a browser's worker comes back for
///   it. An extension has seconds and no sign-in, and giving it one would put
///   the account's token within reach of every push.
/// - **What a phone can't open** it hears of in the fixed words, or not at all
///   when they would say nothing (`WAKES[…].sealedOnly`).
/// - **A runner's newest notice of what needs you replaces its last** on the
///   lock screen (`apns-collapse-id`). Each landing stays its own; the phone
///   groups them.

import { json, type Env } from './index'
import { readLimited } from './heartbeat-body'
import { installHash } from './directory/notices'
import { apnsHost, apnsToken, isEnvironment, type Environment } from './push'
import { requireAccount } from './session'
import { type Refusal, type Wake, type Woken, SEALED_KEY, WAKES, holdSeconds, keepsEach, kind as kindOf, refused, scrub, tellBrowsers, wakeBrowsers } from './web-push'

/// A device token as the app writes one. Apple's are 32 bytes today and may grow.
const TOKEN = /^[0-9a-f]{64,200}$/
/// The most installs an account keeps, and the most runners a phone names.
const MOST = 16
/// Apple's limit for an alert's payload, in bytes.
const PAYLOAD_MAX = 4096

const ready = (env: Env): boolean => Boolean(env.APNS_KEY_P8 && env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_TOPIC)

/// `/v1/account/apns/add` and `/remove`: where this account's app is reached,
/// and the session keys it holds. Sent again at each launch and whenever
/// those keys change, with the install's secret. A token signed in to another
/// account moves here only with the secret its row keeps (ov-2150), since the
/// token alone isn't proof: a phone signed out while offline shows it, and must
/// not go on hearing the last account's.
export async function configureAppPush(request: Request, env: Env, action: string): Promise<Response> {
  const account = await requireAccount(request, env)
  if (account instanceof Response) return account
  const text = await readLimited(request, 4096)
  let body: { token?: unknown; environment?: unknown; keys?: unknown; installSecret?: unknown } | null
  try { body = text ? JSON.parse(text) : null } catch { body = null }
  const token = body?.token
  if (typeof token !== 'string' || !TOKEN.test(token)) return json({ error: 'token' }, 400)
  if (action === 'remove') {
    await env.DB.prepare('DELETE FROM app_push WHERE account_id = ? AND token = ?').bind(account, token).run()
    return json({ ok: true })
  }
  const { environment, keys } = body!
  if (!isEnvironment(environment)) return json({ error: 'environment' }, 400)
  if (!Array.isArray(keys) || keys.length > MOST || !keys.every(k => typeof k === 'string' && SEALED_KEY.test(k))) return json({ error: 'keys' }, 400)
  if (!ready(env)) return json({ error: 'unavailable' }, 503)
  const secret = await installHash(body!.installSecret)
  const kept = await env.DB.prepare(`
    INSERT INTO app_push (token, account_id, environment, keys, updated_at, secret_hash)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT COUNT(*) FROM app_push WHERE account_id = ?2 AND token != ?1) < ${MOST}
    ON CONFLICT (token) DO UPDATE SET account_id = excluded.account_id, environment = excluded.environment, keys = excluded.keys, updated_at = excluded.updated_at, secret_hash = COALESCE(excluded.secret_hash, app_push.secret_hash)
    WHERE app_push.account_id = excluded.account_id OR app_push.secret_hash = excluded.secret_hash
  `).bind(token, account, environment, JSON.stringify(keys), Date.now(), secret).run()
  if (!kept.meta.changes) {
    const theirs = await env.DB.prepare('SELECT 1 FROM app_push WHERE token = ? AND account_id != ? AND (secret_hash IS NULL OR secret_hash IS NOT ?)')
      .bind(token, account, secret).first()
    return json({ error: theirs ? 'taken' : 'full' }, 409)
  }
  // The retired app had this bundle ID. A row it left for this phone under this account is done with.
  await env.DB.prepare("DELETE FROM devices WHERE platform = 'apns' AND lower(push_token) = ? AND account_id = ?").bind(token, account).run()
  return json({ ok: true })
}

/// One notice for the account's phones. `title` and `body` are the relay's.
interface Notice {
  kind: string
  title: string
  body: string
  /// What `sealedOf` kept of the runner's, and the runner it came from (`daemons.install_id`, a hash).
  sealed?: string | null
  source?: string | null
  /// Not worth sending to a phone that can't open it.
  sealedOnly?: boolean
  /// A newer one takes its place on the lock screen.
  replaces?: boolean
}

/// A runner joined the account (`tellConnected`). A browser is told its name and
/// where it connected from, which it fetches from the relay itself. Here they
/// would pass through Apple in the clear, so the phone hears only that it happened.
export const CONNECTED: Notice = {
  kind: 'runner_connected',
  title: 'A runner was connected to your account',
  body: 'If that wasn’t you, open Far Cooler and remove it.',
}

export async function pushToApps(env: Env, account: string, notice: Notice, send = fetch): Promise<Woken> {
  const woken = { taken: 0, refused: 0 }
  if (!ready(env)) return woken
  const { results } = await env.DB.prepare('SELECT token, environment, keys FROM app_push WHERE account_id = ?')
    .bind(account).all<{ token: string; environment: Environment; keys: string }>()
  const sealed: { k: string; c: string }[] = notice.sealed ? JSON.parse(notice.sealed) : []
  const pushes = results.flatMap(({ token, environment, keys }) => {
    const held: string[] = JSON.parse(keys)
    const mine = sealed.find(s => held.includes(s.k))
    return mine || !notice.sealedOnly ? [{ token, environment, body: payloadOf(notice, mine) }] : []
  })
  if (!pushes.length) return woken
  const tell = (what: Refusal) => refused(env, account, what)
  let jwt: string
  try {
    jwt = await apnsToken(env)
  } catch (error) {
    // The class alone, as for the Web Push key: a message may quote the key.
    await tell({ host: 'api.push.apple.com', status: 0, reason: `The relay couldn’t read its APNs key (${kindOf(error)})` })
    return { taken: 0, refused: pushes.length }
  }
  await Promise.allSettled(pushes.map(async ({ token, environment, body }) => {
    const host = apnsHost(environment)
    woken.refused += 1
    let response: Response
    try {
      response = await send(`https://${host}/3/device/${token}`, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(3000),
        headers: {
          authorization: `bearer ${jwt}`,
          'apns-topic': env.APNS_TOPIC,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-expiration': String(Math.floor(Date.now() / 1000) + holdSeconds),
          ...notice.replaces ? { 'apns-collapse-id': `${notice.kind}:${(notice.source ?? '').slice(0, 32)}` } : {},
        },
        body,
      })
    } catch (error) {
      await tell({ host, status: 0, reason: scrub(`${kindOf(error)}: ${error instanceof Error ? error.message : ''}`, [token, jwt]) })
      return
    }
    if (response.ok) {
      woken.taken += 1
      woken.refused -= 1
      return
    }
    const said = await response.text().catch(() => '')
    // The app was deleted, or the token was never this service's: it registers again when it next opens.
    if (response.status === 410 || /"BadDeviceToken"/.test(said)) {
      await env.DB.prepare('DELETE FROM app_push WHERE account_id = ? AND token = ?').bind(account, token).run()
    }
    await tell({ host, status: response.status, reason: scrub(said || response.statusText, [token, jwt]) })
  }))
  return woken
}

/// `mutable-content` is what hands a push to the app's extension, so only one with something to open has it.
function payloadOf({ kind, title, body }: Notice, mine?: { k: string; c: string }): string {
  const write = (fc?: object) => JSON.stringify({
    aps: { alert: { title, body }, sound: 'default', 'thread-id': kind, ...fc ? { 'mutable-content': 1 } : {} },
    ...fc ? { fc } : {},
  })
  const whole = mine && write({ kind, k: mine.k, c: mine.c })
  return whole && new TextEncoder().encode(whole).length <= PAYLOAD_MAX ? whole : write()
}

/// Tell each of the account's browsers and iPhones one of the relay's own
/// notices, in the same fixed words (ov-2130). They pass through Apple in the
/// clear, so `notice` names nothing: no device, no label, no place.
export async function tellAll(env: Env, account: string, kind: string, { title, subtitle }: { title: string; subtitle: string }): Promise<void> {
  await Promise.allSettled([tellBrowsers(env, account, kind, { title, subtitle }), pushToApps(env, account, { kind, title, body: subtitle })])
}

/// Wake everything of `account`'s for `wake`: each browser (`wakeBrowsers`) and
/// each iPhone. Together, so neither waits on the other's push service or
/// fails with it. `null` where there is nothing to say: a relay with no Web
/// Push key, and no iPhone it sent to.
export async function wakeAccount(env: Env, account: string, wake: Wake, sealed: string | null, source: string | null, send = fetch): Promise<Woken | null> {
  const { title, body, sealedOnly } = WAKES[wake]
  const [web, app] = await Promise.all([
    wakeBrowsers(env, account, wake, send, sealed, source).catch(() => null),
    ready(env) ? pushToApps(env, account, { kind: wake, title, body, sealed, source, sealedOnly, replaces: wake !== 'landed' && !keepsEach(wake) }, send).catch(() => null) : null,
  ])
  if (!app || !(app.taken + app.refused)) return web
  return { taken: (web?.taken ?? 0) + app.taken, refused: (web?.refused ?? 0) + app.refused }
}
