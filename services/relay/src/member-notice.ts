/// A runner's push to one member of its team (ov-646, option A of
/// `.claude/agent/reports/ov-646/design.md`, approved by the owner Oct 22).
///
/// `/v1/notify` names no destination, so a runner can only ever reach the
/// account that registered it. When a member's own Claude login stops working
/// on a runner, that member is the one person who can fix it, so this route
/// lets the runner name them, and the relay decides whether they may be named:
///
///   - The token must be a registered runner's (`runners.daemon_id`). A token
///     paired the old way through `/v1/daemons` has no runner and no team, so
///     it can name nobody.
///   - The account must be an `admin` or `member` of that runner's team, the
///     team must not be a personal one, and the account must not be the
///     runner's owner: neither the token's own account nor an `owner` role.
///     A removed member's membership is deleted with the removal, so they are
///     refused at once.
///   - At most one push per runner, member and kind in that kind's window (six
///     hours for a login, two minutes for Needs You), and an event id already
///     used sends nothing, so a retry after a timeout is free.
///
/// It goes to every browser and iPhone subscribed on the member's account, the
/// way the owner's notices do (`wakeAccount`, ov-2130). What each says is one
/// of the relay's fixed lines (`WAKES`), which names nothing. The runner's
/// name, and what the push is about, are in `sealed`: made by the runner for
/// that member's own devices on it, kept and handed on, never readable here.
///
///   - `login`: their Claude login on a runner stopped working.
///   - `approval` (ov-858): a member's Mac, which can't hold a step-up key, asks
///     their phone to approve an admin action. It never names the action, and
///     goes at most once in ten seconds.
///   - `needs_you` (ov-633): an agent, a decision or a review that is that
///     member's (they started the agent, or it is their rep's or lane's) is
///     waiting on a person. The owner's own notice goes without a banner once
///     this route has answered `sent: true`.
///
/// A hostile owner words what their runner seals, as they word everything a
/// member reads on that runner. It opens only on devices the member enrolled
/// there, and no more often than the windows above.
///
/// Only a login push writes a `runner.member_notified` audit line (ov-633
/// review L2): a Needs You push every two minutes would bury the team's log.
/// No email, and no text of the daemon's in the clear.
///
/// **`sent`, on a Needs You push only** (ov-633): whether the member has been
/// pushed, now or within the window (a throttled push answers true, because
/// the slot is only ever taken by a push that went). False for every refusal,
/// and for a member with nothing subscribed, or whose push services all
/// refused, for which no slot is taken, so the next push isn't held back. The runner quiets the
/// owner's own notice only on true, so a push nobody got leaves the owner
/// buzzed. It tells the token holder whether an account is in the team with a
/// phone, which the runner already knows: it is the owner's own, and it named
/// the member from its own records (`members.account`). A login push answers
/// `{"ok":true}` as before.
///
/// **Contract** (lane daemon-646 builds against this):
///
///     POST /v1/notify/member
///     authorization: Bearer <the runner's daemon token>
///     { "account": "<the member's relay account id, `members.account`>",
///       "kind": "login" | "needs_you" | "approval",
///       "event": "<the stoppage's id: [A-Za-z0-9:._-], 1-128 chars>",
///       "sealed": <optional: as on `/v1/notify`, for the member's devices> }
///
/// An older runner also sends `class`, `runner`, `task` and `terminal`, which
/// are not read: what a tap opens is in `sealed`.
///
///     200 {"ok":true}             taken: sent, or dropped for any reason below
///     200 {"ok":true,"sent":b}    the same, for needs_you: see `sent` above
///     400 {"error":"account"}     `account` missing or not an account id's shape
///     400 {"error":"kind"}        `kind` is none of "login", "needs_you" and "approval"
///     400 {"error":"event"}       `event` missing or the wrong shape
///     400 {"error":"body"}        not a JSON object
///     401 {"error":"unauthorized"} no token, or one the relay doesn't hold
///     500 {"error":"relay misconfigured", ...}  as `/v1/notify`
///
/// **One answer for every refusal.** A non-member, the owner, a billing
/// member, an unknown account, an unregistered runner, a throttled member and
/// a repeated event all get the same 200 `{"ok":true}`, byte for byte, as a
/// push that went out. Otherwise a token holder could ask the route who is in
/// the team. The 400s and 401 depend only on the request's shape and the
/// token, never on who the account is. The membership check and the throttle
/// are one statement whether the account is a member or not, and the pushes go
/// out after the response (`waitUntil`), so the time taken says no more than
/// the body does.
///
/// A body over `NOTICE_BODY_MAX` bytes is the 400 `{"error":"body"}`,
/// refused without reading past the limit. A daemon should treat any 200 as done and log a 404
/// (a relay older than this route) and move on.

