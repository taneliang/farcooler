import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import worker from '../src/index'
import { REGISTER_NAMESPACE, registerStatement } from '../src/directory/devices'
import { parsePublicKey } from '../src/sshsig'
import { makeKey, type TestKey } from './sshsig-signer'

// A phone makes a new key (ov-569): the new key registers and is on the
// account at once (ov-1601), and removing the old key touches no other
// device. Phone builds from before ov-1601 still ask `devices/certify` and
// still name a `successor`; both are answered and change nothing. Against the
// real migration chain in workerd's D1.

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

async function sessionFor(user: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = { sub: user, iss: (env as any).WORKOS_ISSUER, client_id: (env as any).WORKOS_CLIENT_ID, sid: 's', iat: now, exp: now + 3600 }
  const header = base64Url(JSON.stringify({ alg: 'RS256', kid: 'test-key' }))
  const payload = base64Url(JSON.stringify(claims))
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signing.privateKey, new TextEncoder().encode(`${header}.${payload}`))
  return `${header}.${payload}.${base64Url(new Uint8Array(signature))}`
}

beforeEach(() => {
  vi.stubGlobal('fetch', async (input: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return new Response(JSON.stringify({ keys: [publicJwk] }))
    return new Response('{}')
  })
})

const routeEnv: any = { ...env, DEVICE_KEYS_ENFORCED: '1' }

async function as(user: string, route: string, body: unknown = {}): Promise<{ status: number; body: any }> {
  const response = await worker.fetch(
    new Request(`https://relay.test/v1/directory/${route}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await sessionFor(user)}` },
      body: JSON.stringify(body),
    }),
    routeEnv as never,
    { waitUntil() {}, passThroughOnException() {} } as never,
  )
  return { status: response.status, body: await response.json() }
}

async function fingerprint(key: TestKey): Promise<string> {
  return (await parsePublicKey(key.line))!.fingerprint
}

async function registered(user: string, key: TestKey, label = 'iPhone') {
  const challenge = (await as(user, 'devices/challenge')).body.challenge
  const statement = registerStatement(user, challenge, await fingerprint(key), null, null)
  return await as(user, 'devices/register', { label, challenge, keyA: key.line, proofA: await key.sign(REGISTER_NAMESPACE, statement) })
}

/// What a phone build from before ov-1601 asks after registering its new key:
/// a certificate from the old one. The relay no longer reads it.
async function certified(user: string, voucher: TestKey, scanned: TestKey) {
  return await as(user, 'devices/certify', { keyA: scanned.line, certificate: await voucher.sign('farcooler-certify-v1', scanned.line) })
}

async function states(user: string): Promise<Record<string, string>> {
  const me = await as(user, 'me')
  return Object.fromEntries(me.body.devices.map((d: any) => [d.id, d.state]))
}

async function teamWith(admin: string, members: string[]): Promise<string> {
  const team = (await as(admin, 'teams/create', { name: 'Acme' })).body.team.id
  const invite = await as(admin, 'teams/invites/create', { team, uses: members.length, role: 'member' })
  for (const member of members) expect((await as(member, 'invites/accept', { code: invite.body.code })).status).toBe(200)
  return team
}

async function listed(admin: string, team: string, user: string): Promise<string[]> {
  return (await as(admin, 'teams/members', { team })).body.members.find((m: any) => m.user === user).keys
}

describe('a phone whose key was revoked', () => {
  // The card's acceptance: a stolen session removed the phone, so its Key A
  // can never come back. A new key registers, is on the account at once, and
  // is listed to their team's admin again.
  it('makes a new key, registers it, and is listed again at once', async () => {
    const team = await teamWith('alice', ['bob'])
    const mac = await makeKey()
    const old = await makeKey()
    await registered('bob', mac, 'Mac')
    const phone = await registered('bob', old)
    expect((await as('bob', 'devices/revoke', { device: phone.body.device })).body.ok).toBe(true)
    // The old key is gone for good.
    expect((await registered('bob', old)).body).toEqual({ error: 'revoked' })
    expect(await listed('alice', team, 'bob')).toEqual([await fingerprint(mac)])

    const fresh = await makeKey()
    expect((await registered('bob', fresh)).body.state).toBe('trusted')
    expect(await listed('alice', team, 'bob')).toEqual([await fingerprint(mac), await fingerprint(fresh)])
  })
})

describe('a phone replacing a key that is still on the account', () => {
  it('goes through as an older phone build runs it, and touches no other device', async () => {
    const team = await teamWith('alice', ['bob'])
    const old = await makeKey()
    const mac = await makeKey()
    const phone = (await registered('bob', old)).body.device
    const macId = (await registered('bob', mac, 'Mac')).body.device
    const fresh = await makeKey()
    const next = (await registered('bob', fresh)).body.device

    // The older build's "certify the new key with the old one": already confirmed.
    const answer = await certified('bob', old, fresh)
    expect([answer.status, answer.body]).toEqual([409, { error: 'state', state: 'trusted' }])
    expect((await as('bob', 'devices/revoke', { device: phone, successor: next })).body).toEqual({ ok: true })

    expect(await states('bob')).toEqual({ [phone]: 'revoked', [macId]: 'trusted', [next]: 'trusted' })
    expect(new Set(await listed('alice', team, 'bob'))).toEqual(new Set([await fingerprint(mac), await fingerprint(fresh)]))
  })

  it('still refuses a successor that is not a device id, or the device itself, and revokes nothing', async () => {
    const old = await makeKey()
    const phone = (await registered('bob', old)).body.device
    expect((await as('bob', 'devices/revoke', { device: phone, successor: phone })).status).toBe(400)
    expect((await as('bob', 'devices/revoke', { device: phone, successor: 7 })).status).toBe(400)
    expect(await states('bob')).toEqual({ [phone]: 'trusted' })
  })
})
