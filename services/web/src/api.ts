/// `/api/relay/<route>`: the page's only way to the relay.
///
/// The browser never holds a WorkOS token. It posts here, and the Worker calls
/// the relay with the bearer from the HttpOnly session cookie, through the same
/// `Caller` the site's /app uses (services/common/relay.ts). The checks, in
/// order, each with a test that goes red without it (test/api.test.ts):
///
/// 1. CSRF: the request carries `x-fc: 1` and an `Origin` that is exactly this
///    host. A cross-site form can set neither, and a cross-site fetch that set
///    the header would need a CORS preflight this Worker never answers.
/// 2. The route is on `ROUTES`. Nothing else is forwarded, whatever the relay
///    would accept from this session.
/// 3. A session, and an account the flag admits (flag.ts).

import { Caller, visitorOf, type Answer, type Configured } from '../../common/relay'
import { clearSession, readSession, sessionCookie } from '../../common/session'
import type { WebEnv } from './env'
import { admitted } from './flag'
import { withHeaders } from './headers'

/// The relay routes the page may call, under /v1/:
///
/// - `directory/me`: who is signed in, for the enrollment offer's account.
/// - `directory/devices/challenge` and `directory/devices/register`: this
///   browser's passkey joins the account's device list (ov-771). The relay
///   checks the proof; the Worker adds nothing and forwards the body.
/// - `ceremony/reply`: the sealed reply to this browser's offer, a GET at the
///   relay (`{ceremony}` in, `{replies}` out). Only the offer's own account
///   can read it, and the page opens it in wasm; the Worker holds no key.
/// - `ceremony/reply/post`: the sealed reply this browser made to another's
///   offer, approving it (ov-1490). The Worker names the account itself, as
///   the signed-in one, so this page can only answer its own account's
///   offers; approving a teammate's isn't offered here (ov-778).
/// - `join/ticket` and `join/approve` (ov-1490): the ticket in the command Add
///   Runner shows, and the person's approval of the runner that ran it, with
///   what the same touch signed to ask for a session key (ov-2036).
/// - `join/state` (ov-2036): whether that runner has let this browser in yet.
/// - `directory/teams/runners` (ov-1490): a team's runners, so the page can
///   list the account's runners this browser doesn't open yet. The relay
///   checks the caller is in the team.
/// - `directory/runners/old-paired` (ov-1582, ov-1594): the signed-in account's
///   own runners paired before runners joined the directory, so the page can
///   say what each needs. It only reads, and the relay takes the account from
///   the session, never from the body, so it can't name anyone else's. It
///   answers each one's name and when it was last heard from: no id, key or
///   token (services/relay/src/directory/runners.ts `listOldPaired`).
/// - `web/vault`, `web/vault/save` and `web/vault/delete`: this browser's
///   sealed copy of its runners (ov-779), read as a GET and saved as a POST at
///   the relay's `/v1/web/vault`, and deleted at Sign Out as a POST to
///   `/v1/web/vault/delete` (`{credential}`), which removes only the signed-in
///   account's own copy. The relay keeps it per account; it is sealed under a key
///   only the passkey can give back, so neither the relay nor this Worker can
///   read it.
/// - `web/pins` and `web/pins/save` (ov-1597): the statements a passkey
///   signed of each runner's host key, read as a GET and saved as a POST at
///   the relay's `/v1/web/pins`. The relay keeps them per account, and the
///   page checks each against the passkey's own key, so neither the relay nor
///   this Worker can forge a pin. Saving one grants nothing: a runner admits
///   only lines its CLI or a phone wrote.
/// - `rtc/open`, `rtc/send` and `rtc/poll` (ov-1536): signaling for the WebRTC
///   connection to a runner. The relay takes them only from a session, `open`
///   and `send` only for the caller's own trusted device on a runner that
///   device's key is on, and `poll` only from the account that opened the
///   session (services/relay/src/signal.ts). A runner's WebSocket is not here.
///
/// - `account/web/overview`, `account/web/devices/remove`,
///   `account/web/installs/remove`, `account/web/runners/remove`,
///   `account/web/runners/rename` (ov-1719) and `account/web/signout-all`
///   (ov-1549): the account page. The relay asks
///   each change for a verified passkey signature from one of the account's
///   confirmed devices (services/relay/src/account-web.ts), and every one of
///   them only takes access away. Rename is the one without a passkey: a
///   name grants nothing, and no browser dials by it. The phone apps' routes for the same
///   changes (`devices/revoke`, `daemons/revoke`, `account/signout-all`) take
///   a session alone, so they are not here. Signing out everywhere ends this
///   browser's session too, so its cookie goes with the answer.
///
/// - `directory/runners/invitations/mine`, `.../list`, `.../create` and
///   `.../remove` (ov-1588): invitations to a runner. None of them grants
///   anything: an invitation is read by nothing that admits anyone (signaling
///   still needs a key the runner itself reported), so a session is enough, as
///   on the phone apps. The relay checks each: `mine` is the caller's own;
///   `list` and `create` are for a team admin or the runner's owner or admin,
///   and only name people in the runner's team; `remove` is for them, or the
///   person declining their own. `list` shows an inviter their teammates'
///   emails, which a team's admins and members can already read.
///
/// - `connect/look` and `connect/confirm` (ov-1612): the code a person types
///   at /connect for `farcooler runner connect`, and their Connect Runner.
///   Only the code goes to the relay. Confirming lists the runner in the
///   session's account and lets it send that account notifications; it lets
///   no browser into the runner, which still adds a key only by a command run
///   on it. The relay holds wrong codes to its guessing limits per account and
///   per visitor (services/relay/src/connect.ts).
///
/// - `account/notices` (ov-1612 review): the relay's own notices to the
///   session's account, which the service worker shows when a Web Push wakes
///   it (web-push-worker.ts). It reads only, takes nothing from the page, and
///   the relay answers with that account's notices alone, in its own words.
///
/// With WEB_CLIENT "everyone" a route here is reachable by every signed-in
/// stranger, so any new route needs its own security review (ov-810).
export const ROUTES = new Set(['directory/me', 'directory/devices/challenge', 'directory/devices/register', 'directory/teams/runners', 'directory/runners/old-paired', 'ceremony/reply', 'ceremony/reply/post', 'join/ticket', 'join/approve', 'join/state', 'web/vault', 'web/vault/save', 'web/vault/delete', 'web/pins', 'web/pins/save', 'account/web-push/key', 'account/web-push/add', 'account/web-push/remove', 'rtc/open', 'rtc/send', 'rtc/poll', 'account/web/overview', 'account/web/devices/remove', 'account/web/installs/remove', 'account/web/runners/remove', 'account/web/runners/rename', 'account/web/signout-all', 'directory/runners/invitations/mine', 'directory/runners/invitations/list', 'directory/runners/invitations/create', 'directory/runners/invitations/remove', 'connect/look', 'connect/confirm', 'account/notices'])

