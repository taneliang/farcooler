// The iPhone app's pushes (ov-2075): what the relay hands Apple is its own
// fixed words and the ciphertext sealed to that phone, and nothing else.

import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import noticeSeal from '../../../test/fixtures/notice-seal.json'
import worker from '../src/index'
import { tellConnected } from '../src/connect'

const base64Url = (value: string | Uint8Array) => {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}
const signing = (await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
)) as CryptoKeyPair
const publicJwk = { ...(await crypto.subtle.exportKey('jwk', signing.publicKey)), kid: 'test-key' }
const apple = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
const p8 = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('pkcs8', apple.privateKey) as ArrayBuffer)))
const TOPIC = 'com.farcooler.ios.canary'
const bindings: Record<string, unknown> = {
  ...env, CHANNEL: 'canary',
  APNS_KEY_P8: `-----BEGIN PRIVATE KEY-----\n${p8}\n-----END PRIVATE KEY-----`, APNS_KEY_ID: 'KEY1234567', APNS_TEAM_ID: 'TEAM123456', APNS_TOPIC: TOPIC,
  WEB_PUSH_PUBLIC_KEY: undefined, WEB_PUSH_PRIVATE_JWK: undefined,
}

async function sessionFor(user: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = { sub: user, iss: (env as any).WORKOS_ISSUER, client_id: (env as any).WORKOS_CLIENT_ID, sid: 'session_test', iat: now, exp: now + 3600 }
  const text = `${base64Url(JSON.stringify({ alg: 'RS256', kid: 'test-key' }))}.${base64Url(JSON.stringify(claims))}`
  return `${text}.${base64Url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signing.privateKey, new TextEncoder().encode(text))))}`
}
async function post(path: string, body: unknown, bearer?: string, over: Record<string, unknown> = {}): Promise<{ status: number; body: any }> {
  const response = await worker.fetch(
    new Request(`https://relay.test${path}`, { method: 'POST', headers: bearer ? { authorization: `Bearer ${bearer}` } : {}, body: JSON.stringify(body) }),
    { ...bindings, ...over } as never,
  )
  return { status: response.status, body: await response.json() }
}

const ALICE = 'app-alice'
const BOB = 'app-bob'
const PHONE = 'a1'.repeat(32)
const IPAD = 'b2'.repeat(32)
const K = `SHA256:${'A'.repeat(43)}`
const OTHER = `SHA256:${'B'.repeat(43)}`
const SECRET = 's'.repeat(43)
const OTHER_SECRET = 't'.repeat(43)
/// To the phone and, first, to some browser.
const sealed = [{ k: OTHER, c: 'X'.repeat(124) }, { k: K, c: noticeSeal.sealed }]
/// What a runner says in the clear beside it, which no push of ours may carry.
const CLEAR = { title: 'ov-1899 needs your decision', subtitle: '7-day session keys', task: 'ov-1899', label: 'SECRET-LABEL' }

const add = async (user: string, more: object = {}, over = {}) =>
  await post('/v1/account/apns/add', { token: PHONE, environment: 'production', keys: [K], ...more }, await sessionFor(user), over)
const rows = async () => (await env.DB.prepare('SELECT token, account_id, environment, keys FROM app_push ORDER BY token').all<Record<string, string>>()).results

interface Push { url: string; headers: Headers; text: string; body: any }
let pushes: Push[]
let answer: (push: Push) => Response
let runner: string
const says = async (body: object, token = runner, over = {}) => (await post('/v1/notify', { kind: 'count', install: 'one', ...body }, token, over)).body

beforeEach(async () => {
  for (const table of ['daemons', 'account_notices', 'web_push', 'web_push_refusals', 'app_push', 'devices']) await env.DB.prepare(`DELETE FROM ${table}`).run()
  pushes = []
  answer = () => new Response(null, { status: 200 })
  vi.stubGlobal('fetch', async (input: any, init: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return Response.json({ keys: [publicJwk] })
    if (!url.includes('push.apple.com')) return new Response(null, { status: 201 })
    const push = { url, headers: new Headers(init.headers), text: String(init.body), body: JSON.parse(init.body) }
    pushes.push(push)
    return answer(push)
  })
  runner = (await post('/v1/daemons', { label: 'box' }, await sessionFor(ALICE))).body.token
})

