/// The web app's account page (ov-1549): the account's devices, app installs
/// and runners, and taking any of them away, or every session at once.
///
/// The phone apps did this through `/v1/account`, `devices/revoke`,
/// `daemons/revoke` and `signout-all`, on a session alone. These routes are
/// the web app's instead, and each change asks one thing more: a passkey
/// signature, with the person verified, from one of the account's confirmed
/// devices (`stepUp`). The web Worker forwards these and not the old ones
/// (services/web/src/api.ts), so a browser's session cookie alone can remove
/// nothing.
///
/// Routes, all POST under `/v1/account/web/`, each with a WorkOS session:
///
/// - `overview`: `{email, devices, installs, runners}`. Never a token or a
///   key: a page that lists devices needs to name them, not to be them.
/// - `devices/remove` `{device}`: revoke a device's keys, as
///   `directory/devices/revoke` does. Its signaling sessions end at once.
/// - `installs/remove` `{install}`: an app install stops getting pushes.
/// - `runners/remove` `{runner}` or `{pairing}`: a runner leaves its team and
///   its token goes, for a team admin; or an older pairing with no runner row,
///   the account's own, loses its token. Its signaling socket closes at once.
/// - `runners/rename` `{runner, name}`: a runner's name changes in place, for
///   a team admin or the runner's owner or admin (ov-1719). The one route
///   without a passkey: a name grants nothing, and no browser dials by it.
/// - `signout-all` `{}`: every session ends, every push install goes, and
///   every signaling session opened before it ends.
///
/// Each change's body also carries `challenge` (from
/// `directory/devices/challenge`), `keyA` (the signing passkey's public line)
/// and `proof` (its SSH signature over `changeStatement`).
///
/// **What the passkey may do here.** Only take access away: every route above
/// but `runners/rename` removes something or ends something. Nothing in this file adds a device, a
/// key, a role or a session.

import { deleteOwned } from './account'
import { audit, bodyOf, nameOf, withoutUnshown } from './directory/common'
import { revokeDevice } from './directory/devices'
import { removeRunnerAs, shortInstall } from './directory/runners'
import { json, type Env } from './index'
import { requireSession } from './session'
import { endEverySession } from './signout'
import { parseDeviceKey, verifyDeviceSignature } from './sshsig'
import type { Session } from './workos'

export const ACCOUNT_WEB_PREFIX = '/v1/account/web/'

/// The SSH signature namespace an account change is signed in: never valid
/// as a registration, and a registration is never valid here.
export const CHANGE_NAMESPACE = 'farcooler-account-v1'

/// What a passkey signs to make one change. Names the account, the relay's
/// challenge (spent on use, so a proof makes one change), the signing key, the
/// change, and what it changes, so a signature for one can't be replayed as
/// another. crates/web `account_change` spells it byte for byte.
export type ChangeAction = 'remove-device' | 'remove-install' | 'remove-runner' | 'remove-pairing' | 'sign-out-everywhere'

export function changeStatement(account: string, challenge: string, keyA: string, action: ChangeAction, subject: string | null): string {
  return `farcooler account-change\naccount ${account}\nchallenge ${challenge}\nkey-a ${keyA}\naction ${action}\nsubject ${subject ?? 'none'}\n`
}

const CHALLENGE = /^[0-9a-f]{64}$/
/// An id as this relay mints them (UUIDs), and nothing that could add a line
/// to the statement.
const ID = /^[A-Za-z0-9-]{1,64}$/

export async function accountWeb(request: Request, env: Env, path: string): Promise<Response> {
  const session = await requireSession(request, env)
  if (session instanceof Response) return session
  const account = session.userId
  const route = path.slice(ACCOUNT_WEB_PREFIX.length)
  if (route === 'overview') return await overview(env, account)

  const body = await bodyOf(request)
  if (!body) return json({ error: 'body' }, 400)
  switch (route) {
    case 'devices/remove': {
      const device = idOf(body.device)
      if (!device) return json({ error: 'device' }, 400)
      const passed = await stepUp(env, account, body, 'remove-device', device)
      return passed ?? (await revokeDevice(env, account, device))
    }
    case 'installs/remove': {
      const install = idOf(body.install)
      if (!install) return json({ error: 'install' }, 400)
      const passed = await stepUp(env, account, body, 'remove-install', install)
      if (passed) return passed
      return (await deleteOwned(env, account, 'devices', install)) ? json({ ok: true }) : json({ error: 'not found' }, 404)
    }
    case 'runners/remove':
      return await removeRunnerRoute(env, account, body)
    case 'runners/rename':
      return await renameRunnerRoute(env, account, body)
    case 'signout-all':
      return await signOutRoute(env, session, body)
    default:
      return json({ error: 'not found' }, 404)
  }
}

