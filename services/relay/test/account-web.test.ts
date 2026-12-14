import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import worker from '../src/index'
import { CHANGE_NAMESPACE, changeStatement, type ChangeAction } from '../src/account-web'
import { REGISTER_NAMESPACE, registerStatement } from '../src/directory/devices'
import { grantId, grantKey, RUNNER_NAMESPACE, runnerKey, runnerStatement } from '../src/directory/runners'
import { parseDeviceKey } from '../src/sshsig'
import changes from './fixtures/account-change.json'
import passkeyFixture from './fixtures/passkey-proof.json'
import { makeKey, makePasskey, type PasskeyTweak, type TestPasskey } from './sshsig-signer'

// The web app's account page (ov-1549): the account's devices, installs and
// runners, and removing one or signing out everywhere, each only after a
// verified passkey signature from a device on the account. Through
// the routes, against the real migration chain in workerd's D1.
//
// Each refusal below is one check in `stepUp` or in a route: take the check
// out and its test goes green-to-red, because the change then happens.

const RP_ID = 'app.canary.farcooler.com'
const RELAY = 'https://relay.test'
/// A touch with the person verified: user present and user verified.
const VERIFIED: PasskeyTweak = { flags: 0x05 }

const signing = (await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
)) as CryptoKeyPair
const publicJwk = { ...(await crypto.subtle.exportKey('jwk', signing.publicKey)), kid: 'test-key' }

function base64Url(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

async function sessionFor(user: string, sid = `sid-${user}`): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = { sub: user, iss: (env as any).WORKOS_ISSUER, client_id: (env as any).WORKOS_CLIENT_ID, sid, iat: now, exp: now + 3600 }
  const header = base64Url(JSON.stringify({ alg: 'RS256', kid: 'test-key' }))
  const payload = base64Url(JSON.stringify(claims))
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signing.privateKey, new TextEncoder().encode(`${header}.${payload}`))
  return `${header}.${payload}.${base64Url(new Uint8Array(signature))}`
}

beforeEach(() => {
  vi.stubGlobal('fetch', async (input: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return new Response(JSON.stringify({ keys: [publicJwk] }))
    if (url.includes('/user_management/users/')) return new Response(JSON.stringify({ data: [], list_metadata: {} }))
    return new Response('{}')
  })
})

const canary: any = { ...env, PASSKEY_RP_ID: RP_ID }

async function post(path: string, user: string, body: unknown = {}): Promise<{ status: number; body: any }> {
  const response = await worker.fetch(
    new Request(`${RELAY}${path}`, { method: 'POST', headers: { authorization: `Bearer ${await sessionFor(user)}` }, body: JSON.stringify(body) }),
    canary as never,
    { waitUntil() {}, passThroughOnException() {} } as never,
  )
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}

const web = (user: string, route: string, body: unknown = {}) => post(`/v1/account/web/${route}`, user, body)
const directory = (user: string, route: string, body: unknown = {}) => post(`/v1/directory/${route}`, user, body)

async function fingerprint(key: TestPasskey): Promise<string> {
  return (await parseDeviceKey(key.line, RP_ID))!.fingerprint
}

/// A browser passkey of `user`'s on the directory, registered as the web app
/// registers one. Every one is on the account at once (ov-1601).
async function browser(user: string, label = 'Chrome on the studio Mac'): Promise<{ key: TestPasskey; id: string; state: string }> {
  const key = await makePasskey(RP_ID)
  const challenge = (await directory(user, 'devices/challenge')).body.challenge
  const statement = registerStatement(user, challenge, await fingerprint(key), null, null)
  const made = await directory(user, 'devices/register', { label, challenge, keyA: key.line, proofA: await key.sign(REGISTER_NAMESPACE, statement) })
  expect(made.status).toBe(200)
  return { key, id: made.body.device, state: made.body.state }
}

/// The body of one change: a fresh challenge, signed by `key` as `as`
/// says, over `action` and `subject` unless told to sign something else.
async function signed(
  user: string,
  key: TestPasskey,
  action: ChangeAction,
  subject: string | null,
  as: { tweak?: PasskeyTweak; account?: string; action?: ChangeAction; subject?: string | null; challenge?: string } = {},
): Promise<Record<string, unknown>> {
  const challenge = as.challenge ?? (await directory(user, 'devices/challenge')).body.challenge
  const statement = changeStatement(as.account ?? user, challenge, await fingerprint(key), as.action ?? action, as.subject === undefined ? subject : as.subject)
  return { challenge, keyA: key.line, proof: await key.sign(CHANGE_NAMESPACE, statement, 'sha512', as.tweak ?? VERIFIED) }
}

