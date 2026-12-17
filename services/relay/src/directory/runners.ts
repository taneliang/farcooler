/// Runners in a team, and who the directory says may reach each one.
///
/// Registering a runner replaces push pairing (`/v1/daemons`). It names the
/// team, the runner's install id, and the runner's own key, and it carries
/// proof from the runner itself: an SSH signature by that key over a
/// statement naming the person registering, the team, the install id and the
/// time. The install id alone proves nothing (it is in `ps` and in every
/// worktree, ov-487 review B1), so a runner is identified by its key, which
/// never leaves the box. Whoever can make the runner sign has a shell on it,
/// and the box's shell is the root of trust (ov-480 §2).
///
/// The token it returns is an ordinary `daemons` row, so `/v1/notify` and
/// `/v1/heartbeat` take it unchanged. Nothing here grants access: the only
/// role written is the owner, who is already the runner's admin.

import { installKey, json, requireDaemon, sha256, TOKEN_LIFETIME_MS, type Env } from '../index'
import { ROW_RETENTION_MS } from '../bounds'
import { recheckSignaling } from '../signal'
import { parsePublicKey, verifySignature, type PublicKey } from '../sshsig'
import { audit, bodyOf, isConstraint, nameOf, requireUser, teamFor, type RunnerRole } from './common'

/// The namespace of a runner's own signatures. Not the grant namespace, so a
/// registration can never be replayed as a grant, or the other way round.
export const RUNNER_NAMESPACE = 'farcooler-runner-v1'

/// How old a runner's statement may be. Long enough for the app to fetch the
/// signature over SSH and post it; short enough that one seen in a log is
/// stale by the time anyone tries it. It also names the account and team, so a
/// replay can only redo what its own signer asked for.
export const STATEMENT_TTL_MS = 10 * 60 * 1000

/// What a runner signs to be registered (`register`) or claimed (`claim`).
/// `relay` is the origin of the relay it is meant for: a proof printed for
/// staging does nothing at production (ov-497 review N3).
export function runnerStatement(
  action: 'register' | 'claim',
  account: string,
  team: string,
  install: string,
  relay: string,
  issuedAt: number,
): string {
  return `farcooler ${action}-runner\naccount ${account}\nteam ${team}\ninstall ${install}\nrelay ${relay}\nissued ${issuedAt}\n`
}

/// The key a runner's install id is stored under: hashed, never the raw id,
/// which is a UUIDv7 and carries the install time.
export async function runnerKey(install: string): Promise<string> {
  return await sha256(`directory-runner:${install}`)
}

const INSTALL = /^[A-Za-z0-9-]{1,64}$/

/// The id a browser's grant names this runner by (ov-1719): crates/daemon
/// `stable_host_id`, each byte of the install id folded into 16 by XOR, as a
/// hyphenated lowercase UUID. `farcooler join` seals it into the grant.
export function grantId(install: string): string {
  const bytes = new Uint8Array(16)
  const raw = new TextEncoder().encode(install)
  for (let i = 0; i < raw.length; i++) bytes[i % 16] ^= raw[i]
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/// What a runner row is matched to a browser's grant by (migration 0041):
/// the grant id, hashed, so nothing nearer the raw install id is kept. The
/// browser makes the same hash from its grant (`runner-dial.ts`).
export async function grantKey(install: string): Promise<string> {
  return await sha256(`runner-grant:${grantId(install)}`)
}

/// The install id as a person compares it (ov-1719): the first 8 hex digits
/// of the row's `install_key`, which `farcooler status` prints on the runner
/// (crates/cli `status_json`). Enough to tell a handful of runners apart, and
/// no nearer the raw id than the hash it's cut from.
export function shortInstall(installKey: string): string {
  return installKey.slice(0, 8)
}

/// The computer's host name as a runner reports it, for the Account page; null
/// for none or one that isn't a plain host name.
export function hostOf(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const host = value.trim()
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/.test(host) ? host : null
}

/// Fill in the grant key of the runner `daemon` is the token of, from an
/// install id the runner just sent: how rows from before migration 0041 learn
/// theirs. Only for the install the row was registered with, so a token can't
/// give its runner another runner's key.
export function stampGrantKey(env: Env, daemon: string, key: string, installHash: string): D1PreparedStatement {
  return env.DB.prepare(
    `UPDATE runners SET grant_key = ? WHERE daemon_id = ? AND install_key = ? AND grant_key IS NOT ?`,
  ).bind(key, daemon, installHash, key)
}

export interface Proven {
  account: string
  team: string
  install: string
  key: PublicKey
  name: string
  /// The computer's host name, when the runner sent one (ov-1719).
  host: string | null
}

/// Everything registering and claiming share: the session, the team the
/// caller may add a runner to, and the runner's proof. Returns the response
/// to send instead when any of it fails.
async function proven(request: Request, env: Env, action: 'register' | 'claim'): Promise<Proven | Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  if (!body) return json({ error: 'body' }, 400)
  return await proveRunner(request, env, action, account, body)
}