import { json, requireDaemon, type Env } from './index'
import { wakeAccount } from './app-push'
import { audit } from './directory/common'
import { NOTICE_BODY_MAX, readLimited } from './heartbeat-body'
import { topicMismatch } from './push'
import { sealedOf } from './web-push'

/// How long after one login push a runner may push the same member again.
export const MEMBER_NOTICE_EVERY_MS = 6 * 60 * 60 * 1000

/// How long after one Needs You push a runner may push the same member again
/// (ov-633): a burst of asks is one buzz, and a stolen token can buzz a team
/// member at most this often, with fixed words.
export const NEEDS_YOU_NOTICE_EVERY_MS = 2 * 60 * 1000

/// How long after one approval push a runner may push the same member again
/// (ov-858): an approval waits two minutes at most, so a Mac asking again
/// inside the window is the same buzz.
export const APPROVAL_NOTICE_EVERY_MS = 10 * 1000

/// Each kind a runner may push a member about, and its window.
const KINDS: Record<string, number> = {
  login: MEMBER_NOTICE_EVERY_MS,
  needs_you: NEEDS_YOU_NOTICE_EVERY_MS,
  approval: APPROVAL_NOTICE_EVERY_MS,
}

/// How long a sent notice's row is kept. Past this an event id could be used
/// again, which only an honest retry would ever do, and a retry is minutes late,
/// not a month.
export const MEMBER_NOTICE_KEPT_MS = 30 * 24 * 60 * 60 * 1000

/// A relay account id: a WorkOS user id.
const ACCOUNT = /^[A-Za-z0-9_-]{1,128}$/
const EVENT = /^[A-Za-z0-9:._-]{1,128}$/

/// The one answer to every request the relay took, sent or not.
const TAKEN = () => json({ ok: true })

