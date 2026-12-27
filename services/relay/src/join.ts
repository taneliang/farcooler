/// `farcooler join` (ov-1490): a runner joins a person's account from its own
/// terminal, with no app.
///
/// The routes, all POST:
///
/// - `/v1/join/ticket` (session), `{ceremony}`: the signed-in browser that is
///   showing the command asks for a one-use ticket for its offer's ceremony.
///   Answers `{ticket, team, expiresAt}`.
/// - `/v1/join/check` (ticket), `{ticket, runnerKey?}`: whether the ticket can
///   still take a reply, so an expired command adds nothing on the runner.
///   Answers `{ok, account, email, listed}`. `account` and `email` are the
///   ticket's account and its verified email, or null, for the command to say
///   whose account it is before anything changes (ov-2147): so whoever holds a
///   live command can read them. `listed` is the name that account already
///   lists the runner with that key under, or null (ov-2040).
/// - `/v1/join/reply` (ticket), `{ticket, sealed}`: the runner's sealed reply,
///   once. It joins the ceremony's replies as the account's own, since the
///   account asked for it, and the browser still opens it with its own key and
///   shows a code to compare. Answers `{claim}`.
/// - `/v1/join/approve` (session), `{ceremony, session?}`: the person matched
///   the codes. `session` is what the same touch signed to ask for the
///   browser's session key (ov-2036): `{request, statement, authenticatorData,
///   clientDataJSON, signature}`. It is kept until the runner takes it.
/// - `/v1/join/register` (claim), `{claim, install, name, runnerKey,
///   issuedAt, proof}`: once approved, the runner is added to the account on
///   its own signature, exactly as `directory/runners/register` adds one.
///   Answers `{runner, team, token}`, once, with `already` and the listed
///   `name` for a runner that was in the account. A new one sends the
///   account `runner connect`'s notice and email (ov-1907, ov-1611). Before approval, 409 `waiting`;
///   for a runner already in another team the person is in, 409 `in_team`
///   and nothing added (`inTeam`, ov-1588). Any answer that spends the claim
///   carries the approval's `session`, if it had one, for the runner to check.
/// - `/v1/join/done` (claim), `{claim, sessionExpiresAt}`: the runner has
///   written the browser's keys, once. The time is its session key's end, or
///   null when it has none.
/// - `/v1/join/state` (session), `{ceremony}`: how far the join is, for the page
///   waiting to connect. Answers `{state, sessionExpiresAt}`, `state` one of
///   `waiting`, `registered` (the runner took the approval) and `let_in`. The
///   page trusts it for nothing but when to try.
///
/// **What a ticket is worth.** It grants no access to any runner: the browser's
/// key travels in the command the person copies, never through here, so this
/// relay can't put another key in its place. Someone who saw the command could
/// post a reply first; it opens, and shows a code that doesn't match the one in
/// the person's terminal. A runner reaches the account only after a signed-in
/// approval, and only for whoever posted the reply that was approved.

import { REPLY_TTL_MS, looksSealed, SEALED } from './ceremony-reply'
import { placeOf, tellConnected } from './connect'
import { audit, bodyOf, requireUser } from './directory/common'
import { register, proveRunner } from './directory/runners'
import { readLimited } from './heartbeat-body'
import { json, sha256, type Env } from './index'
import { parsePublicKey } from './sshsig'
import { AUTH_DATA_MAX, CLIENT_DATA_MAX, SIGNATURE_MAX, STATEMENT_MAX } from './web-pins'

export const JOIN_PREFIX = '/v1/join/'

/// How long a ticket takes a reply: the ceremony's window, which is all the
/// browser will wait for one.
export const TICKET_TTL_MS = REPLY_TTL_MS

/// How long after a reply the person has to compare the codes and the runner
/// to collect its token.
export const APPROVAL_TTL_MS = 3 * 60 * 1000

/// How many tickets one account holds at once; the oldest goes first.
export const TICKETS_PER_ACCOUNT = 8

const CEREMONY = /^[0-9a-f]{32}$/
const SECRET = /^[0-9a-f]{64}$/
/// A session key's request: two short keys, a host key's fingerprint and a name.
const REQUEST_MAX = 2048
const BASE64URL = /^[A-Za-z0-9_-]+$/
const BODY_MAX = 16 * 1024
/// An approval with a session request: the statement and assertion as
/// `web-pins.ts` keeps them, twice for JSON's escapes, and a short request.
const APPROVAL_MAX = 2 * STATEMENT_MAX + 2 * REQUEST_MAX + AUTH_DATA_MAX + CLIENT_DATA_MAX + SIGNATURE_MAX + 512