function idOf(value: unknown): string | null {
  return typeof value === 'string' && ID.test(value) ? value : null
}

/// A team runner, for an admin of its team; or a pairing of the account's own
/// that no runner row names. Who may is asked before the passkey is, so a
/// Member is told why rather than asked for a touch that can't help.
async function removeRunnerRoute(env: Env, account: string, body: Record<string, unknown>): Promise<Response> {
  const pairing = idOf(body.pairing)
  if (pairing) {
    const mine = await env.DB.prepare(
      `SELECT 1 AS ok FROM daemons d WHERE d.id = ? AND d.account_id = ? AND NOT EXISTS (SELECT 1 FROM runners n WHERE n.daemon_id = d.id)`,
    )
      .bind(pairing, account)
      .first<{ ok: number }>()
    if (!mine) return json({ error: 'not found' }, 404)
    const passed = await stepUp(env, account, body, 'remove-pairing', pairing)
    if (passed) return passed
    return (await deleteOwned(env, account, 'daemons', pairing)) ? json({ ok: true }) : json({ error: 'not found' }, 404)
  }
  const runner = idOf(body.runner)
  if (!runner) return json({ error: 'runner' }, 400)
  const role = await env.DB.prepare(
    `SELECT m.role FROM runners n JOIN memberships m ON m.team_id = n.team_id AND m.account_id = ? WHERE n.id = ?`,
  )
    .bind(account, runner)
    .first<{ role: string }>()
  // Not in its team: the same 404 as no such runner.
  if (!role) return json({ error: 'not found' }, 404)
  if (role.role !== 'admin') return json({ error: 'not_admin' }, 403)
  const passed = await stepUp(env, account, body, 'remove-runner', runner)
  return passed ?? (await removeRunnerAs(env, account, runner))
}

