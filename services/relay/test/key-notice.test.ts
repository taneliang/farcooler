import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import noticeSeal from '../../../test/fixtures/notice-seal.json'
import worker from '../src/index'
import { deleteOwned } from '../src/account'
import { NOTICE_BODY_MAX } from '../src/heartbeat-body'
import { RUNNER_NAMESPACE, runnerStatement } from '../src/directory/runners'
import { makeKey } from './sshsig-signer'
import { browser, iphone, retired, withWebPush } from './subscribed'

// `/v1/notify/key` (ov-1948): a runner tells its owner's browsers and iPhones
// (ov-2130) of each new device and browser session key: the relay's own words,
// and what the runner sealed. Against the real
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

/// Every push sent to an iPhone, by its token and body, and each browser woken.
let pushes: { token: string; body: any }[] = []
let wakes: string[] = []

beforeEach(() => {
  pushes = []
  wakes = []
  vi.stubGlobal('fetch', async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return new Response(JSON.stringify({ keys: [publicJwk] }))
    if (url.includes('push.apple.com')) pushes.push({ token: url.split('/').pop()!, body: JSON.parse(init.body) })
    else if (url.includes('push.services.mozilla.com')) wakes.push(url.split('/').pop()!)
    else if (url.includes('googleapis.com')) throw new Error('the retired apps are sent nothing')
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
    withWebPush as never,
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

/// An iPhone signed in as `user`, holding a session key, with an email on the
/// account so a test can look for it in a payload.
async function install(user: string, token: string) {
  await as(user, 'me')
  await env.DB.prepare(`UPDATE accounts SET email = ?, verified_email = ? WHERE id = ?`)
    .bind(`${user}@example.com`, `${user}@example.com`, user)
    .run()
  await iphone(user, token, [K])
}

/// What a runner sealed to `K`, and to some browser.
const K = `SHA256:${'A'.repeat(43)}`
const sealed = [{ k: `SHA256:${'B'.repeat(43)}`, c: 'X'.repeat(124) }, { k: K, c: noticeSeal.sealed }]
/// What `user`'s browser reads back on a wake.
const read = async (user: string) => JSON.parse((await post('/v1/account/notices', {}, await sessionFor(user))).text).notices as any[]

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

const DEVICE = { title: 'A device was added to one of your runners', body: 'If you didn’t add it, remove it on the web: Settings, then Devices.' }
const SESSION = { title: 'A browser or phone got a 7-day key to a runner', body: 'It can connect without a passkey. If that wasn’t you, remove it on the web: Settings, then Devices.' }

describe('a new key on a runner (ov-1948)', () => {
  it("reaches the owner's browsers and iPhones, and nobody else, nor a retired app", async () => {
    const { runner } = await acme()
    await install('alice', 'alices-ipad')
    for (const user of ['alice', 'bob']) await browser(user, `${user}s-laptop`)
    await retired('alice', 'alices-old-iphone')
    await retired('alice', 'alices-old-pixel', 'fcm')
    const sent = await told(runner.token, { sealed })
    expect(sent.status).toBe(200)
    expect(JSON.parse(sent.text)).toEqual({ ok: true })
    expect(pushes.map(p => p.token).sort()).toEqual(['alices-ipad', 'alices-iphone'])
    expect(wakes).toEqual(['alices-laptop'])
    // The relay's words, and this phone's own ciphertext for its extension to open.
    expect(pushes[0].body).toEqual({
      aps: { alert: DEVICE, sound: 'default', 'thread-id': 'device_added', 'mutable-content': 1 },
      fc: { kind: 'device_added', k: K, c: noticeSeal.sealed },
    })
    expect(await read('alice')).toEqual([{ id: expect.any(String), kind: 'device_added', ...DEVICE, createdAt: expect.any(Number), sealed }])
    expect(await read('bob')).toEqual([])
  })

  it('says a session key is one, and for how long, also from a runner that seals nothing', async () => {
    const { runner } = await acme()
    await browser('alice', 'alices-laptop')
    await told(runner.token, { kind: 'session_key', label: 'Safari' })
    expect(pushes[0].body).toEqual({ aps: { alert: SESSION, sound: 'default', 'thread-id': 'session_key_added' } })
    expect((await read('alice')).map(n => [n.kind, n.title, n.sealed])).toEqual([['session_key_added', SESSION.title, undefined]])
  })

  it("shows and keeps none of the request's words, an older runner's label included, and not the runner's name", async () => {
    const { runner } = await acme()
    await browser('alice', 'alices-laptop')
    await told(runner.token, { label: 'Lumbergh’s iPad', title: 'Click https://evil.example', name: 'Bank', runner: 'RUN-1', sealed: [...sealed, { k: 'Milton', c: 'Bolton' }] })
    const kept = await env.DB.prepare('SELECT * FROM account_notices').all()
    const raw = JSON.stringify([pushes, kept.results, await read('alice')])
    for (const word of ['Lumbergh', 'evil', 'Bank', 'RUN-1', 'run-1', 'Milton', 'Bolton', 'build-box']) expect(raw).not.toContain(word)
    expect(pushes).toHaveLength(1)
  })

  it('keeps and shows every one: a second key never stands in for the first', async () => {
    const { runner } = await acme()
    await browser('alice', 'alices-laptop')
    for (let n = 0; n < 3; n++) await told(runner.token, { sealed })
    expect((await read('alice')).map(n => n.kind)).toEqual(Array(3).fill('device_added'))
    // iOS puts one push in another's place by this header alone.
    const headers = vi.fn()
    vi.stubGlobal('fetch', async (_: any, init: any) => { headers(Object.keys(init.headers)); return new Response('{}') })
    await told(runner.token)
    expect(headers.mock.calls.flat(2)).not.toContain('apns-collapse-id')
    // A flood from a stolen token keeps the newest, and crowds out nothing of another kind.
    await told(runner.token, { kind: 'session_key' })
    for (let n = 0; n < 20; n++) await told(runner.token)
    const kinds = (await read('alice')).map(n => n.kind)
    expect([kinds.filter(k => k === 'device_added').length, kinds.filter(k => k === 'session_key_added').length]).toEqual([16, 1])
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_notices').first<{ n: number }>())!.n).toBe(17)
  })

  it('is never pushed out by another runner of the account', async () => {
    const { team, runner } = await acme()
    const other = await runnerIn('alice', team, 'other-box')
    await browser('alice', 'alices-laptop')
    await told(other.token, { sealed })
    for (let n = 0; n < 20; n++) await told(runner.token)
    expect((await read('alice')).filter(n => n.sealed)).toHaveLength(1)
  })

  it('outlives the runner’s pairing, so whoever added the key can’t take the notice back', async () => {
    const { runner } = await acme()
    await browser('alice', 'alices-laptop')
    await told(runner.token, { sealed })
    await post('/v1/heartbeat', { withdrawn: true, install: 'one' }, runner.token)
    const { id } = (await env.DB.prepare(`SELECT id FROM daemons WHERE account_id = 'alice'`).first<{ id: string }>())!
    expect(await deleteOwned(env as never, 'alice', 'daemons', id)).toBe(true)
    expect(await read('alice')).toHaveLength(1)
  })

  it('refuses a malformed request before it sends anything', async () => {
    const { runner } = await acme()
    for (const kind of ['shell', 'device_added', 'toString', 7]) expect((await told(runner.token, { kind })).status).toBe(400)
    expect((await told(runner.token, { event: 'no spaces' })).status).toBe(400)
    expect((await post('/v1/notify/key', [], runner.token)).status).toBe(400)
    expect((await post('/v1/notify/key', { kind: 'device', event: 'e', label: 'x'.repeat(NOTICE_BODY_MAX) }, runner.token)).status).toBe(400)
    expect((await told('not-a-token')).status).toBe(401)
    expect(pushes).toEqual([])
  })

  it('takes the most a runner seals', async () => {
    const { runner } = await acme()
    const most = Array.from({ length: 8 }, (_, n) => ({ k: `SHA256:${String(n).repeat(43)}`, c: 'x'.repeat(2900) }))
    expect((await told(runner.token, { sealed: most })).status).toBe(200)
    expect(pushes).toHaveLength(1)
  })
})
