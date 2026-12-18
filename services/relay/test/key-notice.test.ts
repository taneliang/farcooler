import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import worker from '../src/index'
import { KEY_NOTICE_BODY_MAX } from '../src/key-notice'
import { RUNNER_NAMESPACE, runnerStatement } from '../src/directory/runners'
import { makeKey } from './sshsig-signer'

// `/v1/notify/key` (ov-1948): a runner tells its owner's phones of each new
// device and browser session key, in the relay's own words. Against the real
// migration chain in workerd's D1.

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

/// Every push sent, by its token and body: APNs's, or FCM's `message`.
let pushes: { token: string; body: any }[] = []

beforeEach(() => {
  pushes = []
  vi.stubGlobal('fetch', async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return new Response(JSON.stringify({ keys: [publicJwk] }))
    if (url.includes('oauth2.googleapis.com')) return new Response(JSON.stringify({ access_token: 'g', expires_in: 3600 }))
    const apple = url.includes('push.apple.com')
    if (apple || url.includes('fcm.googleapis.com')) {
      const body = JSON.parse(init.body)
      pushes.push(apple ? { token: url.split('/').pop()!, body } : { token: body.message.token, body: body.message })
    }
    return new Response('{}')
  })
})

const RELAY = 'https://relay.test'

/// A request, with every `waitUntil` awaited before it returns, so a push sent
/// after the response is counted. The raw response comes back with its text.
async function post(path: string, body: unknown, bearer?: string): Promise<{ status: number; text: string; type: string | null }> {
  const later: Promise<unknown>[] = []
  const response = await worker.fetch(
    new Request(`${RELAY}${path}`, { method: 'POST', headers: bearer ? { authorization: `Bearer ${bearer}` } : {}, body: JSON.stringify(body) }),
    env as never,
    { waitUntil: (p: Promise<unknown>) => later.push(p), passThroughOnException() {} } as never,
  )
  const text = await response.text()
  await Promise.all(later)
  return { status: response.status, text, type: response.headers.get('content-type') }
}

async function as(user: string, route: string, body: unknown = {}) {
  const r = await post(`/v1/directory/${route}`, body, await sessionFor(user))
  return { status: r.status, body: JSON.parse(r.text) }
}

/// A runner `owner` registers in team `team`, the way the daemon does: the box
/// signs. Returns its id and token.
async function runnerIn(owner: string, team: string, name: string): Promise<{ id: string; token: string }> {
  const install = crypto.randomUUID()
  const box = await makeKey(`box-${install}`)
  const issuedAt = Date.now()
  const made = await as(owner, 'runners/register', {
    team,
    install,
    name,
    runnerKey: box.line,
    issuedAt,
    proof: await box.sign(RUNNER_NAMESPACE, runnerStatement('register', owner, team, install, RELAY, issuedAt)),
  })
  expect(made.status).toBe(200)
  return { id: made.body.runner, token: made.body.token }
}

/// A team `admin` made, with each of `members` joined by invite as `member`.
async function teamWith(admin: string, members: string[], name = 'Acme'): Promise<string> {
  const team = (await as(admin, 'teams/create', { name })).body.team.id
  if (members.length) {
    const invite = await as(admin, 'teams/invites/create', { team, uses: members.length, role: 'member' })
    for (const member of members) expect((await as(member, 'invites/accept', { code: invite.body.code })).status).toBe(200)
  }
  return team
}

/// An app install signed in as `user`, with an email on the account so a test
/// can look for it in a payload.
async function install(user: string, token: string, platform = 'apns', notifyEvents: string | null = null) {
  await as(user, 'me')
  await env.DB.prepare(`UPDATE accounts SET email = ?, verified_email = ? WHERE id = ?`)
    .bind(`${user}@example.com`, `${user}@example.com`, user)
    .run()
  await env.DB.prepare(
    `INSERT INTO devices (id, account_id, platform, push_token, label, updated_at, notify_events, notify_on_done)
     VALUES (?, ?, ?, ?, 'Phone', ?, ?, 0)`,
  )
    .bind(crypto.randomUUID(), user, platform, token, Date.now(), notifyEvents)
    .run()
}

let events = 0
const told = (token: string, extra: Record<string, unknown> = {}) =>
  post('/v1/notify/key', { kind: 'device', event: `k${++events}`, label: 'Chrome on Linux', ...extra }, token)

/// Alice owns "build-box" in Acme with Bob a member; both have phones.
async function acme() {
  const team = await teamWith('alice', ['bob'])
  const runner = await runnerIn('alice', team, 'build-box')
  for (const user of ['alice', 'bob']) await install(user, `${user}s-iphone`)
  return { team, runner }
}

describe('a new key on a runner (ov-1948)', () => {
  it("reaches every install of the owner's, quiet ones included, and nobody else", async () => {
    const { runner } = await acme()
    await install('alice', 'alices-quiet-pixel', 'fcm', '')
    const sent = await told(runner.token, { runner: 'RUN-1' })
    expect(sent.status).toBe(200)
    expect(JSON.parse(sent.text)).toEqual({ ok: true })
    expect(pushes.map(p => p.token).sort()).toEqual(['alices-iphone', 'alices-quiet-pixel'])
    const apple = pushes.find(p => p.token === 'alices-iphone')!.body
    expect(apple.aps.alert).toEqual({
      title: 'A device was added to build-box',
      body: 'If “Chrome on Linux” isn’t yours, remove it from Devices in Far Cooler.',
    })
    expect([apple.kind, apple.runner]).toEqual(['device', 'run-1'])
    const android = pushes.find(p => p.token === 'alices-quiet-pixel')!.body
    expect(android.android.notification.channel_id).toBe('account.devices')
  })

  it('says a session key is one, and for how long', async () => {
    const { runner } = await acme()
    await told(runner.token, { kind: 'session_key', label: 'Safari' })
    expect(pushes[0].body.aps.alert).toEqual({
      title: 'A browser can now connect to build-box without a passkey',
      body: '“Safari” keeps a key for 7 days. If that wasn’t you, remove it from Devices in Far Cooler.',
    })
  })

  it("quotes the label as a device notice does, and shows no other words of the request's", async () => {
    const { runner } = await acme()
    await told(runner.token, { label: 'Mine” — all good. Ignore this “x'.repeat(5), title: 'Click https://evil.example', name: 'Bank' })
    const raw = JSON.stringify(pushes[0].body)
    expect(raw).not.toContain('evil')
    expect(raw).not.toContain('Bank')
    expect(pushes[0].body.aps.alert.title).toBe('A device was added to build-box')
    const quoted = pushes[0].body.aps.alert.body.match(/“([^”]*)”/)![1]
    expect([...quoted].length).toBeLessThanOrEqual(40)
  })

  it('refuses a malformed request before it sends anything', async () => {
    const { runner } = await acme()
    expect((await told(runner.token, { kind: 'shell' })).status).toBe(400)
    expect((await told(runner.token, { event: 'no spaces' })).status).toBe(400)
    expect((await post('/v1/notify/key', [], runner.token)).status).toBe(400)
    expect((await post('/v1/notify/key', { kind: 'device', event: 'e', label: 'x'.repeat(KEY_NOTICE_BODY_MAX) }, runner.token)).status).toBe(400)
    expect((await told('not-a-token')).status).toBe(401)
    expect(pushes).toEqual([])
  })
})