/// A ceremony id as the relay mints it (`fresh_ceremony_id`): 128 bits as hex.
const CEREMONY = /^[0-9a-f]{32}$/

const MAX_BODY = 16 * 1024
/// The routes that take more: a sealed copy, an offer with its SDP (the
/// relay's own most is 32 KiB of SDP), and an approval with a pin statement.
const LARGE: Record<string, number> = { 'join/approve': 40 * 1024, 'web/vault/save': 32 * 1024, 'web/pins/save': 40 * 1024, 'rtc/send': 34 * 1024 }

function json(body: unknown, status: number, cookies: string[] = []): Response {
  return withHeaders(JSON.stringify(body), status, { 'cache-control': 'no-store', 'content-type': 'application/json' }, cookies)
}

export async function api(request: Request, url: URL, env: Configured & WebEnv): Promise<Response> {
  if (request.method !== 'POST') return withHeaders(null, 405, { allow: 'POST' })
  if (request.headers.get('x-fc') !== '1' || request.headers.get('origin') !== url.origin) return json({ error: 'forbidden' }, 403)
  const route = url.pathname.slice('/api/relay/'.length)
  if (!ROUTES.has(route)) return json({ error: 'not found' }, 404)

  const tokens = readSession(request)
  if (!tokens) return json({ error: 'signed out' }, 401)
  const caller = new Caller(env, tokens, visitorOf(request))
  const cookies = () => (caller.renewed && !caller.signedOut ? [sessionCookie(caller.tokens)] : [])

  // Signaling is about a dozen calls a dial, and the relay limits
  // directory/me per account (ov-815). It checks the session on every rtc
  // route itself, so with every account admitted there is nothing to ask first.
  const anyone = route.startsWith('rtc/') && env.WEB_CLIENT === 'everyone'
  const me: Answer = anyone ? { kind: 'ok', body: null } : await caller.directory('me')
  if (me.kind !== 'ok') return failure(me, caller)
  if (!anyone && !admitted(env, me.body?.user?.id)) return json({ error: 'not found' }, 404, cookies())

  let answer: Answer = me
  if (route !== 'directory/me') {
    const text = await request.text()
    if (text.length > (LARGE[route] ?? MAX_BODY)) return json({ error: 'too large' }, 413, cookies())
    let body: unknown
    try {
      body = text ? JSON.parse(text) : {}
    } catch {
      return json({ error: 'bad request' }, 400, cookies())
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'bad request' }, 400, cookies())
    const [kind, ...rest] = route.split('/')
    const sub = rest.join('/')
    if (kind === 'ceremony' || kind === 'join') {
      // The id goes into a URL path, so it is exactly what the relay mints.
      const ceremony = (body as { ceremony?: unknown }).ceremony
      if (typeof ceremony !== 'string' || !CEREMONY.test(ceremony)) return json({ error: 'bad request' }, 400, cookies())
      if (route === 'ceremony/reply') answer = await caller.ceremonyReply(ceremony)
      else if (kind === 'join') answer = await caller.join(sub as 'ticket' | 'approve' | 'state', { ceremony, ...(route === 'join/approve' && 'session' in body ? { session: body.session } : {}) })
      else {
        const sealed = (body as { sealed?: unknown }).sealed
        if (typeof sealed !== 'string') return json({ error: 'bad request' }, 400, cookies())
        // The account is the session's, never the page's word.
        answer = await caller.postReply({ ceremony, account: me.body.user.id, sealed })
      }
    } else if (kind === 'connect') {
      const code = (body as { code?: unknown }).code
      if (typeof code !== 'string' || code.length > 64) return json({ error: 'bad request' }, 400, cookies())
      answer = await caller.connect(sub as 'look' | 'confirm', { code })
    } else if (kind === 'rtc') {
      answer = await caller.rtc(sub as 'open' | 'send' | 'poll', body as Record<string, unknown>)
    } else if (kind === 'web') {
      answer =
        sub === 'vault/save' ? await caller.saveVault(body as Record<string, unknown>)
        : sub === 'vault/delete' ? await caller.deleteVault(body as Record<string, unknown>)
        : sub === 'pins' ? await caller.pins()
        : sub === 'pins/save' ? await caller.savePins(body as Record<string, unknown>)
        : await caller.vaults()
    } else {
      answer = kind === 'account' ? await caller.account(sub, body as Record<string, unknown>) : await caller.directory(sub, body as Record<string, unknown>)
    }
  }
  if (answer.kind === 'ok') return json(answer.body, 200, route === 'account/web/signout-all' ? [clearSession()] : cookies())
  return failure(answer, caller)
}

function failure(answer: Exclude<Answer, { kind: 'ok' }>, caller: Caller): Response {
  const renewed = caller.renewed && !caller.signedOut ? [sessionCookie(caller.tokens)] : []
  switch (answer.kind) {
    case 'signed-out':
      return json({ error: 'signed out' }, 401, [clearSession()])
    case 'limited':
      return withHeaders(JSON.stringify({ error: 'limited' }), 429, { 'cache-control': 'no-store', 'content-type': 'application/json', 'retry-after': '60' }, renewed)
    case 'refused':
      return json({ error: answer.error ?? 'refused', ...(answer.reason ? { reason: answer.reason } : {}) }, answer.status, renewed)
    default:
      return json({ error: 'unreachable' }, 502, renewed)
  }
}