let installs = 0

/// A push install, as an app registers one.
async function install(user: string, label = 'Kim’s iPhone'): Promise<string> {
  const token = `${++installs}`.padStart(64, 'a')
  expect((await post('/v1/devices', user, { platform: 'apns', pushToken: token, label })).status).toBe(200)
  const row = await env.DB.prepare(`SELECT id FROM devices WHERE account_id = ? AND label = ?`).bind(user, label).first<{ id: string }>()
  return row!.id
}

/// A runner in `team`, registered as the daemon registers: the box signs.
async function runnerIn(user: string, team: string, name = 'Studio', host?: string): Promise<{ id: string; token: string; install: string }> {
  const install = `install-${++installs}`
  const box = await makeKey(`box-${install}`)
  const issuedAt = Date.now()
  const made = await directory(user, 'runners/register', {
    team,
    install,
    name,
    runnerKey: box.line,
    issuedAt,
    proof: await box.sign(RUNNER_NAMESPACE, runnerStatement('register', user, team, install, RELAY, issuedAt)),
    ...(host === undefined ? {} : { host }),
  })
  expect(made.status).toBe(200)
  return { id: made.body.runner, token: made.body.token, install }
}

/// A runner's beat, with its token.
async function beat(token: string, body: unknown): Promise<number> {
  const response = await worker.fetch(
    new Request(`${RELAY}/v1/heartbeat`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }),
    canary as never,
    { waitUntil() {}, passThroughOnException() {} } as never,
  )
  return response.status
}

async function teamOf(user: string): Promise<string> {
  return (await directory(user, 'teams/create', { name: `${user}’s team` })).body.team.id
}

async function installCount(id: string): Promise<number> {
  return (await env.DB.prepare(`SELECT COUNT(*) AS n FROM devices WHERE id = ?`).bind(id).first<{ n: number }>())!.n
}

describe('the statement a passkey signs', () => {
  it('is crates/web’s, byte for byte, in its own namespace', () => {
    expect(changes.namespace).toBe(CHANGE_NAMESPACE)
    for (const c of changes.cases) {
      const statement = changeStatement(passkeyFixture.account, passkeyFixture.challenge, passkeyFixture.exact.fingerprint, c.action as ChangeAction, c.subject)
      expect(statement).toBe(c.statement)
    }
  })
})