export async function notifyMember(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const daemon = await requireDaemon(request, env)
  if (daemon instanceof Response) return daemon

  let body: Record<string, unknown>
  const text = await readLimited(request, NOTICE_BODY_MAX)
  if (text === null) return json({ error: 'body' }, 400)
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return json({ error: 'body' }, 400)
    body = parsed as Record<string, unknown>
  } catch {
    return json({ error: 'body' }, 400)
  }
  const account = typeof body.account === 'string' && ACCOUNT.test(body.account) ? body.account : null
  if (!account) return json({ error: 'account' }, 400)
  if (typeof body.kind !== 'string' || !Object.hasOwn(KINDS, body.kind)) return json({ error: 'kind' }, 400)
  const kind = body.kind as 'login' | 'needs_you' | 'approval'
  const every = KINDS[kind]
  const event = typeof body.event === 'string' && EVENT.test(body.event) ? body.event : null
  if (!event) return json({ error: 'event' }, 400)
  const sealed = sealedOf(body.sealed)

  const misconfigured = topicMismatch(env)
  if (misconfigured) {
    console.error(`relay misconfigured: ${misconfigured}`)
    return json({ error: 'relay misconfigured', detail: misconfigured }, 500)
  }

  // Which runner this token is. None: a token paired the old way, which names
  // no team and so nobody in one.
  const runner = await env.DB.prepare(
    `SELECT n.id, n.team_id, d.install_id FROM runners n JOIN daemons d ON d.id = n.daemon_id
     WHERE n.daemon_id = ? ORDER BY n.created_at, n.id LIMIT 1`,
  )
    .bind(daemon.id)
    .first<{ id: string; team_id: string; install_id: string | null }>()
  if (!runner) return kind === 'needs_you' ? json({ ok: true, sent: false }) : TAKEN()

  // The check and the throttle, as the one statement that records the push:
  // a row is written only for a member who may be named and hasn't been told
  // within six hours, and the audit line only with it. An event id already
  // used is the primary key's conflict, so it writes nothing either.
  const now = Date.now()
  const claim = env.DB.prepare(
    `INSERT INTO member_notices (runner_id, account_id, kind, event, sent_at)
     SELECT ?1, m.account_id, ?2, ?3, ?4
     FROM memberships m JOIN teams t ON t.id = m.team_id
     WHERE m.team_id = ?5 AND m.account_id = ?6 AND m.role IN ('admin', 'member')
       AND t.personal_of IS NULL
       AND m.account_id != ?7
       AND NOT EXISTS (SELECT 1 FROM runner_roles o
                       WHERE o.runner_id = ?1 AND o.account_id = m.account_id AND o.role = 'owner')
       AND NOT EXISTS (SELECT 1 FROM member_notices n
                       WHERE n.runner_id = ?1 AND n.account_id = m.account_id
                         AND n.kind = ?2 AND n.sent_at > ?8)
     ON CONFLICT DO NOTHING`,
  ).bind(runner.id, kind, event, now, runner.team_id, account, daemon.account_id, now - every)
  const line = audit(
    env,
    { team: runner.team_id, actor: `runner:${runner.id}`, action: 'runner.member_notified', subject: account, detail: { runner: runner.id, kind } },
    {
      sql: `EXISTS (SELECT 1 FROM member_notices WHERE runner_id = ? AND account_id = ? AND event = ? AND sent_at = ?)`,
      binds: [runner.id, account, event, now],
    },
  )
  const prune = env.DB.prepare(`DELETE FROM member_notices WHERE runner_id = ? AND account_id = ? AND sent_at < ?`)
    .bind(runner.id, account, now - MEMBER_NOTICE_KEPT_MS)
  if (kind === 'needs_you') {
    // The claim before the push, so two at once can't both go; given back if
    // nothing went, so a push that reached nobody holds back no later one.
    const [claimed] = await env.DB.batch([claim, prune])
    if ((claimed.meta.changes ?? 0) !== 1) return json({ ok: true, sent: await toldWithin(env, runner.id, account, now - every) })
    const woken = await wakeAccount(env, account, kind, sealed, runner.install_id).catch(() => null)
    const sent = (woken?.taken ?? 0) > 0
    if (!sent) {
      await env.DB.prepare(`DELETE FROM member_notices WHERE runner_id = ? AND account_id = ? AND event = ?`)
        .bind(runner.id, account, event)
        .run()
    }
    return json({ ok: true, sent })
  }
  const [claimed] = await env.DB.batch([claim, line, prune])
  if ((claimed.meta.changes ?? 0) === 1) {
    const sending = wakeAccount(env, account, kind, sealed, runner.install_id).catch(() => null)
    if (ctx) ctx.waitUntil(sending)
    else await sending
  }
  return TAKEN()
}

/// Whether `account` was sent a Needs You push from `runner` since `since`:
/// a claim that wrote nothing was throttled (they were), a repeated event
/// (they were, if it went), or a refusal (they weren't, and have no row).
async function toldWithin(env: Env, runner: string, account: string, since: number): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS told FROM member_notices WHERE runner_id = ? AND account_id = ? AND kind = 'needs_you' AND sent_at > ? LIMIT 1`,
  )
    .bind(runner, account, since)
    .first<{ told: number }>()
  return row !== null
}
