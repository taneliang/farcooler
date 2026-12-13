import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import worker from '../src/index'
import { nameOf, withoutUnshown } from '../src/directory/common'
import { REGISTER_NAMESPACE, registerStatement } from '../src/directory/devices'
import { shownLabel } from '../src/directory/notices'
import { parsePublicKey } from '../src/sshsig'
import labels from '../../../test/fixtures/device-labels.json'
import { makeKey, type TestKey } from './sshsig-signer'

// Signing in is a device's whole standing on the account (ov-1601, which
// replaced ov-561's R-75 reset), and device names that can't masquerade
// (ov-560). Against the real migration chain in
// workerd's D1, as the other directory tests are.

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

/// Every push sent: APNs's alert, by token.
let pushes: { token: string; alert: { title: string; body: string } }[] = []

beforeEach(() => {
  vi.useRealTimers()
  pushes = []
  vi.stubGlobal('fetch', async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return new Response(JSON.stringify({ keys: [publicJwk] }))
    if (url.includes('push.apple.com')) pushes.push({ token: url.split('/').pop(), alert: JSON.parse(init.body).aps.alert })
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

/// A device signing in: a fresh challenge, signed, and its label.
async function signIn(user: string, key: TestKey, label = 'Phone', nodeKey: string | null = null): Promise<{ device: string; state: string }> {
  const challenge = (await as(user, 'devices/challenge')).body.challenge
  const statement = registerStatement(user, challenge, await fingerprint(key), null, nodeKey)
  const answer = await as(user, 'devices/register', {
    label,
    challenge,
    keyA: key.line,
    proofA: await key.sign(REGISTER_NAMESPACE, statement),
    ...(nodeKey ? { nodeKey } : {}),
  })
  expect(answer.status).toBe(200)
  return answer.body
}

async function remove(user: string, device: string) {
  expect((await as(user, 'devices/revoke', { device })).body.ok).toBe(true)
}

async function install(user: string, token: string) {
  await as(user, 'me')
  await env.DB.prepare(
    `INSERT INTO devices (id, account_id, platform, push_token, label, updated_at) VALUES (?, ?, 'apns', ?, 'Phone', ?)`,
  )
    .bind(crypto.randomUUID(), user, token, Date.now())
    .run()
}

async function rows(user: string): Promise<any[]> {
  return (await as(user, 'me')).body.devices
}

const pushedTitles = () => pushes.map(p => p.alert.title)

describe('signing in confirms a device (ov-1601)', () => {
  it('makes every device that signs in one of the account’s at once, and tells every app of each', async () => {
    await install('bob', 'bobs-iphone')
    const [phone, laptop, browser] = await Promise.all([makeKey(), makeKey(), makeKey()])
    pushes = []
    for (const [key, label] of [[phone, 'Phone'], [laptop, 'Laptop'], [browser, 'Browser']] as const) {
      expect((await signIn('bob', key, label)).state).toBe('trusted')
    }
    expect((await rows('bob')).map(d => d.state)).toEqual(['trusted', 'trusted', 'trusted'])
    // Announced as added, each one; there is no other kind of announcement.
    expect(pushedTitles()).toEqual(Array(3).fill('A device was added to your account'))
  })

  it('dates each device’s place on the account to its arrival', async () => {
    const now = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now })
    const { device } = await signIn('bob', await makeKey())
    const row = (await rows('bob')).find(d => d.id === device)
    expect(row.trustedAt).toBe(now)
    expect(row.trustedAt).toBe(row.createdAt)
    // Nothing of the old trust model is reported.
    for (const gone of ['trustReset', 'heldUntil', 'holdConfirmations', 'certifiedBy', 'certifiedAt']) expect(row).not.toHaveProperty(gone)
  })

  it('keeps a device on the account when every other one is removed, and a new one after that too', async () => {
    const [phone, laptop, tablet] = await Promise.all([makeKey(), makeKey(), makeKey()])
    const phoneId = (await signIn('bob', phone)).device
    const laptopId = (await signIn('bob', laptop)).device
    await remove('bob', phoneId)
    expect((await rows('bob')).find(d => d.id === laptopId).state).toBe('trusted')
    await remove('bob', laptopId)
    expect((await signIn('bob', tablet)).state).toBe('trusted')
    // A removed one never comes back by signing in again.
    const challenge = (await as('bob', 'devices/challenge')).body.challenge
    const statement = registerStatement('bob', challenge, await fingerprint(phone), null, null)
    const again = await as('bob', 'devices/register', { label: 'Phone', challenge, keyA: phone.line, proofA: await phone.sign(REGISTER_NAMESPACE, statement) })
    expect([again.status, again.body]).toEqual([409, { error: 'revoked' }])
  })

  it("leaves another account's devices alone", async () => {
    const aliceId = (await signIn('alice', await makeKey())).device
    await remove('bob', (await signIn('bob', await makeKey())).device)
    expect((await rows('alice')).find(d => d.id === aliceId).state).toBe('trusted')
  })
})

describe('a device label (ov-560)', () => {
  it('keeps the name it first registered with (R2)', async () => {
    await install('bob', 'bobs-iphone')
    const [mac, impostor] = await Promise.all([makeKey(), makeKey()])
    await signIn('bob', mac, 'Mac')
    const id = (await signIn('bob', impostor, 'Old Laptop')).device
    pushes = []
    await signIn('bob', impostor, 'Bob’s iPad')
    expect((await rows('bob')).find(d => d.id === id).label).toBe('Old Laptop')
    expect(pushes).toEqual([])
  })

  /// One table for every platform (`test/fixtures/device-labels.json`):
  /// AgentKit's and Android's tests read it too (R1).
  it.each(labels.cases)('is shown without what could masquerade: $why', (c: { label: string; shown: string; refused?: boolean }) => {
    expect(shownLabel(c.label)).toBe(c.shown)
    // Stored without it too: what `nameOf` keeps shows the same, and what it
    // refuses is never stored.
    const stored = nameOf(c.label)
    if (c.refused) {
      expect(stored).toBeNull()
    } else {
      expect(stored === null ? 'a device' : shownLabel(stored)).toBe(c.shown)
      if (stored !== null) expect(withoutUnshown(stored)).toBe(stored)
    }
  })

  it('is stored without bidi controls or zero-width characters', async () => {
    const id = (await signIn('bob', await makeKey(), 'iPad‮enod si​ ti')).device
    expect((await rows('bob')).find(d => d.id === id).label).toBe('iPadenod si ti')
  })
})