describe('a sealed notice through APNs', () => {
  it('carries the relay’s words and this phone’s ciphertext, and nothing the runner said in the clear', async () => {
    await add(ALICE)
    expect((await says({ ...CLEAR, kind: 'decision', needsYou: 1, web: 'needs', sealed })).web).toEqual({ taken: 1, refused: 0 })
    expect(pushes).toHaveLength(1)
    const [{ url, headers, text, body }] = pushes as [Push]
    expect(url).toBe(`https://api.push.apple.com/3/device/${PHONE}`)
    expect(body).toEqual({
      aps: { alert: { title: 'Far Cooler', body: 'Something needs your attention.' }, sound: 'default', 'thread-id': 'needs_you', 'mutable-content': 1 },
      fc: { kind: 'needs_you', k: K, c: noticeSeal.sealed },
    })
    for (const words of [...Object.values(CLEAR), OTHER]) expect(text + [...headers].join()).not.toContain(words)
    expect(headers.get('apns-topic')).toBe(TOPIC)
    expect(headers.get('apns-push-type')).toBe('alert')
    // The newest of a runner's takes its last one's place; Apple allows 64 bytes.
    expect(headers.get('apns-collapse-id')).toMatch(/^needs_you:[0-9a-f]{32}$/)
    expect(Number(headers.get('apns-expiration'))).toBeGreaterThan(Date.now() / 1000 + 3600)
    // Signed by the owner's key.
    const [head, claims, signature] = headers.get('authorization')!.replace('bearer ', '').split('.')
    const raw = Uint8Array.from(atob(signature!.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, apple.publicKey, raw, new TextEncoder().encode(`${head}.${claims}`))).toBe(true)
  })

  it('is as big as Apple takes at the largest a runner seals', async () => {
    await add(ALICE)
    await says({ needsYou: 1, web: 'needs', sealed: [{ k: K, c: 'x'.repeat(2900) }] })
    expect(pushes[0]!.body.fc.c).toHaveLength(2900)
    expect(new TextEncoder().encode(pushes[0]!.text).length).toBeLessThanOrEqual(4096)
  })

  it('goes to each phone by its own keys, and to the service that made its token', async () => {
    await add(ALICE)
    await add(ALICE, { token: IPAD, environment: 'development', keys: [] })
    await says({ needsYou: 1, web: 'needs', sealed })
    const [phone, ipad] = [PHONE, IPAD].map(token => pushes.find(p => p.url.endsWith(token))!)
    expect(phone!.body.fc.k).toBe(K)
    expect(ipad!.url).toContain('api.sandbox.push.apple.com')
    // One with no key of the runner's says the fixed words, and has nothing to open.
    expect(ipad!.body.fc).toBeUndefined()
    expect(ipad!.body.aps['mutable-content']).toBeUndefined()
  })

  it('news only its summary could word goes only to a phone that can open it', async () => {
    await add(ALICE)
    await add(ALICE, { token: IPAD, keys: [OTHER.replace('B', 'C')] })
    for (const web of ['landed', 'main_red', 'resumed']) await says({ web, sealed })
    expect(pushes.map(p => [p.url.slice(-64), p.body.fc.kind])).toEqual(['landed', 'main_red', 'resumed'].map(kind => [PHONE, kind]))
    // A landing doesn't take the one before it off the screen.
    expect(pushes.map(p => p.headers.has('apns-collapse-id'))).toEqual([false, true, true])
  })

  it('reaches the owner’s phones and nobody else’s, beside the browsers', async () => {
    await add(ALICE)
    await add(BOB, { token: IPAD })
    const vapid = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
    await env.DB.prepare('INSERT INTO web_push (endpoint, account_id) VALUES (?, ?)').bind('https://fcm.googleapis.com/fcm/send/alice', ALICE).run()
    const { web } = await says({ needsYou: 1, web: 'needs', sealed }, runner, {
      WEB_PUSH_PUBLIC_KEY: base64Url(new Uint8Array(await crypto.subtle.exportKey('raw', vapid.publicKey) as ArrayBuffer)),
      WEB_PUSH_PRIVATE_JWK: JSON.stringify(await crypto.subtle.exportKey('jwk', vapid.privateKey)),
    })
    expect(web).toEqual({ taken: 2, refused: 0 })
    expect(pushes.map(p => p.url.slice(-64))).toEqual([PHONE])
  })

  it('a runner that joined the account is told of in fixed words, without its name or place', async () => {
    await add(ALICE)
    await tellConnected(bindings as never, ALICE, { id: 'r1', fingerprint: K, name: 'studio' }, 'Oakland, US')
    expect(pushes[0]!.body.aps.alert).toEqual({ title: 'A runner was connected to your account', body: 'If that wasn’t you, open Far Cooler and remove it.' })
    expect(pushes[0]!.text + JSON.stringify([...pushes[0]!.headers])).not.toMatch(/studio|Oakland/)
    expect(pushes[0]!.body.fc).toBeUndefined()
  })
})