describe('the account overview', () => {
  it('lists the devices, installs and runners with name, kind and last seen, and never a token or a key', async () => {
    const own = await browser('alice', 'Firefox on a very long named workstation in the back office of the studio')
    const phone = await install('alice')
    const team = await teamOf('alice')
    const runner = await runnerIn('alice', team, 'Build box')
    await env.DB.prepare(`UPDATE device_keys SET last_seen_at = 1234 WHERE id = ?`).bind(own.id).run()

    const answer = await web('alice', 'overview')
    expect(answer.status).toBe(200)
    expect(answer.body.devices).toEqual([
      {
        id: own.id,
        label: 'Firefox on a very long named workstation in the back office of the studio',
        kind: 'browser',
        fingerprint: await fingerprint(own.key),
        addedAt: expect.any(Number),
        lastSeenAt: 1234,
      },
    ])
    expect(answer.body.installs).toEqual([{ id: phone, label: 'Kim’s iPhone', kind: 'apple', lastSeenAt: expect.any(Number) }])
    expect(answer.body.runners).toEqual([
      {
        id: runner.id,
        label: 'Build box',
        team: 'alice’s team',
        lastSeenAt: null,
        removable: true,
        invites: true,
        host: null,
        installId: (await runnerKey(runner.install)).slice(0, 8),
        sharedName: false,
        renamable: true,
        pairing: false,
      },
    ])
    const text = JSON.stringify(answer.body)
    expect(text).not.toContain(runner.token)
    expect(text).not.toContain(own.key.line.split(' ')[1])
    expect(text).not.toContain('a'.repeat(60))
  })

  it('shows a Member the team’s runners as not theirs to remove, and nobody else’s devices', async () => {
    await browser('alice')
    const team = await teamOf('alice')
    const runner = await runnerIn('alice', team)
    const invite = await directory('alice', 'teams/invites/create', { team, uses: 1, role: 'member' })
    expect((await directory('bob', 'invites/accept', { code: invite.body.code })).status).toBe(200)

    const answer = await web('bob', 'overview')
    expect(answer.body.devices).toEqual([])
    expect(answer.body.installs).toEqual([])
    expect(answer.body.runners).toEqual([expect.objectContaining({ id: runner.id, removable: false, invites: false })])
  })

  it('offers invitations (ov-1588) on a shared team’s runner to whoever may give one, and never on a personal one', async () => {
    const team = await teamOf('alice')
    const invite = await directory('alice', 'teams/invites/create', { team, uses: 1, role: 'member' })
    expect((await directory('bob', 'invites/accept', { code: invite.body.code })).status).toBe(200)
    const alices = await runnerIn('alice', team, 'Alice’s box')
    const bobs = await runnerIn('bob', team, 'Bob’s box')
    const personal = (await directory('bob', 'me')).body.teams.find((t: any) => t.personal).id
    const alone = await runnerIn('bob', personal, 'Laptop')

    const invites = async (user: string) =>
      Object.fromEntries((await web(user, 'overview')).body.runners.map((r: any) => [r.id, r.invites]))
    // A Member may invite to the runner they own, and not to someone else's.
    expect(await invites('bob')).toEqual({ [alices.id]: false, [bobs.id]: true, [alone.id]: false })
    // A team admin may invite to any of the team's.
    expect(await invites('alice')).toEqual({ [alices.id]: true, [bobs.id]: true })
  })

  it('needs a session', async () => {
    const response = await worker.fetch(new Request(`${RELAY}/v1/account/web/overview`, { method: 'POST', body: '{}' }), canary as never)
    expect(response.status).toBe(401)
  })
})

