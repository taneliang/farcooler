/// A person's devices and their public keys (ov-480 §3).
///
/// A device registers its Key A, and on a Mac its Key B, each with a signature
/// made by that key, so nobody can claim a key they don't hold. A fingerprint
/// belongs to one device in either slot, for good: a revoked key can't come
/// back as anyone's Key A or Key B. The node key is a Curve25519 key that
/// can't sign, so it can't be proven: it is stored as the device's word, and
/// never unique, because a uniqueness rule on an unproven key would let anyone
/// who saw yours block your registration (review S5).
///
/// Signing in is the whole of a device's standing on the account (the owner's
/// model, Dec 2, ov-1601): WorkOS's two-step sign-in or the team's enterprise
/// SSO decides who the person is, and a device that registers under that
/// session is one of their devices at once. There is no waiting state and no
/// device vouching for another. What a device can reach is decided elsewhere,
/// by each runner: it admits only keys in its own `authorized_keys`, put there
/// by its own CLI (`join`, `client enroll`), and the relay can only take
/// access away (ov-1588). Every new device is announced to every app on the
/// account, and removing one cuts it everywhere at once (`revokeDevice`).
///
/// Rows written before ov-1601 may still say `pending` or `certified`. They
/// are on the account like any other: every reader asks only whether a row is
/// revoked, and one that signs in again is written back as `trusted`.

import { json, type Env } from '../index'
import { recheckSignaling, runnersOfAccount } from '../signal'
import { parseDeviceKey, parsePublicKey, verifyDeviceSignature, verifySignature, type PublicKey } from '../sshsig'
import { audit, bodyOf, isConstraint, nameOf, requireUser } from './common'
import { deviceNotice, tellAccount } from './notices'

/// SSH signature namespace for a device proving it holds its keys, so a
/// signature made for one purpose can never be replayed as another. Grants
/// (phase 4) use `farcooler-grant-v1`.
export const REGISTER_NAMESPACE = 'farcooler-device-v1'

const NODE_KEY = /^nodekey:[0-9a-f]{64}$/

/// A challenge, as the relay mints it and as a device must sign it: 32 random
/// bytes in lowercase hex. The client refuses any other shape before signing
/// (`crates/client/src/device_keys.rs`), so a relay can't slip a line of its
/// own into the statement through it.
const CHALLENGE = /^[0-9a-f]{64}$/

/// How long a challenge may wait to be signed, and how many one account may
/// hold at once (two devices signing in together each need one).
export const CHALLENGE_TTL_MS = 5 * 60 * 1000
export const CHALLENGES_PER_ACCOUNT = 8

/// What a device's keys sign to prove it holds them. It names the account,
/// so a signature can't be lifted onto someone else's profile, and every key
/// the device claims.
///
/// It also names a challenge the relay chose and spends on use (ov-549), so
/// a proof registers once: a copy of it, from a log or a proxy, is refused.
export function registerStatement(
  account: string,
  challenge: string,
  keyA: string,
  keyB: string | null,
  node: string | null,
): string {
  return `farcooler register-device\naccount ${account}\nchallenge ${challenge}\nkey-a ${keyA}\nkey-b ${keyB ?? 'none'}\nnode ${node ?? 'none'}\n`
}