/// Rename a runner in place (ov-1719): a team admin, or the runner's own
/// owner or admin. No passkey: a name grants nothing, and no browser dials by
/// it (`runner-dial.ts` matches the grant key). A name another runner in the
/// same team already has is refused, so the list never gains a second one.
/// The runner's next `runner connect` names it again, as it always has.
async function renameRunnerRoute(env: Env, account: string, body: Record<string, unknown>): Promise<Response> {
  const runner = idOf(body.runner)
  if (!runner) return json({ error: 'runner' }, 400)
  const name = nameOf(body.name)
  if (!name) return json({ error: 'name' }, 400)
  const row = await env.DB.prepare(
    `SELECT n.team_id, n.name, m.role,
       EXISTS (SELECT 1 FROM runner_roles r WHERE r.runner_id = n.id AND r.account_id = m.account_id AND r.role IN ('owner', 'admin')) AS runs_it
     FROM runners n JOIN memberships m ON m.team_id = n.team_id AND m.account_id = ? AND m.role IN ('admin', 'member')
     WHERE n.id = ?`,
  )
    .bind(account, runner)
    .first<{ team_id: string; name: string; role: string; runs_it: number }>()
  if (!row) return json({ error: 'not found' }, 404)
  if (row.role !== 'admin' && row.runs_it !== 1) return json({ error: 'not_admin' }, 403)
  if (row.name === name) return json({ ok: true, name })
  const [changed] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE runners SET name = ?1 WHERE id = ?2
         AND NOT EXISTS (SELECT 1 FROM runners o WHERE o.team_id = runners.team_id AND o.id != ?2 AND lower(o.name) = lower(?1))`,
    ).bind(name, runner),
    audit(
      env,
      { team: row.team_id, actor: account, action: 'runner.renamed', subject: runner, detail: { from: row.name, to: name } },
      { sql: `EXISTS (SELECT 1 FROM runners WHERE id = ? AND name = ?)`, binds: [runner, name] },
    ),
  ])
  if ((changed.meta?.changes ?? 0) === 0) return json({ error: 'name_taken' }, 409)
  return json({ ok: true, name })
}

async function signOutRoute(env: Env, session: Session, body: Record<string, unknown>): Promise<Response> {
  const passed = await stepUp(env, session.userId, body, 'sign-out-everywhere', null)
  return passed ?? (await endEverySession(env, session, undefined))
}

/// The passkey check every change makes: null when it passes, otherwise the
/// response to send instead. In this order, each refusal a 403 naming why:
///
/// 1. `proof` is a signature over `changeStatement` for this account,
///    challenge, change and subject, by `keyA`, a passkey on this channel's
///    app host, with the person verified (`proof`);
/// 2. `keyA` is a device on this account, not revoked: the same rule
///    signaling uses (`signal.ts`). A passkey from another account, or one
///    removed, makes no change (`unconfirmed`);
/// 3. the challenge is this account's, unexpired and unspent, and is spent
///    now, by one DELETE whose change count decides (`challenge`).
///
/// The audit line is written once the challenge is spent, naming the device
/// that signed.
export async function stepUp(
  env: Env,
  account: string,
  body: Record<string, unknown>,
  action: ChangeAction,
  subject: string | null,
): Promise<Response | null> {
  if (typeof body.challenge !== 'string' || !CHALLENGE.test(body.challenge)) return json({ error: 'challenge' }, 400)
  const key = await parseDeviceKey(body.keyA, env.PASSKEY_RP_ID)
  if (!key) return json({ error: 'keyA' }, 400)
  const statement = changeStatement(account, body.challenge, key.fingerprint, action, subject)
  const signer = await verifyDeviceSignature(body.proof, CHANGE_NAMESPACE, statement, env.PASSKEY_RP_ID, { verified: true })
  if (signer?.fingerprint !== key.fingerprint) return json({ error: 'proof' }, 403)

  const device = await env.DB.prepare(
    `SELECT id FROM device_keys WHERE key_a_fingerprint = ? AND account_id = ? AND state != 'revoked'`,
  )
    .bind(key.fingerprint, account)
    .first<{ id: string }>()
  if (!device) return json({ error: 'unconfirmed' }, 403)

  const spent = await env.DB.prepare(`DELETE FROM device_challenges WHERE nonce = ? AND account_id = ? AND expires_at > ?`)
    .bind(body.challenge, account, Date.now())
    .run()
  if ((spent.meta?.changes ?? 0) !== 1) return json({ error: 'challenge' }, 403)
  await audit(env, { team: null, actor: account, action: 'account.change', subject, detail: { action, by: device.id } }).run()
  return null
}

/// A name as the list shows it: without what `withoutUnshown` drops (bidi
/// controls and the like, which could make one name read as another), on
/// one line. Not cut short as a notice's is (`shownLabel`): the page wraps
/// a long name rather than hide which device it is. Bounded all the same;
/// an empty one is named by the page (crates/client `account_view`).
function listed(label: string): string {
  const plain = withoutUnshown(label).replace(/\s+/g, ' ').trim()
  return [...plain].slice(0, 120).join('').trim()
}

/// Everything the page lists. Revoked devices aren't listed: they can do
/// nothing, and their keys stay on record only so they can't come back.
async function overview(env: Env, account: string): Promise<Response> {
  const [who, devices, installs, runners, pairings] = await env.DB.batch([
    env.DB.prepare(`SELECT email FROM accounts WHERE id = ?`).bind(account),
    env.DB.prepare(
      `SELECT id, label, key_a, key_a_fingerprint, key_b_fingerprint, created_at, last_seen_at FROM device_keys
       WHERE account_id = ? AND state != 'revoked' ORDER BY created_at`,
    ).bind(account),
    env.DB.prepare(`SELECT id, platform, label, updated_at FROM devices WHERE account_id = ? ORDER BY updated_at DESC`).bind(account),
    // A billing member's teams list no runners, as `teams/runners` doesn't.
    env.DB.prepare(
      `SELECT n.id, n.name, n.host, n.install_key, t.name AS team, t.personal_of IS NOT NULL AS personal, m.role, d.last_seen_at,
         EXISTS (SELECT 1 FROM runner_roles r WHERE r.runner_id = n.id AND r.account_id = m.account_id AND r.role IN ('owner', 'admin')) AS runs_it
       FROM memberships m JOIN teams t ON t.id = m.team_id JOIN runners n ON n.team_id = t.id
       LEFT JOIN daemons d ON d.id = n.daemon_id
       WHERE m.account_id = ? AND m.role IN ('admin', 'member') ORDER BY t.personal_of IS NULL, t.name, n.name, n.created_at`,
    ).bind(account),
    env.DB.prepare(
      `SELECT d.id, d.label, d.last_seen_at FROM daemons d
       WHERE d.account_id = ? AND NOT EXISTS (SELECT 1 FROM runners n WHERE n.daemon_id = d.id) ORDER BY d.created_at DESC`,
    ).bind(account),
  ])
  type Device = { id: string; label: string; key_a: string; key_a_fingerprint: string; key_b_fingerprint: string | null; created_at: number; last_seen_at: number | null }
  type Install = { id: string; platform: string; label: string; updated_at: number }
  type Runner = {
    id: string
    name: string
    host: string | null
    install_key: string
    team: string
    personal: number
    role: string
    last_seen_at: number | null
    runs_it: number
  }
  type Pairing = { id: string; label: string; last_seen_at: number | null }
  // Names more than one listed runner has, compared as a person reads them.
  const named = new Map<string, number>()
  for (const r of runners.results as Runner[]) named.set(listed(r.name).toLowerCase(), (named.get(listed(r.name).toLowerCase()) ?? 0) + 1)
  return json({
    email: (who.results[0] as { email: string | null } | undefined)?.email ?? null,
    devices: (devices.results as Device[]).map(d => ({
      id: d.id,
      label: listed(d.label),
      kind: d.key_a.startsWith('sk-') ? 'browser' : d.key_b_fingerprint ? 'mac' : 'phone',
      // So the page can tell which row is the browser it is in.
      fingerprint: d.key_a_fingerprint,
      addedAt: d.created_at,
      lastSeenAt: d.last_seen_at,
    })),
    installs: (installs.results as Install[]).map(i => ({
      id: i.id,
      label: listed(i.label),
      kind: i.platform === 'fcm' ? 'android' : 'apple',
      lastSeenAt: i.updated_at,
    })),
    runners: [
      ...(runners.results as Runner[]).map(r => ({
        id: r.id,
        label: listed(r.name),
        team: r.personal ? null : r.team,
        lastSeenAt: r.last_seen_at,
        // Only a team admin removes a runner (`runners/remove`); a Member is
        // told so, and the route refuses them before any passkey is asked.
        removable: r.role === 'admin',
        // Who may invite a teammate to it (`runners/invitations/create`,
        // ov-1588): a team admin, or the runner's owner or admin. A personal
        // team has nobody else in it to invite.
        invites: !r.personal && (r.role === 'admin' || r.runs_it === 1),
        // Which machine it is (ov-1719): the host name it reported, and the
        // short install id `farcooler status` prints on it.
        host: r.host,
        installId: shortInstall(r.install_key),
        // Another listed runner has this name too, so the page says so.
        sharedName: (named.get(listed(r.name).toLowerCase()) ?? 0) > 1,
        // Who may rename it (`runners/rename`): as who may invite, in any team.
        renamable: r.role === 'admin' || r.runs_it === 1,
        pairing: false,
      })),
      ...(pairings.results as Pairing[]).map(p => ({
        id: p.id,
        label: listed(p.label),
        team: null,
        lastSeenAt: p.last_seen_at,
        removable: true,
        invites: false,
        host: null,
        installId: null,
        sharedName: false,
        renamable: false,
        pairing: true,
      })),
    ],
  })
}