describe('removing an app install', () => {
  it('stops its pushes once a confirmed passkey signs for it, with the person verified', async () => {
    const { key } = await browser('alice')
    const phone = await install('alice')
    expect((await web('alice', 'installs/remove', { install: phone, ...(await signed('alice', key, 'remove-install', phone)) })).body).toEqual({ ok: true })
    expect(await installCount(phone)).toBe(0)
    const line = await env.DB.prepare(`SELECT detail FROM audit WHERE action = 'account.change' AND subject = ?`).bind(phone).first<{ detail: string }>()
    expect(JSON.parse(line!.detail)).toMatchObject({ action: 'remove-install' })
  })

  it('is refused with no proof, or a proof that is not a verified touch', async () => {
    const { key } = await browser('alice')
    const phone = await install('alice')
    const bare = await signed('alice', key, 'remove-install', phone)
    expect((await web('alice', 'installs/remove', { install: phone, ...bare, proof: undefined })).body).toEqual({ error: 'proof' })
    // A touch alone, with nobody verified.
    const touched = await signed('alice', key, 'remove-install', phone, { tweak: { flags: 0x01 } })
    expect((await web('alice', 'installs/remove', { install: phone, ...touched })).status).toBe(403)
    expect(await installCount(phone)).toBe(1)
  })

  it('is refused for a proof over another change, subject or account', async () => {
    const { key } = await browser('alice')
    const phone = await install('alice')
    const other = await install('alice', 'Old iPad')
    for (const as of [{ action: 'sign-out-everywhere' as const, subject: null }, { subject: other }, { account: 'mallory' }]) {
      const body = await signed('alice', key, 'remove-install', phone, as)
      expect((await web('alice', 'installs/remove', { install: phone, ...body })).body).toEqual({ error: 'proof' })
    }
    expect(await installCount(phone)).toBe(1)
  })

  // ov-1601: a second browser is on the account the moment it signs in, so
  // its passkey makes changes like the first one's.
  it('is made by any browser on the account, the second one included', async () => {
    await browser('alice')
    const second = await browser('alice', 'Second browser')
    expect(second.state).toBe('trusted')
    const phone = await install('alice')
    expect((await web('alice', 'installs/remove', { install: phone, ...(await signed('alice', second.key, 'remove-install', phone)) })).body).toEqual({ ok: true })
    expect(await installCount(phone)).toBe(0)
  })

  it('is refused for a passkey that was removed, or is another account’s', async () => {
    const kept = await browser('alice')
    const removed = await browser('alice', 'Second browser')
    const phone = await install('alice')
    expect((await directory('alice', 'devices/revoke', { device: removed.id })).body).toEqual({ ok: true })
    expect((await web('alice', 'installs/remove', { install: phone, ...(await signed('alice', removed.key, 'remove-install', phone)) })).body).toEqual({
      error: 'unconfirmed',
    })
    expect(kept.state).toBe('trusted')

    const mallory = await browser('mallory')
    expect((await web('alice', 'installs/remove', { install: phone, ...(await signed('alice', mallory.key, 'remove-install', phone)) })).body).toEqual({
      error: 'unconfirmed',
    })
    expect(await installCount(phone)).toBe(1)
  })

  it('spends the challenge: a proof makes one change', async () => {
    const { key } = await browser('alice')
    const phone = await install('alice')
    const body = { install: phone, ...(await signed('alice', key, 'remove-install', phone)) }
    expect((await web('alice', 'installs/remove', body)).body).toEqual({ ok: true })
    expect((await web('alice', 'installs/remove', body)).body).toEqual({ error: 'challenge' })
    // Another account's challenge is nobody's here.
    const bobs = (await directory('bob', 'devices/challenge')).body.challenge
    const again = await install('alice', 'Again')
    expect((await web('alice', 'installs/remove', { install: again, ...(await signed('alice', key, 'remove-install', again, { challenge: bobs })) })).body).toEqual({
      error: 'challenge',
    })
    expect(await installCount(again)).toBe(1)
  })

  it('never removes another account’s install', async () => {
    const { key } = await browser('alice')
    const bobs = await install('bob')
    expect((await web('alice', 'installs/remove', { install: bobs, ...(await signed('alice', key, 'remove-install', bobs)) })).status).toBe(404)
    expect(await installCount(bobs)).toBe(1)
  })
})

describe('removing a device', () => {
  it('revokes its keys after the passkey check, and not without it', async () => {
    const own = await browser('alice')
    const other = await browser('alice', 'Laptop')
    await env.DB.prepare(`UPDATE device_keys SET state = 'certified', certified_by = ? WHERE id = ?`).bind(own.id, other.id).run()

    const unsigned = await signed('alice', own.key, 'remove-device', other.id, { tweak: { flags: 0x01 } })
    expect((await web('alice', 'devices/remove', { device: other.id, ...unsigned })).status).toBe(403)
    const state = () => env.DB.prepare(`SELECT state FROM device_keys WHERE id = ?`).bind(other.id).first<{ state: string }>()
    expect((await state())?.state).toBe('certified')

    expect((await web('alice', 'devices/remove', { device: other.id, ...(await signed('alice', own.key, 'remove-device', other.id)) })).body.ok).toBe(true)
    expect((await state())?.state).toBe('revoked')
    expect((await web('alice', 'overview')).body.devices.map((d: any) => d.id)).toEqual([own.id])
  })
})

