/// Sign out everywhere (ov-564): end every session an account has.
///
/// Why it exists: a stolen session can register a device, and signing in is a
/// device's whole standing on the account (ov-1601). Removing the impostor's
/// device doesn't end its session, so it can register again. This is the one
/// thing that does.
///
/// Two halves, because a session is two things:
///
/// - **Access tokens** are signed JWTs this relay checks without calling
///   WorkOS, so revoking upstream leaves every copy working until it expires.
///   Stamping `accounts.sessions_revoked_at` is what stops them, at once, on
///   every route that needs a session (`requireSession`).
/// - **Refresh tokens** are opaque to the relay and live at WorkOS, so only
///   WorkOS can end them: this lists the user's sessions there and revokes
///   each. The stamp is written first and the audit line with it, so a WorkOS
///   outage still ends every access token and leaves a record. The answer
///   then says `complete: false`, and asking again retries the WorkOS half.
///
/// Not ended: a runner's daemon token. That is a pairing the person made, not
/// a session, and `daemons/revoke` removes it.

import { audit } from './directory/common'
import { pushToApps } from './app-push'
import { forgetInstall, shownLabel } from './directory/notices'
import { json, type Env } from './index'
import { requireSession } from './session'
import { recheckSignaling, runnersOfAccount } from './signal'
import type { Session } from './workos'

/// WorkOS lists 100 at most per page. Five pages is more sessions than a
/// person has; past it the answer says `complete: false` rather than looping.
const PAGE = 100
const MAX_PAGES = 5

export async function signOutEverywhere(request: Request, env: Env): Promise<Response> {
  const session = await requireSession(request, env)
  if (session instanceof Response) return session

  // This install's push row goes first, so the notice below reaches the other
  // apps and not the one that is signing out.
  let body: { pushToken?: unknown } = {}
  try {
    const parsed = await request.json()
    if (parsed && typeof parsed === 'object') body = parsed as { pushToken?: unknown }
  } catch {
    // No body is fine: it only carries the optional push token.
  }
  return await endEverySession(env, session, body.pushToken)
}