/// A fresh challenge for one of the signed-in person's devices to sign.
///
/// Answers `{challenge, expiresAt}`. Expired ones are dropped here, and an
/// account holding the most it may has its oldest dropped, so minting without
/// end costs the table nothing.
export async function deviceChallenge(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  // Per account, before any write. A device mints one per sign-in or launch,
  // so the limit (wrangler.toml) is far above that. Open with no binding, as
  // `AUTH_LIMIT` is: a local relay without one still registers devices.
  if (env.DEVICE_CHALLENGE_LIMIT && !(await env.DEVICE_CHALLENGE_LIMIT.limit({ key: account })).success) {
    return json({ error: 'slow down' }, 429)
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const challenge = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
  const now = Date.now()
  const expiresAt = now + CHALLENGE_TTL_MS
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM device_challenges WHERE expires_at <= ?`).bind(now),
    env.DB.prepare(
      `DELETE FROM device_challenges WHERE account_id = ?1 AND nonce IN (
         SELECT nonce FROM device_challenges WHERE account_id = ?1
         ORDER BY created_at DESC, nonce LIMIT -1 OFFSET ?2)`,
    ).bind(account, CHALLENGES_PER_ACCOUNT - 1),
    env.DB.prepare(`INSERT INTO device_challenges (nonce, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)`).bind(
      challenge,
      account,
      now,
      expiresAt,
    ),
  ])
  return json({ challenge, expiresAt })
}

/// Register this device's public keys under the signed-in person. It is one
/// of their devices from this moment: the answer's `state` is `trusted`.
///
/// Body: `label`, `challenge` (from `deviceChallenge`, unspent and unexpired),
/// `keyA`, `proofA` (an SSH signature by Key A over `registerStatement`), and
/// optionally `keyB` with `proofB`, and `nodeKey`. Registering the same keys
/// again, with a new challenge, answers with the same device, under the label
/// it first registered with; a key another profile holds, or one that was
/// revoked, is refused.
export async function registerDeviceKeys(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  if (!body) return json({ error: 'body' }, 400)
  const label = nameOf(body.label)
  if (!label) return json({ error: 'label' }, 400)

  // Key A may be a passkey on this channel's app host (ov-766). Key B is a
  // Mac's second key, and stays Ed25519.
  const keyA = await parseDeviceKey(body.keyA, env.PASSKEY_RP_ID)
  if (!keyA) return json({ error: 'keyA' }, 400)
  let keyB: PublicKey | null = null
  if (body.keyB !== undefined && body.keyB !== null) {
    keyB = await parsePublicKey(body.keyB)
    if (!keyB) return json({ error: 'keyB' }, 400)
    if (keyB.fingerprint === keyA.fingerprint) return json({ error: 'keyB' }, 400)
  }
  let node: string | null = null
  if (body.nodeKey !== undefined && body.nodeKey !== null) {
    if (typeof body.nodeKey !== 'string' || !NODE_KEY.test(body.nodeKey)) return json({ error: 'nodeKey' }, 400)
    node = body.nodeKey
  }

  if (typeof body.challenge !== 'string' || !CHALLENGE.test(body.challenge)) return json({ error: 'challenge' }, 400)
  const challenge = body.challenge
  const statement = registerStatement(account, challenge, keyA.fingerprint, keyB?.fingerprint ?? null, node)
  const signerA = await verifyDeviceSignature(body.proofA, REGISTER_NAMESPACE, statement, env.PASSKEY_RP_ID)
  if (signerA?.fingerprint !== keyA.fingerprint) return json({ error: 'proofA' }, 403)
  if (keyB) {
    const signerB = await verifySignature(body.proofB, REGISTER_NAMESPACE, statement)
    if (signerB?.fingerprint !== keyB.fingerprint) return json({ error: 'proofB' }, 403)
  }

  // Spent here, once the proof is good, by one DELETE whose change count
  // decides: of two requests carrying one challenge, exactly one gets past.
  // The account is in the WHERE, so a challenge minted for someone else is
  // nobody's here, and the statement named this account anyway.
  const spent = await env.DB.prepare(`DELETE FROM device_challenges WHERE nonce = ? AND account_id = ? AND expires_at > ?`)
    .bind(challenge, account, Date.now())
    .run()
  if ((spent.meta?.changes ?? 0) !== 1) return json({ error: 'challenge' }, 403)

  // Every device either key already belongs to, in either slot, revoked or not.
  const fingerprints = [keyA.fingerprint, ...(keyB ? [keyB.fingerprint] : [])]
  const holders = await env.DB.prepare(
    `SELECT DISTINCT d.id, d.account_id, d.state, d.node_key, d.key_a_fingerprint, d.key_b_fingerprint
     FROM device_fingerprints f JOIN device_keys d ON d.id = f.device_id
     WHERE f.fingerprint IN (?, ?)`,
  )
    .bind(keyA.fingerprint, keyB?.fingerprint ?? keyA.fingerprint)
    .all<{
      id: string
      account_id: string
      state: string
      node_key: string | null
      key_a_fingerprint: string
      key_b_fingerprint: string | null
    }>()
  if (holders.results.some(h => h.account_id !== account)) return json({ error: 'claimed' }, 409)
  if (holders.results.some(h => h.state === 'revoked')) return json({ error: 'revoked' }, 409)
  if (holders.results.length) {
    const same = holders.results[0]
    if (
      holders.results.length > 1 ||
      same.key_a_fingerprint !== keyA.fingerprint ||
      same.key_b_fingerprint !== (keyB?.fingerprint ?? null)
    ) {
      // A device's keys are what it registered with; new keys are a new
      // device, and that is announced.
      return json({ error: 'keys changed' }, 409)
    }
    // The label stays the one the device first registered with (ov-560 R2):
    // a rename would let a device the person already dismissed take the name
    // of one of theirs, with nothing announced. The node key is the device's
    // word, signed over just now by its own keys. A row from before ov-1601
    // that still says `pending` or `certified` is written back as `trusted`.
    // Guarded on not being revoked, so a removal that lands between the read
    // above and this write is never undone.
    const now = Date.now()
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE device_keys SET node_key = ?1, state = 'trusted', trusted_at = COALESCE(trusted_at, ?2)
         WHERE id = ?3 AND account_id = ?4 AND state != 'revoked'`,
      ).bind(node, now, same.id, account),
      ...(same.node_key === node
        ? []
        : [audit(env, { team: null, actor: account, action: 'device.node_changed', subject: same.id, detail: { node } })]),
    ])
    const row = await env.DB.prepare(`SELECT state FROM device_keys WHERE id = ?`).bind(same.id).first<{ state: string }>()
    if (row?.state === 'revoked') return json({ error: 'revoked' }, 409)
    return json({ device: same.id, state: 'trusted' })
  }

  const id = crypto.randomUUID()
  const now = Date.now()
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO device_keys (id, account_id, label, key_a, key_a_fingerprint, key_b, key_b_fingerprint, node_key,
                                  state, created_at, trusted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'trusted', ?9, ?9)`,
      ).bind(id, account, label, keyA.text, keyA.fingerprint, keyB?.text ?? null, keyB?.fingerprint ?? null, node, now),
      // One column for both slots: the schema itself refuses a key twice.
      ...fingerprints.map(fingerprint =>
        env.DB.prepare(`INSERT INTO device_fingerprints (fingerprint, device_id) VALUES (?, ?)`).bind(fingerprint, id),
      ),
      audit(env, {
        team: null,
        actor: account,
        action: 'device.registered',
        subject: id,
        detail: { label, keyA: keyA.fingerprint, keyB: keyB?.fingerprint ?? null },
      }),
    ])
  } catch (error) {
    // A key raced in under another device between the read and this write.
    if (isConstraint(error)) return json({ error: 'claimed' }, 409)
    throw error
  }
  // Every new device, announced to every app on the account: only the person
  // can tell theirs from one a stolen session added, and removing it is one
  // step on any of them (M1).
  await tellAccount(env, account, deviceNotice('added', label))
  return json({ device: id, state: 'trusted' })
}

/// What `devices/certify` answers now that no device vouches for another
/// (ov-1601). Native app builds from before then still ask it, the phone's
/// Make a New Key among them, and each takes this answer as "already
/// confirmed" and carries on. It writes nothing and checks no signature: a
/// device on the account answers 409 `{error: 'state', state: 'trusted'}`,
/// a removed one `state: 'revoked'`, and one the caller's account doesn't
/// hold (named by `device`, its id, or by `keyA`) a 404.
export async function certifyAnswer(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  let where: { column: 'id' | 'key_a_fingerprint'; value: string }
  if (typeof body?.device === 'string' && body.device) {
    where = { column: 'id', value: body.device }
  } else if (body?.keyA !== undefined) {
    const keyA = await parseDeviceKey(body.keyA, env.PASSKEY_RP_ID)
    if (!keyA) return json({ error: 'keyA' }, 400)
    where = { column: 'key_a_fingerprint', value: keyA.fingerprint }
  } else {
    return json({ error: 'device' }, 400)
  }
  const device = await env.DB.prepare(`SELECT state FROM device_keys WHERE ${where.column} = ? AND account_id = ?`)
    .bind(where.value, account)
    .first<{ state: string }>()
  if (!device) return json({ error: 'not found' }, 404)
  return json({ error: 'state', state: device.state === 'revoked' ? 'revoked' : 'trusted' }, 409)
}

/// Revoke one of the caller's devices. Its signaling sessions end now, on
/// every runner of the account, and every app on the account is told. The
/// revoked keys stay on record, so they can't be registered again; taking
/// them off runners is each runner's own CLI.
///
/// Body: `device`, its id. A `successor`, which native app builds from before
/// ov-1601 send when a phone replaces its key, is accepted and changes
/// nothing: no device depends on another any more, so there is nothing to
/// hand over.
export async function revokeDeviceKeys(request: Request, env: Env): Promise<Response> {
  const account = await requireUser(request, env)
  if (account instanceof Response) return account
  const body = await bodyOf(request)
  if (typeof body?.device !== 'string' || !body.device) return json({ error: 'device' }, 400)
  if (body.successor !== undefined && body.successor !== null) {
    if (typeof body.successor !== 'string' || !body.successor || body.successor === body.device) {
      return json({ error: 'successor' }, 400)
    }
  }
  return await revokeDevice(env, account, body.device)
}

/// `revokeDeviceKeys` once the request is read: also the web app's Remove,
/// after its passkey check (`account-web.ts`, ov-1549).
export async function revokeDevice(env: Env, account: string, id: string): Promise<Response> {
  const device = await env.DB.prepare(`SELECT state, label FROM device_keys WHERE id = ? AND account_id = ?`)
    .bind(id, account)
    .first<{ state: string; label: string }>()
  if (!device) return json({ error: 'not found' }, 404)
  if (device.state === 'revoked') return json({ ok: false })

  await env.DB.batch([
    env.DB.prepare(`UPDATE device_keys SET state = 'revoked', revoked_at = ?3 WHERE id = ?1 AND account_id = ?2`).bind(
      id,
      account,
      Date.now(),
    ),
    audit(env, { team: null, actor: account, action: 'device.revoked', subject: id }),
  ])
  // Its signaling sessions end now (ov-1541).
  await recheckSignaling(env, await runnersOfAccount(env, account))
  // A stolen session can remove devices too, so a removal is never silent.
  await tellAccount(env, account, deviceNotice('removed', device.label))
  return json({ ok: true })
}