// ov-1561: every removal is scoped to the signed-in account. Account B,
// with a verified passkey of its own, gets the same 404 as for nothing at
// all, and A's device, install and runner stay. Each was seen failing first
// with its account scope taken out of the query (the commit names which).
describe('another account removing yours', () => {
  async function alicesThings() {
    const own = await browser('alice')
    const laptop = await browser('alice', 'Alice’s laptop')
    const phone = await install('alice')
    const runner = await runnerIn('alice', await teamOf('alice'))
    expect((await post('/v1/daemons', 'alice', { label: 'Old Mac mini' })).status).toBe(200)
    const pairing = (await web('alice', 'overview')).body.runners.find((r: any) => r.pairing).id
    return { own, laptop, phone, runner, pairing }
  }
  const asBob = async (route: string, field: string, id: string, action: ChangeAction) => {
    const bob = await browser('bob', 'Bob’s browser')
    return await web('bob', route, { [field]: id, ...(await signed('bob', bob.key, action, id)) })
  }
  /// Whether bob's passkey was asked for anything: a stranger to a runner is
  /// told nothing before a touch, as a Member is (`removeRunnerRoute`).
  const bobSigned = async () =>
    (await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit WHERE action = 'account.change' AND actor = 'bob'`).first<{ n: number }>())!.n

  it('gets 404 for a device, and it stays on the account', async () => {
    const { laptop } = await alicesThings()
    expect(await asBob('devices/remove', 'device', laptop.id, 'remove-device')).toEqual({ status: 404, body: { error: 'not found' } })
    const row = await env.DB.prepare(`SELECT state FROM device_keys WHERE id = ?`).bind(laptop.id).first<{ state: string }>()
    expect(row?.state).toBe('trusted')
    expect((await web('alice', 'overview')).body.devices.map((d: any) => d.id)).toContain(laptop.id)
  })

  it('gets 404 for an app install, and it still gets pushes', async () => {
    const { phone } = await alicesThings()
    expect(await asBob('installs/remove', 'install', phone, 'remove-install')).toEqual({ status: 404, body: { error: 'not found' } })
    expect(await installCount(phone)).toBe(1)
  })

  it('gets 404 for a runner before any passkey is asked, and it keeps its token', async () => {
    const { runner } = await alicesThings()
    expect(await asBob('runners/remove', 'runner', runner.id, 'remove-runner')).toEqual({ status: 404, body: { error: 'not found' } })
    expect(await bobSigned()).toBe(0)
    const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM runners n JOIN daemons d ON d.id = n.daemon_id WHERE n.id = ?`).bind(runner.id).first<{ n: number }>()
    expect(left?.n).toBe(1)
  })

  it('gets 404 for an older pairing before any passkey is asked, and its token stays', async () => {
    const { pairing } = await alicesThings()
    expect(await asBob('runners/remove', 'pairing', pairing, 'remove-pairing')).toEqual({ status: 404, body: { error: 'not found' } })
    expect(await bobSigned()).toBe(0)
    const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM daemons WHERE id = ?`).bind(pairing).first<{ n: number }>()
    expect(left?.n).toBe(1)
  })
})

// ov-1561: removing the browser you are using, when it is the account's only
// device, is allowed, and leaves a way back in: the session still stands,
// the removed passkey can't come back, and a new passkey made under the same
// sign-in is on the account at once (ov-1601) and makes changes. The sheet
// says so before the touch (crates/client `account_view`).
describe('removing this browser, the account’s last device', () => {
  it('leaves a way back in: sign in again and a new passkey is on the account', async () => {
    const here = await browser('alice')
    const phone = await install('alice')
    expect((await web('alice', 'devices/remove', { device: here.id, ...(await signed('alice', here.key, 'remove-device', here.id)) })).body).toEqual({ ok: true })
    const after = await web('alice', 'overview')
    expect(after.status).toBe(200)
    expect(after.body.devices).toEqual([])

    // The removed passkey makes no change, and can't be registered again.
    expect((await web('alice', 'installs/remove', { install: phone, ...(await signed('alice', here.key, 'remove-install', phone)) })).body).toEqual({
      error: 'unconfirmed',
    })
    const challenge = (await directory('alice', 'devices/challenge')).body.challenge
    const again = registerStatement('alice', challenge, await fingerprint(here.key), null, null)
    expect(
      (await directory('alice', 'devices/register', { label: 'Again', challenge, keyA: here.key.line, proofA: await here.key.sign(REGISTER_NAMESPACE, again) })).body,
    ).toEqual({ error: 'revoked' })

    // The way back: a new passkey, as the page makes one after signing in.
    const fresh = await browser('alice', 'Chrome on the studio Mac')
    expect(fresh.state).toBe('trusted')
    expect((await web('alice', 'installs/remove', { install: phone, ...(await signed('alice', fresh.key, 'remove-install', phone)) })).body).toEqual({ ok: true })
    expect((await web('alice', 'overview')).body.devices.map((d: any) => d.id)).toEqual([fresh.id])
  })
})

describe('removing a runner', () => {
  it('takes a team admin’s runner and its token, after the passkey check', async () => {
    const { key } = await browser('alice')
    const runner = await runnerIn('alice', await teamOf('alice'))
    const touched = await signed('alice', key, 'remove-runner', runner.id, { tweak: { flags: 0x01 } })
    expect((await web('alice', 'runners/remove', { runner: runner.id, ...touched })).status).toBe(403)

    expect((await web('alice', 'runners/remove', { runner: runner.id, ...(await signed('alice', key, 'remove-runner', runner.id)) })).body).toEqual({ ok: true })
    const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM runners WHERE id = ?`).bind(runner.id).first<{ n: number }>()
    expect(left?.n).toBe(0)
  })

  it('tells a Member why not, before asking for a passkey', async () => {
    await browser('alice')
    const team = await teamOf('alice')
    const runner = await runnerIn('alice', team)
    const invite = await directory('alice', 'teams/invites/create', { team, uses: 1, role: 'member' })
    await directory('bob', 'invites/accept', { code: invite.body.code })
    const bobs = await browser('bob')

    const answer = await web('bob', 'runners/remove', { runner: runner.id, ...(await signed('bob', bobs.key, 'remove-runner', runner.id)) })
    expect(answer).toEqual({ status: 403, body: { error: 'not_admin' } })
    const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM runners WHERE id = ?`).bind(runner.id).first<{ n: number }>()
    expect(left?.n).toBe(1)
    // And a stranger learns nothing about it.
    const carol = await browser('carol')
    expect((await web('carol', 'runners/remove', { runner: runner.id, ...(await signed('carol', carol.key, 'remove-runner', runner.id)) })).status).toBe(404)
  })

  it('revokes an older pairing of the account’s own', async () => {
    const { key } = await browser('alice')
    const paired = await post('/v1/daemons', 'alice', { label: 'Old Mac mini' })
    expect(paired.status).toBe(200)
    const pairing = (await web('alice', 'overview')).body.runners.find((r: any) => r.pairing).id
    expect((await web('alice', 'runners/remove', { pairing, ...(await signed('alice', key, 'remove-runner', pairing)) })).body).toEqual({ error: 'proof' })
    expect((await web('alice', 'runners/remove', { pairing, ...(await signed('alice', key, 'remove-pairing', pairing)) })).body).toEqual({ ok: true })
    expect((await web('alice', 'overview')).body.runners).toEqual([])
  })
})

// ov-1719: which machine each runner row is, and renaming one in place.
describe('telling runners apart', () => {
  it('folds the install id as crates/daemon `stable_host_id` does', () => {
    // The same values as service.rs `stable_host_id_matches_the_relays_grant_id`.
    expect(grantId('0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')).toBe('3136216a-0008-001f-1d00-020006480403')
    expect(grantId('install-1')).toBe('696e7374-616c-6c2d-3100-000000000000')
  })

  it('keeps each runner’s grant key and host, and lists them with its short install id', async () => {
    const team = await teamOf('alice')
    const runner = await runnerIn('alice', team, 'Studio', 'studio.local')
    const row = await env.DB.prepare(`SELECT grant_key, host FROM runners WHERE id = ?`).bind(runner.id).first<{ grant_key: string; host: string }>()
    expect(row).toEqual({ grant_key: await grantKey(runner.install), host: 'studio.local' })
    const listed = (await directory('alice', 'teams/runners', { team })).body.runners[0]
    expect(listed).toMatchObject({ host: 'studio.local', installId: (await runnerKey(runner.install)).slice(0, 8), grantKey: await grantKey(runner.install) })
    expect(JSON.stringify(listed)).not.toContain(runner.install)
  })

  it('drops a host that isn’t a plain host name', async () => {
    const runner = await runnerIn('alice', await teamOf('alice'), 'Studio', 'studio\nevil')
    expect((await web('alice', 'overview')).body.runners.find((r: any) => r.id === runner.id).host).toBeNull()
  })

  it('learns the grant key of a runner registered before it was kept, from its next beat, and only for its own install', async () => {
    const runner = await runnerIn('alice', await teamOf('alice'))
    await env.DB.prepare(`UPDATE runners SET grant_key = NULL WHERE id = ?`).bind(runner.id).run()
    const key = async () => (await env.DB.prepare(`SELECT grant_key FROM runners WHERE id = ?`).bind(runner.id).first<{ grant_key: string | null }>())!.grant_key
    expect(await beat(runner.token, { beatEvery: 300, install: 'someone-elses-install' })).toBe(200)
    expect(await key()).toBeNull()
    expect(await beat(runner.token, { beatEvery: 300, install: runner.install })).toBe(200)
    expect(await key()).toBe(await grantKey(runner.install))
  })

  it('says when two listed runners share a name', async () => {
    const team = await teamOf('alice')
    const a = await runnerIn('alice', team, 'studio')
    const b = await runnerIn('alice', team, 'Studio')
    const c = await runnerIn('alice', team, 'laptop')
    const shared = Object.fromEntries((await web('alice', 'overview')).body.runners.map((r: any) => [r.id, r.sharedName]))
    expect(shared).toEqual({ [a.id]: true, [b.id]: true, [c.id]: false })
  })

  it('renames a runner in place for its team’s admin, with no passkey', async () => {
    const team = await teamOf('alice')
    const runner = await runnerIn('alice', team, 'Studio')
    expect(await web('alice', 'runners/rename', { runner: runner.id, name: '  Studio Mini ' })).toEqual({ status: 200, body: { ok: true, name: 'Studio Mini' } })
    expect((await web('alice', 'overview')).body.runners[0].label).toBe('Studio Mini')
    const audit = await env.DB.prepare(`SELECT detail FROM audit WHERE action = 'runner.renamed' AND subject = ?`).bind(runner.id).first<{ detail: string }>()
    expect(JSON.parse(audit!.detail)).toEqual({ from: 'Studio', to: 'Studio Mini' })
  })

  it('refuses a name another runner in the team has, whatever its case', async () => {
    const team = await teamOf('alice')
    await runnerIn('alice', team, 'Studio')
    const other = await runnerIn('alice', team, 'Laptop')
    expect(await web('alice', 'runners/rename', { runner: other.id, name: 'studio' })).toEqual({ status: 409, body: { error: 'name_taken' } })
    expect(await env.DB.prepare(`SELECT name FROM runners WHERE id = ?`).bind(other.id).first()).toEqual({ name: 'Laptop' })
  })

  it('lets a Member rename the runner they own, and not someone else’s; a stranger learns nothing', async () => {
    const team = await teamOf('alice')
    const invite = await directory('alice', 'teams/invites/create', { team, uses: 1, role: 'member' })
    await directory('bob', 'invites/accept', { code: invite.body.code })
    const alices = await runnerIn('alice', team, 'Alice’s box')
    const bobs = await runnerIn('bob', team, 'Bob’s box')
    expect((await web('bob', 'runners/rename', { runner: bobs.id, name: 'Bob’s Mac' })).status).toBe(200)
    expect(await web('bob', 'runners/rename', { runner: alices.id, name: 'Mine now' })).toEqual({ status: 403, body: { error: 'not_admin' } })
    expect((await web('carol', 'runners/rename', { runner: alices.id, name: 'x' })).status).toBe(404)
    const renamable = Object.fromEntries((await web('bob', 'overview')).body.runners.map((r: any) => [r.id, r.renamable]))
    expect(renamable).toEqual({ [alices.id]: false, [bobs.id]: true })
  })

  it('refuses an empty or overlong name', async () => {
    const runner = await runnerIn('alice', await teamOf('alice'))
    for (const name of ['', '   ', 'x'.repeat(81), 7]) {
      expect(await web('alice', 'runners/rename', { runner: runner.id, name })).toEqual({ status: 400, body: { error: 'name' } })
    }
  })
})

describe('signing out everywhere', () => {
  it('ends every session and push install after the passkey check, and not without it', async () => {
    const { key } = await browser('alice')
    const phone = await install('alice')
    const touched = await signed('alice', key, 'sign-out-everywhere', null, { tweak: { flags: 0x01 } })
    expect((await web('alice', 'signout-all', touched)).status).toBe(403)
    expect((await web('alice', 'overview')).status).toBe(200)

    const answer = await web('alice', 'signout-all', await signed('alice', key, 'sign-out-everywhere', null))
    expect(answer.status).toBe(200)
    expect(answer.body.ok).toBe(true)
    expect(await installCount(phone)).toBe(0)
    expect((await web('alice', 'overview')).status).toBe(401)
  })
})