const hex = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('')
const hashed = (kind: 'ticket' | 'claim', secret: string) => sha256(`join-${kind}:${secret}`)
/// One answer for every ticket or claim that isn't live, so a guess learns nothing.
const gone = () => json({ error: 'not found' }, 404)

export async function join(request: Request, env: Env, pathname: string, ctx?: ExecutionContext): Promise<Response> {
  switch (pathname.slice(JOIN_PREFIX.length)) {
    case 'ticket':
      return await ticket(request, env)
    case 'approve':
      return await approve(request, env)
    case 'state':
      return await state(request, env)
    case 'done':
      return await throttled(request, env, done)
    case 'check':
      return await throttled(request, env, check)
    case 'reply':
      return await throttled(request, env, reply)
    case 'register':
      return await throttled(request, env, (body, request, env) => finish(body, request, env, ctx))
    default:
      return json({ error: 'not found' }, 404)
  }
}

/// The routes a runner calls with no session, throttled by address before they
/// read anything. The ceremony routes' limit, under a key of its own: a
/// waiting `farcooler join` asks 20 times a minute.
async function throttled(request: Request, env: Env, route: (body: Record<string, unknown>, request: Request, env: Env) => Promise<Response>): Promise<Response> {
  const address = request.headers.get('cf-connecting-ip') ?? 'unknown'
  if (env.CEREMONY_REPLY_LIMIT && !(await env.CEREMONY_REPLY_LIMIT.limit({ key: `join:${address}` })).success) {
    return json({ error: 'slow down' }, 429)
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

async function ticket(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env, env.CEREMONY_REPLY_LIMIT)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  const ceremony = body?.ceremony
  if (typeof ceremony !== 'string' || !CEREMONY.test(ceremony)) return json({ error: 'ceremony' }, 400)
  const team = await env.DB.prepare(`SELECT id FROM teams WHERE personal_of = ?`).bind(account).first<{ id: string }>()
  if (!team) return gone()
  const secret = hex()
  const now = Date.now()
  const expiresAt = now + TICKET_TTL_MS
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM join_tickets WHERE expires_at <= ?`).bind(now),
    env.DB.prepare(
      `DELETE FROM join_tickets WHERE account_id = ?1 AND ticket_hash IN (
         SELECT ticket_hash FROM join_tickets WHERE account_id = ?1
         ORDER BY created_at DESC, ticket_hash LIMIT -1 OFFSET ?2)`,
    ).bind(account, TICKETS_PER_ACCOUNT - 1),
    env.DB.prepare(
      `INSERT INTO join_tickets (ticket_hash, account_id, team_id, ceremony, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(await hashed('ticket', secret), account, team.id, ceremony, now, expiresAt),
  ])
  return json({ ticket: secret, team: team.id, expiresAt })
}

async function check(body: Record<string, unknown>, _request: Request, env: Env): Promise<Response> {
  if (typeof body.ticket !== 'string' || !SECRET.test(body.ticket)) return gone()
  // Only `verified_email`: sign-in stores `email` unverified, so anyone could
  // have the command name an address that isn't theirs.
  const live = await env.DB.prepare(
    `SELECT t.account_id, a.verified_email FROM join_tickets t LEFT JOIN accounts a ON a.id = t.account_id
     WHERE t.ticket_hash = ? AND t.claim_hash IS NULL AND t.expires_at > ?`,
  )
    .bind(await hashed('ticket', body.ticket), Date.now())
    .first<{ account_id: string; verified_email: string | null }>()
  if (!live) return gone()
  return json({ ok: true, account: live.account_id, email: live.verified_email, listed: await listedName(env, live.account_id, body.runnerKey) })
}

/// The name `account` lists the runner with this key under, by the page's own
/// rule: a runner of a team the person is in, with a role on it. The key is
/// unproven, so this says only what that account's page shows already.
async function listedName(env: Env, account: string, runnerKey: unknown): Promise<string | null> {
  const key = await parsePublicKey(runnerKey)
  if (!key) return null
  const row = await env.DB.prepare(
    `SELECT n.name FROM runners n
     JOIN runner_roles r ON r.runner_id = n.id AND r.account_id = ?1
     JOIN memberships m ON m.team_id = n.team_id AND m.account_id = ?1 AND m.role IN ('admin', 'member')
     WHERE n.runner_key_fingerprint = ?2`,
  )
    .bind(account, key.fingerprint)
    .first<{ name: string }>()
  return row?.name ?? null
}