describe('what Apple refuses', () => {
  it('takes a phone off when the app is gone, and keeps it when the fault is ours', async () => {
    for (const [status, reason, left] of [[403, 'InvalidProviderToken', 1], [400, 'DeviceTokenNotForTopic', 1], [410, 'Unregistered', 0], [400, 'BadDeviceToken', 0]] as const) {
      await add(ALICE)
      answer = () => Response.json({ reason }, { status })
      expect((await says({ needsYou: 1, web: 'needs', sealed })).web).toEqual({ taken: 0, refused: 1 })
      expect(await rows(), reason).toHaveLength(left)
    }
  })

  it('is kept to read afterwards, without the phone’s token', async () => {
    await add(ALICE)
    answer = ({ url }) => new Response(`no such device ${url} ${PHONE}`, { status: 400 })
    await says({ needsYou: 1, web: 'needs', sealed })
    const kept = await env.DB.prepare('SELECT host, status, reason FROM web_push_refusals').first<Record<string, string>>()
    expect(kept).toMatchObject({ host: 'api.push.apple.com', status: 400 })
    expect(kept!.reason).not.toContain(PHONE.slice(0, 8))
  })
})

describe('/v1/account/apns', () => {
  it('needs a session, a token, an environment and well-formed keys', async () => {
    expect((await post('/v1/account/apns/add', { token: PHONE, environment: 'production', keys: [] })).status).toBe(401)
    for (const [more, error] of [
      [{ token: 'short' }, 'token'], [{ token: `${'a1'.repeat(31)}/x` }, 'token'], [{ token: undefined }, 'token'], [{ environment: 'prod' }, 'environment'], [{ environment: undefined }, 'environment'],
      [{ keys: 'SHA256' }, 'keys'], [{ keys: ['not a key'] }, 'keys'], [{ keys: Array(17).fill(K) }, 'keys'],
    ] as const) expect(await add(ALICE, more), JSON.stringify(more)).toEqual({ status: 400, body: { error } })
    expect(await rows()).toEqual([])
  })

  it('says so when the relay has no APNs key, and sends nothing', async () => {
    expect(await add(ALICE, {}, { APNS_KEY_P8: undefined })).toEqual({ status: 503, body: { error: 'unavailable' } })
    await add(ALICE)
    expect((await says({ needsYou: 1, web: 'needs', sealed }, runner, { APNS_KEY_P8: undefined })).web).toBeUndefined()
    expect(pushes).toEqual([])
  })

  it('keeps one row per phone, the newest keys, and moves it to the account now signed in', async () => {
    await add(ALICE, { installSecret: SECRET })
    await add(ALICE, { keys: [K, OTHER] })
    expect((await rows()).map(r => [r.account_id, JSON.parse(r.keys!)])).toEqual([[ALICE, [K, OTHER]]])
    // The secret stayed, though the last telling had none.
    expect((await add(BOB, { installSecret: SECRET })).status).toBe(200)
    expect((await rows()).map(r => r.account_id)).toEqual([BOB])
    await says({ needsYou: 1, web: 'needs', sealed })
    expect(pushes).toEqual([])
  })

  it('keeps sixteen for an account, and one of them can still change its keys', async () => {
    const token = (n: number) => n.toString(16).padStart(64, '0')
    for (let n = 0; n < 16; n++) expect((await add(ALICE, { token: token(n) })).status).toBe(200)
    expect((await add(ALICE, { token: token(16) })).status).toBe(409)
    expect((await add(ALICE, { token: token(3), keys: [] })).status).toBe(200)
  })

  it('moves another account’s row only for the secret it keeps', async () => {
    const TAKEN = { status: 409, body: { error: 'taken' } }
    await add(ALICE, { installSecret: SECRET })
    for (const installSecret of [undefined, OTHER_SECRET, 'short']) expect(await add(BOB, { installSecret, keys: [] }), installSecret).toEqual(TAKEN)
    expect((await rows()).map(r => [r.account_id, JSON.parse(r.keys!)])).toEqual([[ALICE, [K]]])
    expect((await env.DB.prepare('SELECT secret_hash FROM app_push').first<{ secret_hash: string }>())!.secret_hash).not.toContain(SECRET)
    // Its own account may change the secret, and then the old one is no use.
    expect((await add(ALICE, { installSecret: OTHER_SECRET })).status).toBe(200)
    expect(await add(BOB, { installSecret: SECRET })).toEqual(TAKEN)
  })

  it('lets no account take a row that keeps no secret, until its owner’s app gives it one', async () => {
    await add(ALICE)
    expect(await add(BOB, { installSecret: SECRET })).toEqual({ status: 409, body: { error: 'taken' } })
    await add(ALICE, { installSecret: SECRET })
    expect((await add(BOB, { installSecret: SECRET })).status).toBe(200)
  })

  it('leaves another account’s row in the retired apps’ table', async () => {
    await env.DB.prepare('INSERT OR IGNORE INTO accounts (id, created_at) VALUES (?, ?)').bind(BOB, Date.now()).run()
    await env.DB.prepare("INSERT INTO devices (id, account_id, platform, push_token, label, updated_at) VALUES ('d1', ?, 'apns', ?, 'Phone', ?)").bind(BOB, PHONE, Date.now()).run()
    expect((await add(ALICE)).status).toBe(200)
    expect((await post('/v1/devices', { platform: 'apns', pushToken: PHONE }, await sessionFor(ALICE))).status).toBe(409)
    expect((await env.DB.prepare('SELECT account_id FROM devices').all()).results).toEqual([{ account_id: BOB }])
  })

  it('deletes on sign-out only for the account the refresh token proves, or with the install’s secret', async () => {
    // WorkOS trades a refresh token `rt-<user>` for that user's session, and nothing else.
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (input: any, init: any) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.endsWith('/user_management/sessions/revoke')) return new Response(null, { status: 200 })
      if (!url.endsWith('/user_management/authenticate')) return await real(input, init)
      const user = /^rt-(.+)$/.exec(JSON.parse(init.body).refresh_token)?.[1]
      return user ? Response.json({ access_token: `h.${base64Url(JSON.stringify({ sid: 's', sub: user }))}.s` }) : new Response(null, { status: 400 })
    })
    const logout = async (body: object) => (await post('/v1/auth/logout', body)).status
    const both = async () => {
      await add(ALICE, { installSecret: SECRET })
      await env.DB.prepare("INSERT OR REPLACE INTO devices (id, account_id, platform, push_token, label, updated_at) VALUES ('d1', ?, 'apns', ?, 'Phone', ?)").bind(ALICE, PHONE, Date.now()).run()
    }
    const left = async () => [(await rows()).length, (await env.DB.prepare('SELECT id FROM devices').all()).results.length]
    await both()
    expect(await logout({ pushToken: PHONE })).toBe(400)
    expect(await logout({ pushToken: PHONE, installSecret: OTHER_SECRET })).toBe(200)
    expect(await logout({ pushToken: PHONE, refreshToken: `rt-${BOB}` })).toBe(200)
    expect(await logout({ pushToken: PHONE, refreshToken: 'dead' })).toBe(200)
    expect(await left()).toEqual([1, 1])
    expect(await logout({ pushToken: PHONE, refreshToken: `rt-${ALICE}` })).toBe(200)
    expect(await left()).toEqual([0, 0])
    await both()
    expect(await logout({ pushToken: PHONE, installSecret: SECRET, refreshToken: 'dead' })).toBe(200)
    // The retired table keeps no secret.
    expect(await left()).toEqual([0, 1])
  })

  it('forgets a phone by itself, on sign-out, and when everything is signed out; never another account’s by its own session', async () => {
    const remove = async (user: string) => await post('/v1/account/apns/remove', { token: PHONE }, await sessionFor(user))
    await add(ALICE)
    await remove(BOB)
    expect(await rows()).toHaveLength(1)
    await remove(ALICE)
    expect(await rows()).toEqual([])
    await add(ALICE, { installSecret: SECRET })
    expect((await post('/v1/auth/logout', { pushToken: PHONE, installSecret: SECRET })).status).toBe(200)
    expect(await rows()).toEqual([])
    await add(ALICE)
    await post('/v1/account/signout-all', {}, await sessionFor(ALICE))
    expect(await rows()).toEqual([])
  })
})

describe('a phone the retired app was on', () => {
  it('is sent the sealed notice alone, never that app’s plain words as well', async () => {
    // Both have signed in here before.
    for (const user of [BOB, ALICE]) await add(user, { installSecret: SECRET })
    for (const [token, account] of [[PHONE.toUpperCase(), ALICE], [IPAD, ALICE]]) {
      await env.DB.prepare("INSERT INTO devices (id, account_id, platform, push_token, label, updated_at) VALUES (?, ?, 'apns', ?, 'Phone', ?)")
        .bind(crypto.randomUUID(), account, token, Date.now()).run()
    }
    expect((await add(ALICE)).status).toBe(200)
    // This phone's row is gone; another phone keeps its own.
    expect((await env.DB.prepare('SELECT push_token FROM devices').all()).results).toEqual([{ push_token: IPAD }])
  })
})
