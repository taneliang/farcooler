/// Invitations to a runner (ov-1588): an admin's "access" for a person, which
/// grants nothing.
///
/// The owner's rule (Dec 2): every client is enrolled on each runner itself,
/// and the relay may only remove people or lower what they hold, never add a
/// client, add a person or raise a level. So what an admin gives a person here
/// is an invitation: it shows in that person's app, with how to get on, and
/// it is read by nothing that admits anyone. Signaling still needs a key the
/// runner reported (`signal.ts` `isEnrolled`), and the runner obeys only its
/// own `authorized_keys`. Taking one back, or declining it, is a removal, so
/// it takes effect at once.
///
/// Routes, all POST with a session:
///
/// - `runners/invitations/create {runner, user, level}`: a team admin, or the
///   runner's owner or admin, invites a member of the runner's team. `level`
///   is `viewer` or `member` (the default), shown, never enforced.
/// - `runners/invitations/remove {runner, user}`: whoever may invite, or the
///   person invited, declining.
/// - `runners/invitations/mine {}`: the caller's own, for runners of teams
///   they are still in.

import { json, type Env } from '../index'
import { audit, bodyOf, requireUser, teamFor, type RunnerRole } from './common'

const LEVELS = ['viewer', 'member'] as const
type Level = (typeof LEVELS)[number]

/// The runner `body.runner` names and the caller's right to invite to it, or
/// the response to send instead. Someone outside its team gets the same 404 as
/// for no such runner.
async function runnerFor(
  env: Env,
  account: string,
  body: Record<string, unknown> | null,
): Promise<{ id: string; team_id: string; mayInvite: boolean } | Response> {
  if (typeof body?.runner !== 'string' || !body.runner) return json({ error: 'runner' }, 400)
  const runner = await env.DB.prepare(`SELECT id, team_id FROM runners WHERE id = ?`)
    .bind(body.runner)
    .first<{ id: string; team_id: string }>()
  if (!runner) return json({ error: 'not found' }, 404)
  const found = await teamFor(env, account, runner.team_id, ['admin', 'member'])
  if (found instanceof Response) return found.status === 403 ? found : json({ error: 'not found' }, 404)
  if (found.role === 'admin') return { ...runner, mayInvite: true }
  const mine = await env.DB.prepare(`SELECT role FROM runner_roles WHERE runner_id = ? AND account_id = ?`)
    .bind(runner.id, account)
    .first<{ role: RunnerRole }>()
  return { ...runner, mayInvite: mine?.role === 'owner' || mine?.role === 'admin' }
}

export async function createInvitation(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  const runner = await runnerFor(env, account, body)
  if (runner instanceof Response) return runner
  if (!runner.mayInvite) return json({ error: 'forbidden' }, 403)
  if (typeof body?.user !== 'string' || !body.user) return json({ error: 'user' }, 400)
  const user = body.user
  const level = (body.level ?? 'member') as Level
  if (!LEVELS.includes(level)) return json({ error: 'level' }, 400)

  // Only someone in the runner's team, and not its owner, who has it already.
  const member = await env.DB.prepare(
    `SELECT role FROM memberships WHERE team_id = ? AND account_id = ? AND role IN ('admin', 'member')`,
  )
    .bind(runner.team_id, user)
    .first()
  if (!member) return json({ error: 'not a member' }, 404)
  const owner = await env.DB.prepare(`SELECT 1 FROM runner_roles WHERE runner_id = ? AND account_id = ? AND role = 'owner'`)
    .bind(runner.id, user)
    .first()
  if (owner) return json({ error: 'owner' }, 409)

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO runner_invitations (runner_id, account_id, level, invited_by, invited_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (runner_id, account_id) DO UPDATE SET level = excluded.level, invited_by = excluded.invited_by, invited_at = excluded.invited_at`,
    ).bind(runner.id, user, level, account, Date.now()),
    audit(env, { team: runner.team_id, actor: account, action: 'runner.invited', subject: user, detail: { runner: runner.id, level } }),
  ])
  return json({ ok: true })
}

export async function removeInvitation(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  const runner = await runnerFor(env, account, body)
  if (runner instanceof Response) return runner
  if (typeof body?.user !== 'string' || !body.user) return json({ error: 'user' }, 400)
  const user = body.user
  if (user !== account && !runner.mayInvite) return json({ error: 'forbidden' }, 403)

  const gone = await env.DB.prepare(`DELETE FROM runner_invitations WHERE runner_id = ? AND account_id = ? RETURNING level`)
    .bind(runner.id, user)
    .first<{ level: Level }>()
  if (!gone) return json({ error: 'not found' }, 404)
  await audit(env, {
    team: runner.team_id,
    actor: account,
    action: user === account ? 'runner.invitation_declined' : 'runner.invitation_removed',
    subject: user,
    detail: { runner: runner.id, level: gone.level },
  }).run()
  return json({ ok: true })
}

/// The caller's invitations, each with its runner's name and who invited
/// them. A runner whose team they have left is not listed: an invitation is
/// only ever shown to someone in the team.
export async function myInvitations(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const found = await env.DB.prepare(
    `SELECT i.runner_id, n.name, i.level, i.invited_at, a.email AS invited_by_email
     FROM runner_invitations i
     JOIN runners n ON n.id = i.runner_id
     JOIN memberships m ON m.team_id = n.team_id AND m.account_id = i.account_id AND m.role IN ('admin', 'member')
     LEFT JOIN accounts a ON a.id = i.invited_by
     WHERE i.account_id = ? ORDER BY n.name, i.invited_at`,
  )
    .bind(account)
    .all<{ runner_id: string; name: string; level: Level; invited_at: number; invited_by_email: string | null }>()
  return json({
    invitations: found.results.map(r => ({
      runner: r.runner_id,
      name: r.name,
      level: r.level,
      invitedAt: r.invited_at,
      invitedBy: r.invited_by_email,
    })),
  })
}