/// The runner's proof for `account`, whoever vouched for the account: a
/// session (`proven`), or an approved `farcooler join` (`join.ts`).
export async function proveRunner(
  request: Request,
  env: Env,
  action: 'register' | 'claim',
  account: string,
  body: Record<string, unknown>,
): Promise<Proven | Response> {
  const install = body.install
  if (typeof install !== 'string' || !INSTALL.test(install)) return json({ error: 'install' }, 400)
  const name = body.name === undefined ? 'Runner' : nameOf(body.name)
  if (!name) return json({ error: 'name' }, 400)
  const key = await parsePublicKey(body.runnerKey)
  if (!key) return json({ error: 'runnerKey' }, 400)
  const issuedAt = body.issuedAt
  if (typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt)) return json({ error: 'issuedAt' }, 400)

  let teamId = body.team
  if (teamId === undefined) {
    const personal = await env.DB.prepare(`SELECT id FROM teams WHERE personal_of = ?`).bind(account).first<{ id: string }>()
    teamId = personal?.id
  }
  // R-49: any admin or member may add a runner they hold, and becomes its
  // owner and so its workspace's lead. A billing member may not.
  const found = await teamFor(env, account, teamId, ['admin', 'member'])
  if (found instanceof Response) return found

  const now = Date.now()
  if (issuedAt > now + 60_000 || now - issuedAt > STATEMENT_TTL_MS) return json({ error: 'stale' }, 403)
  const signer = await verifySignature(
    body.proof,
    RUNNER_NAMESPACE,
    runnerStatement(action, account, found.team.id, install, new URL(request.url).origin, issuedAt),
  )
  if (signer?.fingerprint !== key.fingerprint) return json({ error: 'proof' }, 403)
  return { account, team: found.team.id, install, key, name, host: hostOf(body.host) }
}

/// SQL that is true for a runner a person renamed on Account
/// (`runners/rename`), by its team and id: that name is kept when the runner
/// is registered or connected again, which would otherwise put the computer's
/// own name back (ov-1907).
const renamedSql = (team: string, runner: string) =>
  `EXISTS (SELECT 1 FROM audit WHERE team_id = ${team} AND action = 'runner.renamed' AND subject = ${runner})`