async function reply(body: Record<string, unknown>, _request: Request, env: Env): Promise<Response> {
  const { ticket, sealed } = body
  if (typeof ticket !== 'string' || !SECRET.test(ticket)) return gone()
  if (typeof sealed !== 'string' || !SEALED.test(sealed) || !looksSealed(sealed)) return json({ error: 'sealed' }, 400)
  const claim = hex()
  const claimHash = await hashed('claim', claim)
  const now = Date.now()
  // One batch: the UPDATE takes the ticket or nothing does, and the reply is
  // written only for the request that took it.
  const [taken] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE join_tickets SET claim_hash = ?1, expires_at = ?2 WHERE ticket_hash = ?3 AND claim_hash IS NULL AND expires_at > ?4`,
    ).bind(claimHash, now + APPROVAL_TTL_MS, await hashed('ticket', ticket), now),
    env.DB.prepare(
      `INSERT INTO ceremony_replies (ceremony, account_id, posted_by, sealed, created_at)
       SELECT ceremony, account_id, account_id, ?1, ?2 FROM join_tickets WHERE claim_hash = ?3
       ON CONFLICT (ceremony, posted_by) DO UPDATE SET sealed = ?1, created_at = ?2`,
    ).bind(sealed, now, claimHash),
  ])
  if ((taken.meta?.changes ?? 0) !== 1) return gone()
  return json({ claim })
}

/// The approval's session request as it is kept, null for none, and undefined
/// for what can't be one. Only the runner can check what it says.
function sessionOf(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  const { request, statement, authenticatorData, clientDataJSON, signature } = value as Record<string, unknown>
  const text = (v: unknown, max: number) => typeof v === 'string' && v !== '' && v.length <= max
  const b64 = (v: unknown, max: number) => text(v, max) && BASE64URL.test(v as string)
  if (!text(request, REQUEST_MAX) || !text(statement, STATEMENT_MAX)) return undefined
  if (!b64(authenticatorData, AUTH_DATA_MAX) || !b64(clientDataJSON, CLIENT_DATA_MAX) || !b64(signature, SIGNATURE_MAX)) return undefined
  return JSON.stringify({ request, statement, authenticatorData, clientDataJSON, signature })
}

async function approve(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env, env.CEREMONY_REPLY_LIMIT)
  if (account instanceof Response) return account
  const read = await readLimited(request, APPROVAL_MAX)
  if (read === null) return json({ error: 'too large' }, 413)
  let body: Record<string, unknown> | null
  try {
    body = JSON.parse(read)
  } catch {
    body = null
  }
  const ceremony = body?.ceremony
  if (typeof ceremony !== 'string' || !CEREMONY.test(ceremony)) return json({ error: 'ceremony' }, 400)
  const session = sessionOf(body?.session)
  if (session === undefined) return json({ error: 'session' }, 400)
  const now = Date.now()
  const row = await env.DB.prepare(
    `SELECT ticket_hash, team_id FROM join_tickets
     WHERE account_id = ? AND ceremony = ? AND claim_hash IS NOT NULL AND approved_at IS NULL AND expires_at > ?
     ORDER BY expires_at DESC`,
  )
    .bind(account, ceremony, now)
    .first<{ ticket_hash: string; team_id: string }>()
  if (!row) return gone()
  await env.DB.batch([
    env.DB.prepare(`UPDATE join_tickets SET approved_at = ?1, session = ?3 WHERE ticket_hash = ?2 AND approved_at IS NULL`).bind(now, row.ticket_hash, session),
    audit(
      env,
      { team: row.team_id, actor: account, action: 'runner.join_approved', subject: ceremony },
      { sql: `EXISTS (SELECT 1 FROM join_tickets WHERE ticket_hash = ? AND approved_at = ?)`, binds: [row.ticket_hash, now] },
    ),
  ])
  return json({ ok: true })
}

async function finish(body: Record<string, unknown>, request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (typeof body.claim !== 'string' || !SECRET.test(body.claim)) return gone()
  const claimHash = await hashed('claim', body.claim)
  const row = await env.DB.prepare(
    `SELECT account_id, team_id, approved_at, session FROM join_tickets WHERE claim_hash = ? AND registered_at IS NULL AND expires_at > ?`,
  )
    .bind(claimHash, Date.now())
    .first<{ account_id: string; team_id: string; approved_at: number | null; session: string | null }>()
  if (!row) return gone()
  if (row.approved_at === null) return json({ error: 'waiting' }, 409)
  const proven = await proveRunner(request, env, 'register', row.account_id, { ...body, team: row.team_id })
  if (proven instanceof Response) return proven
  // Spent by one UPDATE whose change count decides, once the proof is good, so
  // a claim adds one runner and a stale proof doesn't use it up.
  const spent = await env.DB.prepare(
    `UPDATE join_tickets SET registered_at = ?1, session = NULL WHERE claim_hash = ?2 AND approved_at IS NOT NULL AND registered_at IS NULL`,
  )
    .bind(Date.now(), claimHash)
    .run()
  if ((spent.meta?.changes ?? 0) !== 1) return gone()
  const listed = await inTeam(env, proven.account, proven.team, proven.key.fingerprint)
  if (listed) return await withSession(listed, row.session)
  const answer = await register(env, proven)
  if (answer.status === 200) {
    const added = (await answer.clone().json()) as { runner: string; already?: boolean }
    if (!added.already) {
      await tellConnected(env, proven.account, { id: added.runner, fingerprint: proven.key.fingerprint, name: proven.name }, placeOf(request), ctx)
    }
  }
  return await withSession(answer, row.session)
}

/// `answer` with the approval's session request, which the runner takes now
/// and this relay has let go of.
async function withSession(answer: Response, session: string | null): Promise<Response> {
  if (!session) return answer
  return json({ ...((await answer.json()) as Record<string, unknown>), session: JSON.parse(session) }, answer.status)
}

async function done(body: Record<string, unknown>, _request: Request, env: Env): Promise<Response> {
  const { claim, sessionExpiresAt } = body
  if (typeof claim !== 'string' || !SECRET.test(claim)) return gone()
  const ends = typeof sessionExpiresAt === 'number' && Number.isSafeInteger(sessionExpiresAt) && sessionExpiresAt > 0 ? sessionExpiresAt : null
  const now = Date.now()
  const told = await env.DB.prepare(
    `UPDATE join_tickets SET let_in_at = ?1, session_expires_at = ?2
     WHERE claim_hash = ?3 AND registered_at IS NOT NULL AND let_in_at IS NULL AND expires_at > ?1`,
  )
    .bind(now, ends, await hashed('claim', claim))
    .run()
  return (told.meta?.changes ?? 0) === 1 ? json({ ok: true }) : gone()
}

async function state(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env, env.CEREMONY_REPLY_LIMIT)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  const ceremony = body?.ceremony
  if (typeof ceremony !== 'string' || !CEREMONY.test(ceremony)) return json({ error: 'ceremony' }, 400)
  const row = await env.DB.prepare(
    `SELECT registered_at, let_in_at, session_expires_at FROM join_tickets
     WHERE account_id = ? AND ceremony = ? AND approved_at IS NOT NULL AND expires_at > ?
     ORDER BY approved_at DESC`,
  )
    .bind(account, ceremony, Date.now())
    .first<{ registered_at: number | null; let_in_at: number | null; session_expires_at: number | null }>()
  if (!row) return gone()
  return json({ state: row.let_in_at !== null ? 'let_in' : row.registered_at !== null ? 'registered' : 'waiting', sessionExpiresAt: row.session_expires_at })
}

/// A runner already in another team the person is in, and not theirs: an
/// invitation's way on (ov-1588), where someone who can sign in to a
/// teammate's runner ran the person's command there. The runner has enrolled
/// the browser itself, and the person already sees the runner through that
/// team, so there is nothing to add: no role, no token, no move. Their
/// invitation to it has done its job and goes, which only takes something
/// away. Anyone outside the runner's team is answered by `register` as before,
/// and its owner is offered `runners/claim` there.
async function inTeam(env: Env, account: string, team: string, fingerprint: string): Promise<Response | null> {
  const runner = await env.DB.prepare(
    `SELECT n.id, n.team_id FROM runners n
     JOIN memberships m ON m.team_id = n.team_id AND m.account_id = ?1 AND m.role IN ('admin', 'member')
     WHERE n.runner_key_fingerprint = ?2 AND n.team_id != ?3
       AND NOT EXISTS (SELECT 1 FROM runner_roles r WHERE r.runner_id = n.id AND r.account_id = ?1 AND r.role = 'owner')`,
  )
    .bind(account, fingerprint, team)
    .first<{ id: string; team_id: string }>()
  if (!runner) return null
  const gone = await env.DB.prepare(`DELETE FROM runner_invitations WHERE runner_id = ? AND account_id = ? RETURNING level`)
    .bind(runner.id, account)
    .first<{ level: string }>()
  if (gone) {
    await audit(env, { team: runner.team_id, actor: account, action: 'runner.invitation_accepted', subject: account, detail: { runner: runner.id, level: gone.level } }).run()
  }
  return json({ error: 'in_team' }, 409)
}