/// `signOutEverywhere` once the request is read. Also the web app's Sign Out
/// Everywhere, after its passkey check (`account-web.ts`, ov-1549), which
/// has no push token to forget first.
export async function endEverySession(env: Env, session: Session, pushToken: unknown): Promise<Response> {
  const account = session.userId
  // This account's alone: the token isn't proof of anyone else's row (ov-2150).
  await forgetInstall(env, pushToken, account)

  // The window the runner list covers: since the last time the person did
  // this, or the last 30 days when they never have.
  const before = await env.DB.prepare(`SELECT sessions_revoked_at FROM accounts WHERE id = ?`)
    .bind(account)
    .first<{ sessions_revoked_at: number | null }>()

  const stamped = Date.now()
  await env.DB.batch([
    stampStatement(env, account, stamped),
    audit(env, { team: null, actor: account, action: 'sessions.revoked_all' }),
  ])

  const ended = await endAtWorkOS(env, account, session.sessionId)

  // Every session WorkOS listed counts as seen at the stamp, so a refresh of
  // one this relay never heard from still carries a `sid` first seen at or
  // before it. Then the stamp moves to now: a session first seen while the
  // WorkOS calls ran is refused too.
  const seen = [...ended.ids].map(sid =>
    env.DB.prepare(
      `INSERT INTO sessions_seen (sid, account_id, first_seen) VALUES (?, ?, ?)
       ON CONFLICT (account_id, sid) DO UPDATE SET first_seen = MIN(first_seen, excluded.first_seen)`,
    ).bind(sid, account, stamped),
  )
  await env.DB.batch([...seen, stampStatement(env, account, Date.now())])

  const runners = await pairedSince(env, account, before?.sessions_revoked_at ?? stamped - RECENT_MS)

  // The iPhones are told first (a browser reads its notices with the session
  // that just ended, so it can't be), and then every push, pulse and Live Activity
  // credential for the account goes: a pulse token or push row from before the
  // stamp would otherwise go on reading the account's runners and fleet. The
  // apps register again when the person signs in.
  await pushToApps(env, account, SIGNED_OUT).catch(() => null)
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM devices WHERE account_id = ?`).bind(account),
    env.DB.prepare(`DELETE FROM live_activities WHERE account_id = ?`).bind(account),
    env.DB.prepare(`DELETE FROM install_cards WHERE account_id = ?`).bind(account),
    env.DB.prepare(`DELETE FROM web_push WHERE account_id = ?`).bind(account),
    env.DB.prepare(`DELETE FROM app_push WHERE account_id = ?`).bind(account),
  ])
  // And every signaling session a device of the account opened before the
  // stamp ends now, not when it times out (ov-1549): `recheck` refuses a
  // session opened at or before `sessions_revoked_at`.
  await recheckSignaling(env, await runnersOfAccount(env, account))
  return json({ ok: true, complete: ended.complete, ended: ended.count, runners })
}

/// Raise the stamp to `at`, never lower it.
function stampStatement(env: Env, account: string, at: number): D1PreparedStatement {
  return env.DB.prepare(`UPDATE accounts SET sessions_revoked_at = MAX(COALESCE(sessions_revoked_at, 0), ?) WHERE id = ?`).bind(at, account)
}

/// A runner pairing made recently enough that a stolen session may have made
/// it. Pairings aren't sessions and stay; the person decides.
export interface PairedRunner {
  id: string
  label: string
  pairedAt: number
}

const RECENT_MS = 30 * 24 * 60 * 60 * 1000

async function pairedSince(env: Env, account: string, since: number): Promise<PairedRunner[]> {
  const rows = await env.DB.prepare(
    `SELECT id, label, created_at FROM daemons WHERE account_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 20`,
  )
    .bind(account, since)
    .all<{ id: string; label: string; created_at: number }>()
  return (rows.results ?? []).map(r => ({ id: r.id, label: shownLabel(r.label), pairedAt: r.created_at }))
}

/// What the account's iPhones are told, through Apple: fixed words, and no
/// runner's name. The answer above lists the runners.
const SIGNED_OUT = {
  kind: 'signed_out',
  title: 'You were signed out everywhere',
  body: 'Every session on your Far Cooler account ended. If that wasn’t you, sign in again and check your devices and runners.',
}

/// Revoke each of the user's WorkOS sessions, and the caller's own by its
/// `sid` in case the list misses it. Never throws and never quotes a reply:
/// WorkOS's errors can echo what was sent.
async function endAtWorkOS(env: Env, user: string, own?: string): Promise<{ complete: boolean; count: number; ids: Set<string> }> {
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${env.WORKOS_API_KEY}` }
  const ids = new Set<string>(own ? [own] : [])
  let complete = true

  let after: string | null = null
  for (let page = 0; ; page++) {
    if (page === MAX_PAGES) {
      complete = false
      break
    }
    try {
      const query = `limit=${PAGE}&order=desc${after ? `&after=${encodeURIComponent(after)}` : ''}`
      const response = await fetch(
        `https://api.workos.com/user_management/users/${encodeURIComponent(user)}/sessions?${query}`,
        { headers },
      )
      if (!response.ok) {
        complete = false
        break
      }
      const list = await response.json<{ data?: { id?: unknown; status?: unknown }[]; list_metadata?: { after?: unknown } }>()
      for (const item of list.data ?? []) {
        if (typeof item.id === 'string' && item.status !== 'revoked') ids.add(item.id)
      }
      const next = list.list_metadata?.after
      if (typeof next !== 'string' || !next) break
      after = next
    } catch {
      complete = false
      break
    }
  }

  let count = 0
  for (const id of ids) {
    try {
      const response = await fetch('https://api.workos.com/user_management/sessions/revoke', {
        method: 'POST',
        headers,
        body: JSON.stringify({ session_id: id }),
      })
      if (response.ok) count += 1
      else complete = false
    } catch {
      complete = false
    }
  }
  return { complete, count, ids }
}

/// End the WorkOS session a refresh token belongs to (ov-567).
///
/// WorkOS ends a session by its id, the `sid` claim of the access token, and a
/// refresh token is not that id (sending it ended nothing). The relay can't
/// read a `sid` out of a refresh token, so it trades it for an access token,
/// which has one, and revokes that session the way `signOutEverywhere` does.
/// The trade rotates the refresh token, and the session is ending anyway.
/// Possession of the refresh token is the authority, as at `logout`. Answers
/// the account it was for, which the trade proves, or null. Never throws and
/// never quotes a reply: a token that no longer works has no session left to end.
export async function endSessionOf(env: Env, refreshToken: string): Promise<string | null> {
  let account: string | null = null
  try {
    const traded = await fetch('https://api.workos.com/user_management/authenticate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: env.WORKOS_CLIENT_ID,
        client_secret: env.WORKOS_API_KEY,
      }),
    })
    if (!traded.ok) return null
    const issued = await traded.json<{ access_token?: unknown }>()
    if (typeof issued.access_token !== 'string') return null
    // Read, not verified: WorkOS handed it over TLS in answer to this call, it
    // grants nothing to the caller, and only its `sid` and `sub` are used.
    const claims = JSON.parse(atob(issued.access_token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/'))) as { sid?: unknown; sub?: unknown }
    if (typeof claims.sub === 'string' && claims.sub) account = claims.sub
    if (typeof claims.sid !== 'string' || !claims.sid) return account
    await fetch('https://api.workos.com/user_management/sessions/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.WORKOS_API_KEY}` },
      body: JSON.stringify({ session_id: claims.sid }),
    })
  } catch {
    // The device clears its copy either way.
  }
  return account
}
