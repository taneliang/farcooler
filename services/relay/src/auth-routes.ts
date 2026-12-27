/// Signing in: the WorkOS code exchange, refresh and logout routes (`/v1/auth/*`).
///
/// Split out of `index.ts` by route group (ov-1995); `index.ts` still owns the
/// route table and what the other groups share.

import { record } from './analytics'
import { forgetInstall, installHash } from './directory/notices'
import { endSessionOf } from './signout'
import { sha256, json, type Env } from './index'


// MARK: - Signing in

/// Trade an authorization code for a session.
///
/// PKCE, so the code is worthless to anything that did not start the sign-in:
/// the app invented a verifier, sent only its hash to WorkOS, and proves
/// possession here. That matters because the redirect comes back through a
/// custom URL scheme, which any app on the device can claim.
export async function exchangeCode(request: Request, env: Env): Promise<Response> {
  const body = await request.json<{ code: string; verifier: string }>()
  if (!body.code || !body.verifier) return json({ error: 'code' }, 400)

  return await workosToken(env, 'session.signin', {
    grant_type: 'authorization_code',
    code: body.code,
    code_verifier: body.verifier,
  })
}

/// Trade a refresh token for a fresh session.
///
/// Kept server-side for the same reason as the exchange: WorkOS wants the API
/// key on this call too, and an app that could refresh on its own would be an
/// app carrying that key.
export async function refreshSession(request: Request, env: Env): Promise<Response> {
  const body = await request.json<{ refreshToken: string }>()
  if (!body.refreshToken) return json({ error: 'refreshToken' }, 400)

  return await workosToken(env, 'session.refresh', {
    grant_type: 'refresh_token',
    refresh_token: body.refreshToken,
  })
}

/// End a session at WorkOS, not merely on the device.
///
/// Clearing tokens locally left the refresh token valid upstream until natural
/// expiry, so anyone who had lifted it kept minting sessions after the user
/// believed they had signed out. Unauthenticated on purpose: possession of the
/// refresh token IS the authorization, and requiring a valid access token would
/// mean the one case that most needs to work — a session already going wrong —
/// is the one that cannot.
///
/// **And the device's pulse token, when the phone sends it** (ov-71). The phone
/// deletes its own copy at sign-out, but it has handed one to the watch, and
/// WatchConnectivity holds the last context it delivered; forgetting the hash
/// here is what makes every copy read nothing. Possession of the token is the
/// authority, as it is for the refresh token.
///
/// **A push token alone deletes nothing** (ov-2150): see `forgetInstall`. The
/// app sends it with the refresh token, which says whose rows may go, and with
/// its install secret, which does when WorkOS can't be asked.
export async function logout(request: Request, env: Env): Promise<Response> {
  const body = await request.json<{ refreshToken?: unknown; pulseToken?: unknown; pushToken?: unknown; installSecret?: unknown }>()
  // In the shape a phone makes one, as registration requires; anything else
  // is no token.
  const pulseToken = typeof body.pulseToken === 'string' && /^[0-9a-f]{64}$/.test(body.pulseToken)
    ? body.pulseToken
    : null
  if (pulseToken) {
    await env.DB.prepare(`UPDATE devices SET pulse_hash = NULL WHERE pulse_hash = ?`)
      .bind(await sha256(pulseToken))
      .run()
  }
  const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken : ''
  // Ending the session is also what says whose it was.
  const account = refreshToken ? await endSessionOf(env, refreshToken) : null
  // And this install's push row (ov-550 review L1).
  await forgetInstall(env, body.pushToken, account, body.installSecret)
  if (!refreshToken && !pulseToken && !(typeof body.pushToken === 'string' && body.pushToken && await installHash(body.installSecret))) {
    return json({ error: 'refreshToken' }, 400)
  }

  // Always ok. The device is clearing its copy either way, and an error here
  // would only teach the app to leave a credential in place when the server is
  // having a bad day.
  return json({ ok: true })
}

/// The one call that needs the API key, in the one place that has it.
///
/// What an app is told (ov-574), because it decides between "your sign-in
/// ended" and "try again":
/// - 401 only when WorkOS refused the grant (a 4xx such as `invalid_grant`),
///   with WorkOS's status in `status`, which Android reads;
/// - 429 when WorkOS asked for time, with its `Retry-After` when it sent a
///   plain number of seconds;
/// - 502 when WorkOS could not be reached or answered 5xx or 408.
async function workosToken(
  env: Env,
  event: 'session.signin' | 'session.refresh',
  fields: Record<string, string>,
): Promise<Response> {
  let response: Response
  try {
    response = await fetch('https://api.workos.com/user_management/authenticate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...fields,
        client_id: env.WORKOS_CLIENT_ID,
        client_secret: env.WORKOS_API_KEY,
      }),
    })
  } catch {
    // Not the error: its message can carry the request. The kind is enough.
    console.error('workos authenticate unreachable')
    return json({ error: 'upstream' }, 502)
  }

  if (!response.ok) {
    // The STATUS and WorkOS's own error code, never the body. A 4xx body for a
    // failed `refresh_token` or `authorization_code` grant can echo the
    // submitted credential straight back, and Cloudflare's logs are a lower
    // trust boundary than the secret store the API key lives in. The top-level
    // handler already refuses to log error text for exactly this reason; this
    // path used to contradict it.
    const code = await response
      .json<{ error?: string }>()
      .then(body => body.error ?? 'unknown')
      .catch(() => 'unparseable')
    console.error('workos authenticate failed', response.status, code)
    if (response.status === 429) {
      const wait = response.headers.get('retry-after')?.trim() ?? ''
      // Seconds only, and only a sane number: the header is WorkOS's text, and
      // this response goes to whoever asked.
      const headers = /^\d{1,6}$/.test(wait) ? { 'retry-after': wait } : undefined
      return json({ error: 'rate', status: 429 }, 429, headers)
    }
    if (response.status >= 500 || response.status === 408) {
      return json({ error: 'upstream', status: response.status }, 502)
    }
    return json({ error: 'auth', status: response.status }, 401)
  }

  const session = await response.json<{
    access_token: string
    refresh_token: string
    user?: { id?: string; email?: string; email_verified?: boolean }
  }>()

  // Create the account here as well as in `requireAccount`, so a person who
  // signs in and never registers a device still exists — that is the marketing
  // and billing record, and it should not depend on a push permission prompt.
  //
  // `verified_email` (0021) is the one email a domain-limited invite trusts:
  // WorkOS's own user record says it was verified. Set or cleared on every
  // sign-in and refresh, so an email that stops being verified stops counting.
  if (session.user?.id) {
    const verified = session.user.email_verified === true && typeof session.user.email === 'string'
      ? session.user.email.toLowerCase()
      : null
    await env.DB.prepare(
      `INSERT INTO accounts (id, created_at, email, verified_email) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET email = COALESCE(excluded.email, accounts.email),
                                      verified_email = excluded.verified_email`,
    )
      .bind(session.user.id, Date.now(), session.user.email ?? null, verified)
      .run()
    await record(env.METRICS, env.ANALYTICS_SALT, event, session.user.id)
  }

  return json({
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    userId: session.user?.id ?? '',
    email: session.user?.email ?? '',
  })
}