/// A token row for a runner, under `owner`'s account, so the runner's pushes
/// go to its owner whoever asked for the token.
async function daemonRow(env: Env, id: string, owner: string, token: string, p: Proven): Promise<D1PreparedStatement> {
  const now = Date.now()
  return env.DB.prepare(
    `INSERT INTO daemons (id, account_id, token_hash, label, created_at, expires_at, install_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, owner, await sha256(token), p.name, now, now + TOKEN_LIFETIME_MS, await installKey(owner, p.install))
}

/// Whose old-way tokens a runner's new token is to retire, and in which team's
/// log to say so. Kept in `runners.old_token_accounts` until the new token's
/// first heartbeat (ov-529).
interface Pending {
  account: string
  team: string
}

/// SQL for `runners.old_token_accounts` after adding the entries in the JSON
/// array bound at its one `?`: what is already pending, plus those, one entry
/// per account. A rotation or a second claim before the first heartbeat must
/// add to the note, never replace it, or an earlier claim's victims keep their
/// tokens. Bind `'[]'` to add nothing.
const MERGE_PENDING = `(SELECT json_group_array(json_object('account', a, 'team', t)) FROM (
    SELECT account AS a, MIN(team) AS t FROM (
      SELECT json_extract(value, '$.account') AS account, json_extract(value, '$.team') AS team
        FROM json_each(COALESCE(runners.old_token_accounts, '[]'))
      UNION ALL
      SELECT json_extract(value, '$.account'), json_extract(value, '$.team') FROM json_each(?)
    ) GROUP BY account))`

/// Retire the older tokens of the runner `runner` under `victim.account`: the
/// audit line and the delete, to run in one batch once `fresh` (the token the
/// runner now points at) has beaten.
///
/// Match: `daemons.install_id` equal to `installKey(victim, install)`, a hash
/// of the account and the install id, so another account's rows never match,
/// and `account_id` equal to the victim. The install id is not proof of
/// anything on its own (it is in `ps`), so more guards, all in the SQL:
/// - `fresh` is the token this runner's row names now;
/// - no runner registered under a different key owns that install; and
/// - no token another runner row points at is touched.
/// A token that never beat carries no install id and is left alone: a label is
/// no evidence (every Mac pairs as "This Mac").
async function retireOlderTokens(
  env: Env,
  runner: { id: string; team: string; fingerprint: string; installKey: string },
  fresh: string,
  actor: string,
  victim: Pending,
  install: string,
): Promise<D1PreparedStatement[]> {
  const victimKey = await installKey(victim.account, install)
  const match = `FROM daemons
     WHERE account_id = ?1 AND install_id = ?2 AND id != ?3
       AND EXISTS (SELECT 1 FROM runners WHERE id = ?6 AND daemon_id = ?3)
       AND NOT EXISTS (SELECT 1 FROM runners WHERE install_key = ?4 AND runner_key_fingerprint != ?5)
       AND id NOT IN (SELECT daemon_id FROM runners WHERE daemon_id IS NOT NULL AND id != ?6)`
  const binds = [victim.account, victimKey, fresh, runner.installKey, runner.fingerprint, runner.id]
  return [
    env.DB.prepare(
      `INSERT INTO audit (team_id, actor, action, subject, detail, at)
       SELECT ?7, ?8, 'runner.old_tokens_revoked', ?6, json_object('account', ?1, 'tokens', COUNT(*)), ?9
       ${match} HAVING COUNT(*) > 0`,
    ).bind(...binds, victim.team, actor, Date.now()),
    env.DB.prepare(`DELETE ${match}`).bind(...binds),
  ]
}

/// A runner's new token has beaten: retire the old-way tokens its register,
/// rotation or claim noted, and clear the note. Called from the heartbeat, which
/// never fails for it.
///
/// Only when the beat names the install this runner was registered with, so a
/// token that beats with some other runner's install id retires nothing.
export async function retireOldTokens(env: Env, daemon: { id: string; account_id: string }, install: unknown): Promise<void> {
  if (typeof install !== 'string' || !INSTALL.test(install)) return
  const row = await env.DB.prepare(
    `SELECT id, team_id, runner_key_fingerprint, install_key, old_token_accounts FROM runners
     WHERE daemon_id = ? AND old_token_accounts IS NOT NULL`,
  )
    .bind(daemon.id)
    .first<{ id: string; team_id: string; runner_key_fingerprint: string; install_key: string; old_token_accounts: string }>()
  if (!row || row.install_key !== (await runnerKey(install))) return
  let pending: Pending[] = []
  try {
    const parsed = JSON.parse(row.old_token_accounts)
    if (Array.isArray(parsed)) pending = parsed.filter(p => typeof p?.account === 'string' && typeof p?.team === 'string')
  } catch {}
  const runner = { id: row.id, team: row.team_id, fingerprint: row.runner_key_fingerprint, installKey: row.install_key }
  const statements: D1PreparedStatement[] = []
  for (const victim of pending) statements.push(...(await retireOlderTokens(env, runner, daemon.id, daemon.account_id, victim, install)))
  statements.push(
    env.DB.prepare(`UPDATE runners SET old_token_accounts = NULL WHERE id = ? AND daemon_id = ?`).bind(row.id, daemon.id),
  )
  await env.DB.batch(statements)
}

function newToken(): string {
  return crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '')
}

/// Add a runner to a team, or rotate the token of one already in it.
///
/// Body: `team` (default: the caller's personal team), `install`, `name`,
/// `runnerKey`, `issuedAt` and `proof`, the runner's signature over
/// `runnerStatement('register', …)`.
///
/// A runner already in the directory can be registered again only by its
/// owner or an admin of it, in the same team, and that rotates its token. The
/// old token stops working in the same transaction, whichever rotation it
/// races, and the new one stays under the owner's account. Its owner or admin
/// asking for another team gets a 409 `elsewhere` (move it with `runners/claim`);
/// anyone else gets a 409 `registered` that names no team, and someone with a
/// shell on the box can `runners/claim` it instead.
export async function registerRunner(request: Request, env: Env): Promise<Response> {
  const p = await proven(request, env, 'register')
  if (p instanceof Response) return p
  return await register(env, p)
}

/// [`registerRunner`] once the proof is checked.
export async function register(env: Env, p: Proven): Promise<Response> {
  const token = newToken()
  const daemonId = crypto.randomUUID()

  const existing = await env.DB.prepare(
    `SELECT n.id, n.team_id, n.install_key, n.name, ${renamedSql('n.team_id', 'n.id')} AS renamed, r.role
     FROM runners n LEFT JOIN runner_roles r ON r.runner_id = n.id AND r.account_id = ?
     WHERE n.runner_key_fingerprint = ?`,
  )
    .bind(p.account, p.key.fingerprint)
    .first<{ id: string; team_id: string; install_key: string; name: string; renamed: number; role: RunnerRole | null }>()

  if (existing) {
    if (existing.role !== 'owner' && existing.role !== 'admin') return json({ error: 'registered' }, 409)
    // Its owner, asking for another team: a different answer from "someone
    // else's", so the app can offer to move it (`runners/claim`). Owner only: a
    // claim makes the caller the owner and drops every other role, so an admin
    // who isn't the owner is told it is someone else's. It names no team and
    // tells the owner nothing they can't already read.
    if (existing.team_id !== p.team) return json({ error: existing.role === 'owner' ? 'elsewhere' : 'registered' }, 409)
    // Everything is decided inside the write (review R2): the row goes in
    // under whoever owns the runner when the batch commits, and only while the
    // caller still holds owner or admin on it. A rotation racing the owner's
    // removal can't put the token back under him, and one racing the caller's
    // own role removal changes nothing. The install hash is per account and
    // can't be made in SQL, so it starts NULL and the next beat fills it, as
    // succession does.
    const now = Date.now()
    // The owner, whose old-way tokens the new token's first heartbeat retires
    // (`retireOldTokens`, which checks the install it names against the one
    // this runner was registered with, and the owner again inside the delete).
    const owner = await env.DB.prepare(`SELECT account_id FROM runner_roles WHERE runner_id = ? AND role = 'owner'`)
      .bind(existing.id)
      .first<{ account_id: string }>()
    const stillAdmin = `EXISTS (SELECT 1 FROM runner_roles WHERE runner_id = ?2 AND account_id = ?3 AND role IN ('owner', 'admin'))`
    const [inserted] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO daemons (id, account_id, token_hash, label, created_at, expires_at, install_id)
         SELECT ?1, o.account_id, ?4, ?5, ?6, ?7, NULL FROM runner_roles o
         WHERE o.runner_id = ?2 AND o.role = 'owner' AND ${stillAdmin}`,
      ).bind(daemonId, existing.id, p.account, await sha256(token), p.name, now, now + TOKEN_LIFETIME_MS),
      // The token the runner points at NOW, not one read before this batch:
      // two rotations at once each delete the other's, and the last one
      // standing is the one the runner row names.
      env.DB.prepare(
        `DELETE FROM daemons WHERE id = (SELECT daemon_id FROM runners WHERE id = ?1)
           AND EXISTS (SELECT 1 FROM daemons WHERE id = ?2)`,
      ).bind(existing.id, daemonId),
      // The runner's other tokens, paired the old way, are noted here for the
      // new token's first heartbeat to retire (ov-529).
      env.DB.prepare(
        `UPDATE runners SET daemon_id = ?1, name = CASE WHEN ${renamedSql('runners.team_id', '?3')} THEN name ELSE ?2 END, old_token_accounts = ${MERGE_PENDING.replace('?)', '?4)')},
           grant_key = CASE WHEN install_key = ?6 THEN ?5 ELSE grant_key END, host = COALESCE(?7, host)
         WHERE id = ?3 AND EXISTS (SELECT 1 FROM daemons WHERE id = ?1)`,
      ).bind(
        daemonId,
        p.name,
        existing.id,
        JSON.stringify(owner ? [{ account: owner.account_id, team: p.team }] : []),
        await grantKey(p.install),
        await runnerKey(p.install),
        p.host,
      ),
      audit(
        env,
        { team: p.team, actor: p.account, action: 'runner.token_rotated', subject: existing.id },
        { sql: `EXISTS (SELECT 1 FROM daemons WHERE id = ?)`, binds: [daemonId] },
      ),
    ])
    if ((inserted.meta?.changes ?? 0) === 0) return json({ error: 'registered' }, 409)
    // The old token's socket closes; the runner comes back with the new one.
    await recheckSignaling(env, [existing.id])
    // `already` and the listed name, for `farcooler join` to say that nothing
    // was added twice, and for its notice to be left to a new runner.
    return json({ runner: existing.id, team: p.team, token, already: true, name: existing.renamed ? existing.name : p.name })
  }

  const runner = crypto.randomUUID()
  const now = Date.now()
  try {
    await env.DB.batch([
      await daemonRow(env, daemonId, p.account, token, p),
      env.DB.prepare(
        `INSERT INTO runners (id, team_id, runner_key, runner_key_fingerprint, install_key, name, daemon_id, created_at, old_token_accounts, grant_key, host)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        runner,
        p.team,
        p.key.text,
        p.key.fingerprint,
        await runnerKey(p.install),
        p.name,
        daemonId,
        now,
        JSON.stringify([{ account: p.account, team: p.team }]),
        await grantKey(p.install),
        p.host,
      ),
      env.DB.prepare(
        `INSERT INTO runner_roles (runner_id, account_id, role, granted_by, granted_at) VALUES (?, ?, 'owner', ?, ?)`,
      ).bind(runner, p.account, p.account, now),
      audit(env, { team: p.team, actor: p.account, action: 'runner.registered', subject: runner, detail: { name: p.name } }),
    ])
  } catch (error) {
    // Registered by someone else between the read and this write.
    if (isConstraint(error)) return json({ error: 'registered' }, 409)
    throw error
  }
  return json({ runner, team: p.team, token })
}

/// Take a runner over with the runner's own signature: `farcooler runner
/// claim`, from a shell on the box.
///
/// For a runner registered to the wrong person or team, or left with nobody
/// to administer it. The box's shell is the root of trust, so a fresh
/// signature over `runnerStatement('claim', …)` is enough: the runner moves to
/// the caller's chosen team with the caller as its owner, every role it had is
/// dropped, and its old token stops working. Both teams' logs say so.
export async function claimRunner(request: Request, env: Env): Promise<Response> {
  const p = await proven(request, env, 'claim')
  if (p instanceof Response) return p
  return await claim(env, p)
}

/// [`claimRunner`] once the proof is checked: also `farcooler runner connect
/// --claim` (`connect.ts`), whose proof is a claim signed by the same key.
export async function claim(env: Env, p: Proven): Promise<Response> {
  const existing = await env.DB.prepare(
    `SELECT n.id, n.team_id, n.install_key, n.name, ${renamedSql('n.team_id', 'n.id')} AS renamed,
       (SELECT account_id FROM runner_roles WHERE runner_id = n.id AND role = 'owner') AS owner
     FROM runners n WHERE n.runner_key_fingerprint = ?`,
  )
    .bind(p.key.fingerprint)
    .first<{ id: string; team_id: string; install_key: string; name: string; renamed: number; owner: string | null }>()
  if (!existing) return json({ error: 'not found' }, 404)
  // The owner's own claim keeps the name they gave it; someone else's takes
  // the runner's.
  const keep = existing.renamed === 1 && existing.owner === p.account
  const name = keep ? existing.name : p.name

  // Old-way tokens of this runner, under the new owner and under the old one,
  // go with it (ov-529). Only when the install named is the one the runner
  // was registered with, so a key holder can't name another runner's install.
  const sameInstall = existing.install_key === (await runnerKey(p.install))
  const before = sameInstall
    ? await env.DB.prepare(`SELECT account_id FROM runner_roles WHERE runner_id = ? AND role = 'owner'`)
        .bind(existing.id)
        .first<{ account_id: string }>()
    : null

  const pending: Pending[] = [{ account: p.account, team: p.team }]
  if (before && before.account_id !== p.account) pending.push({ account: before.account_id, team: existing.team_id })

  const token = newToken()
  const daemonId = crypto.randomUUID()
  const now = Date.now()
  await env.DB.batch([
    await daemonRow(env, daemonId, p.account, token, p),
    env.DB.prepare(`DELETE FROM daemons WHERE id = (SELECT daemon_id FROM runners WHERE id = ?)`).bind(existing.id),
    env.DB.prepare(`DELETE FROM runner_roles WHERE runner_id = ?`).bind(existing.id),
    env.DB.prepare(`UPDATE runners SET team_id = ?, name = ?, daemon_id = ?, install_key = ?, grant_key = ?, host = COALESCE(?, host), old_token_accounts = ${sameInstall ? MERGE_PENDING : 'NULL'} WHERE id = ?`).bind(
      p.team,
      name,
      daemonId,
      await runnerKey(p.install),
      await grantKey(p.install),
      p.host,
      // The claimant's and the previous owner's old-way tokens go when the new
      // token first beats (ov-529).
      ...(sameInstall ? [JSON.stringify(pending)] : []),
      existing.id,
    ),
    env.DB.prepare(
      `INSERT INTO runner_roles (runner_id, account_id, role, granted_by, granted_at) VALUES (?, ?, 'owner', ?, ?)`,
    ).bind(existing.id, p.account, p.account, now),
    audit(env, { team: existing.team_id, actor: p.account, action: 'runner.claimed_away', subject: existing.id, detail: { to: p.team } }),
    audit(env, { team: p.team, actor: p.account, action: 'runner.claimed', subject: existing.id, detail: { from: existing.team_id, name } }),
    // The note that it was renamed goes with it to the new team's log.
    ...(keep && existing.team_id !== p.team
      ? [audit(env, { team: p.team, actor: p.account, action: 'runner.renamed', subject: existing.id, detail: { to: name } })]
      : []),
  ])
  // Its old token's socket closes, and the old team's sessions with it end.
  await recheckSignaling(env, [existing.id])
  return json({ runner: existing.id, team: p.team, token })
}

/// Take a runner out of the directory: a team admin of its team only. Its
/// token stops working and its roles go. The runner itself is untouched and
/// can be registered again, by whoever it signs for.
export async function removeRunner(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  if (typeof body?.runner !== 'string' || !body.runner) return json({ error: 'runner' }, 400)
  return await removeRunnerAs(env, account, body.runner)
}

/// `removeRunner` once the request is read. Also the web app's Remove, after
/// its passkey check (`account-web.ts`, ov-1549).
export async function removeRunnerAs(env: Env, account: string, id: string): Promise<Response> {
  const runner = await env.DB.prepare(`SELECT id, team_id, name FROM runners WHERE id = ?`)
    .bind(id)
    .first<{ id: string; team_id: string; name: string }>()
  if (!runner) return json({ error: 'not found' }, 404)
  const found = await teamFor(env, account, runner.team_id, ['admin', 'member', 'billing'])
  if (found instanceof Response) return json({ error: 'not found' }, 404)
  if (found.role !== 'admin') return json({ error: 'forbidden' }, 403)

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM daemons WHERE id = (SELECT daemon_id FROM runners WHERE id = ?)`).bind(runner.id),
    env.DB.prepare(`DELETE FROM runners WHERE id = ?`).bind(runner.id),
    audit(env, { team: runner.team_id, actor: account, action: 'runner.removed', subject: runner.id, detail: { name: runner.name } }),
  ])
  await recheckSignaling(env, [runner.id])
  return json({ ok: true })
}

/// The account's runners paired the old way (`/v1/daemons`) that have no
/// directory row (ov-1582). The relay refuses such a runner's web-session
/// socket with 403 'not a runner', so no browser can ever reach it, and nothing
/// else says why. The page lists them so it can say they need Add Runner.
///
/// A token counts only while it is live and has been heard from within the
/// retention window, and is not itself a registered runner's. Registering a
/// runner retires its old tokens at the new token's first beat (ov-529), so it
/// leaves this list then. One entry per install, the newest.
export async function listOldPaired(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const now = Date.now()
  const rows = await env.DB.prepare(
    `SELECT d.id, COALESCE(d.name, d.label) AS name, d.install_id, d.last_seen_at FROM daemons d
     WHERE d.account_id = ?1 AND d.last_seen_at >= ?2 AND (d.expires_at IS NULL OR d.expires_at > ?3)
       AND NOT EXISTS (SELECT 1 FROM runners r WHERE r.daemon_id = d.id)
     ORDER BY d.last_seen_at DESC`,
  )
    .bind(account, now - ROW_RETENTION_MS, now)
    .all<{ id: string; name: string; install_id: string | null; last_seen_at: number }>()
  const seen = new Set<string>()
  const runners: { name: string; lastSeenAt: number }[] = []
  for (const row of rows.results ?? []) {
    const key = row.install_id ?? `daemon:${row.id}`
    if (seen.has(key)) continue
    seen.add(key)
    runners.push({ name: row.name, lastSeenAt: row.last_seen_at })
  }
  return json({ runners })
}

/// `/v1/runner/account` (ov-1907), with a runner's own pairing token and
/// `{runnerKey}`: the account the token is for, and the name that account
/// lists this runner under, or null when it doesn't. `farcooler runner connect`
/// asks before it makes a code, so a runner already in the account isn't
/// connected again. A token holder hears only about that token's account.
export async function runnerAccount(request: Request, env: Env): Promise<Response> {
  const daemon = await requireDaemon(request, env)
  if (daemon instanceof Response) return daemon
  const body = await bodyOf(request)
  const key = await parsePublicKey(body?.runnerKey)
  if (!key) return json({ error: 'runnerKey' }, 400)
  const row = await env.DB.prepare(
    `SELECT a.email, (SELECT n.name FROM runners n JOIN runner_roles r ON r.runner_id = n.id AND r.account_id = a.id
                      WHERE n.runner_key_fingerprint = ?2) AS name
     FROM accounts a WHERE a.id = ?1`,
  )
    .bind(daemon.account_id, key.fingerprint)
    .first<{ email: string | null; name: string | null }>()
  return json({ account: daemon.account_id, email: row?.email ?? null, runner: row?.name ?? null })
}

/// A team's runners: each one's owner, who may reach it and as what, and when
/// it was last heard from. For admins and members; a billing member sees none.
export async function listRunners(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  const found = await teamFor(env, account, body?.team, ['admin', 'member'])
  if (found instanceof Response) return found

  const [runners, roles, invited] = await env.DB.batch([
    env.DB.prepare(
      `SELECT n.id, n.name, n.created_at, n.connected_from, n.install_key, n.grant_key, n.host, d.last_seen_at, d.version FROM runners n
       LEFT JOIN daemons d ON d.id = n.daemon_id
       WHERE n.team_id = ? ORDER BY n.name, n.created_at`,
    ).bind(found.team.id),
    env.DB.prepare(
      `SELECT r.runner_id, r.account_id, a.email, r.role, r.granted_at FROM runner_roles r
       JOIN runners n ON n.id = r.runner_id JOIN accounts a ON a.id = r.account_id
       WHERE n.team_id = ? ORDER BY r.granted_at`,
    ).bind(found.team.id),
    // Only people still in the team, as `runners/invitations/mine` shows them.
    env.DB.prepare(
      `SELECT i.runner_id, i.account_id, a.email, i.level, i.invited_at, b.email AS invited_by_email
       FROM runner_invitations i JOIN runners n ON n.id = i.runner_id
       JOIN memberships m ON m.team_id = n.team_id AND m.account_id = i.account_id AND m.role IN ('admin', 'member')
       JOIN accounts a ON a.id = i.account_id LEFT JOIN accounts b ON b.id = i.invited_by
       WHERE n.team_id = ? ORDER BY i.invited_at, i.account_id`,
    ).bind(found.team.id),
  ])
  type Role = { runner_id: string; account_id: string; email: string | null; role: RunnerRole; granted_at: number }
  const byRunner = new Map<string, Role[]>()
  for (const role of roles.results as Role[]) {
    byRunner.set(role.runner_id, [...(byRunner.get(role.runner_id) ?? []), role])
  }
  type Invited = { runner_id: string; account_id: string; email: string | null; level: string; invited_at: number; invited_by_email: string | null }
  const invitations = new Map<string, Invited[]>()
  for (const row of invited.results as Invited[]) {
    invitations.set(row.runner_id, [...(invitations.get(row.runner_id) ?? []), row])
  }
  type Runner = {
    id: string
    name: string
    created_at: number
    connected_from: string | null
    install_key: string
    grant_key: string | null
    host: string | null
    last_seen_at: number | null
    version: string | null
  }
  return json({
    runners: (runners.results as Runner[]).map(n => {
      const people = byRunner.get(n.id) ?? []
      const owner = people.find(p => p.role === 'owner')
      return {
        id: n.id,
        name: n.name,
        createdAt: n.created_at,
        // Where `farcooler runner connect` was run from, as Cloudflare
        // reported it (ov-1612), so the page can say so beside Remove. Null
        // for a runner added any other way.
        connectedFrom: n.connected_from,
        // Which machine this row is (ov-1719): the host name it reported,
        // and the short install id `farcooler status` prints on it. The
        // grant key is what a browser dials it by, never its name.
        host: n.host,
        installId: shortInstall(n.install_key),
        grantKey: n.grant_key,
        lastSeenAt: n.last_seen_at,
        version: n.version,
        owner: owner ? owner.account_id : null,
        // No owner, so no admin either (R-51 promotes one whenever there is
        // one): nobody in the directory can grant access until someone with a
        // shell on the box claims it (`runners/claim`).
        unclaimed: !people.some(p => p.role === 'owner' || p.role === 'admin'),
        // The runner's ownership record. In practice only its owner: the
        // signed grants that would have put others here were never built,
        // and under the owner's rule (ov-1588) never will be. Add Runner reads
        // it as "runners in your account" (crates/web `approve.rs`), so an
        // invitation is never listed here, where it would read as access.
        access: people.map(p => ({ user: p.account_id, email: p.email, role: p.role, grantedAt: p.granted_at })),
        // What an admin's "access" for a person is: an invitation, which
        // grants nothing until the runner itself enrolls their browser.
        invitations: (invitations.get(n.id) ?? []).map(i => ({
          user: i.account_id,
          email: i.email,
          level: i.level,
          invitedAt: i.invited_at,
          invitedBy: i.invited_by_email,
        })),
      }
    }),
  })
}

/// Take someone's role on a runner away, in the directory.
///
/// A team admin may take anyone's; the runner's owner or an admin of it may
/// too. The owner's role can't be taken this way: it passes on when the owner
/// leaves the team (R-51), or by `runners/claim`. Taking the key off the runner
/// itself is phase 6, through a directive.
export async function removeRunnerRole(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  if (typeof body?.runner !== 'string' || !body.runner) return json({ error: 'runner' }, 400)
  if (typeof body.user !== 'string' || !body.user) return json({ error: 'user' }, 400)
  const user = body.user

  const runner = await env.DB.prepare(`SELECT id, team_id FROM runners WHERE id = ?`)
    .bind(body.runner)
    .first<{ id: string; team_id: string }>()
  if (!runner) return json({ error: 'not found' }, 404)
  const found = await teamFor(env, account, runner.team_id, ['admin', 'member'])
  // Not in the runner's team: the same 404 as no such runner.
  if (found instanceof Response) return found.status === 403 ? found : json({ error: 'not found' }, 404)

  if (found.role !== 'admin') {
    const mine = await env.DB.prepare(`SELECT role FROM runner_roles WHERE runner_id = ? AND account_id = ?`)
      .bind(runner.id, account)
      .first<{ role: RunnerRole }>()
    if (mine?.role !== 'owner' && mine?.role !== 'admin') return json({ error: 'forbidden' }, 403)
  }

  const target = await env.DB.prepare(`SELECT role FROM runner_roles WHERE runner_id = ? AND account_id = ?`)
    .bind(runner.id, user)
    .first<{ role: RunnerRole }>()
  if (!target) return json({ error: 'not found' }, 404)
  if (target.role === 'owner') return json({ error: 'owner' }, 409)

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM runner_roles WHERE runner_id = ? AND account_id = ? AND role != 'owner'`).bind(runner.id, user),
    audit(env, {
      team: runner.team_id,
      actor: account,
      action: 'runner.role_removed',
      subject: user,
      detail: { runner: runner.id, role: target.role },
    }),
  ])
  return json({ ok: true })
}
