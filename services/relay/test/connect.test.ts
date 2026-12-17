// `farcooler runner connect` (ov-1612, design reports/ov-1587.md), against the
// real migration chain in workerd's D1: the code, the confirm, the runner's
// own finish, the guessing limits and the relay's notice are all checked here.

import { env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import worker from '../src/index'
import { CONNECT_TTL_MS, MISSES_PER_ACCOUNT_BURST, MISSES_PER_ACCOUNT_DAY, MISSES_PER_ADDRESS_DAY, POLL_INTERVAL_S } from '../src/connect'
import { RUNNER_NAMESPACE, runnerStatement } from '../src/directory/runners'
import { makeKey, type TestKey } from './sshsig-signer'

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

/// Every push sent: APNs's token and body.
let pushes: { token: string; body: any }[] = []
/// Every Web Push wake sent: the browser's endpoint, its headers and body.
let wakes: { endpoint: string; headers: Record<string, string>; body: unknown }[] = []

beforeEach(async () => {
  pushes = []
  wakes = []
  vi.stubGlobal('fetch', async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return new Response(JSON.stringify({ keys: [publicJwk] }))
    if (url.includes('push.apple.com')) pushes.push({ token: url.split('/').pop(), body: JSON.parse(init.body) })
    if (url.startsWith('https://fcm.googleapis.com/fcm/send/')) wakes.push({ endpoint: url, headers: Object.fromEntries(new Headers(init.headers)), body: init.body ?? null })
    return new Response('{}')
  })
  for (const table of ['connect_requests', 'connect_misses', 'runner_invitations', 'runner_roles', 'runners', 'daemons', 'devices', 'web_push', 'account_notices', 'audit']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run()
  }
})

afterEach(async () => {
  await Promise.allSettled(waiting.splice(0))
  vi.useRealTimers()
})

const RELAY = 'https://relay.test'
/// What the relay hands `waitUntil`: the notice, sent after the answer. Each
/// call awaits them, so a test reads the pushes its request made.
const waiting: Promise<unknown>[] = []
const ctx = { waitUntil: (p: Promise<unknown>) => void waiting.push(p), passThroughOnException() {} } as never
const BERLIN = { country: 'DE', city: 'Berlin' }

interface Call {
  user?: string
  address?: string
  cf?: Record<string, string>
  bindings?: Record<string, unknown>
}

async function call(path: string, body: unknown, { user, address = '198.51.100.7', cf, bindings = env }: Call = {}): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { 'cf-connecting-ip': address }
  if (user) headers.authorization = `Bearer ${await sessionFor(user)}`
  const response = await worker.fetch(
    new Request(`${RELAY}${path}`, { method: 'POST', headers, body: JSON.stringify(body), ...(cf ? { cf } : {}) } as RequestInit),
    bindings as never,
    ctx,
  )
  await Promise.allSettled(waiting.splice(0))
  return { status: response.status, body: await response.json() }
}

const ALICE = 'connect-alice'
const MALLORY = 'connect-mallory'

async function signedIn(user: string, email?: string): Promise<void> {
  expect((await call('/v1/directory/me', {}, { user })).status).toBe(200)
  if (email) await env.DB.prepare(`UPDATE accounts SET email = ? WHERE id = ?`).bind(email, user).run()
}

/// A runner asking to be connected, from Berlin.
async function start(box: TestKey, name = 'studio', install = 'connect-install', address?: string) {
  const started = await call('/v1/connect/start', { install, name, runnerKey: box.line }, { cf: BERLIN, address })
  expect(started.status).toBe(200)
  return started.body as { secret: string; code: string; url: string | null; expiresAt: number; interval: number }
}

/// What the runner sends to finish, signed by `box` for `account`'s own team.
async function finishing(box: TestKey, secret: string, account: string, claim = false, install = 'connect-install') {
  const team = (await env.DB.prepare(`SELECT id FROM teams WHERE personal_of = ?`).bind(account).first<{ id: string }>())!.id
  const issuedAt = Date.now()
  const action = claim ? 'claim' : 'register'
  return {
    secret,
    claim,
    install,
    runnerKey: box.line,
    issuedAt,
    proof: await box.sign(RUNNER_NAMESPACE, runnerStatement(action, account, team, install, RELAY, issuedAt)),
  }
}

const runners = async () =>
  (await env.DB.prepare(`SELECT n.name, r.account_id, r.role FROM runners n LEFT JOIN runner_roles r ON r.runner_id = n.id ORDER BY n.name, r.account_id`).all()).results
const audited = async () => (await env.DB.prepare(`SELECT action FROM audit ORDER BY id`).all<{ action: string }>()).results.map(r => r.action)

/// A wrong code: right shape, but nobody's.
const WRONG = 'BBBB-BBBB'

describe('farcooler runner connect (ov-1612)', () => {
  it('starts with an 8-letter code from the 20-letter alphabet, and a secret only the runner holds', async () => {
    const box = await makeKey('runner')
    const now = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now })
    const s = await start(box)
    expect(s.code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/)
    expect(s.secret).toMatch(/^[0-9a-f]{64}$/)
    expect(s.interval).toBe(POLL_INTERVAL_S)
    expect(s.expiresAt).toBe(now + CONNECT_TTL_MS)
    // The code and secret are kept as hashes only.
    const row = await env.DB.prepare(`SELECT * FROM connect_requests`).first<Record<string, unknown>>()
    expect(JSON.stringify(row)).not.toContain(s.code)
    expect(JSON.stringify(row)).not.toContain(s.code.replace('-', ''))
    expect(JSON.stringify(row)).not.toContain(s.secret)
  })

  it('connects end to end: look, confirm, poll names the account, finish lists the runner with only its owner', async () => {
    await signedIn(ALICE, 'alice@example.com')
    const box = await makeKey('runner')
    const s = await start(box)

    expect((await call('/v1/connect/poll', { secret: s.secret })).body.error).toBe('waiting')

    // Typed in any case, with or without the dash.
    const looked = await call('/v1/connect/look', { code: s.code.toLowerCase().replace('-', ' ') }, { user: ALICE })
    expect(looked.status).toBe(200)
    expect(looked.body).toMatchObject({ name: 'studio', place: 'Berlin, DE' })
    expect(typeof looked.body.createdAt).toBe('number')

    const confirmed = await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })
    expect(confirmed.status).toBe(200)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + POLL_INTERVAL_S * 1000 })
    const polled = await call('/v1/connect/poll', { secret: s.secret })
    expect(polled.status).toBe(200)
    expect(polled.body).toMatchObject({ account: ALICE, email: 'alice@example.com' })
    // Confirmed, not yet finished: nothing is listed.
    expect(await runners()).toEqual([])

    const done = await call('/v1/connect/finish', await finishing(box, s.secret, ALICE))
    expect(done.status).toBe(200)
    expect(done.body.token).toMatch(/^[0-9a-f]{64}$/)
    expect(await runners()).toEqual([{ name: 'studio', account_id: ALICE, role: 'owner' }])
    expect(await audited()).toEqual(['runner.connect_confirmed', 'runner.registered'])
    const listed = await env.DB.prepare(`SELECT connected_from FROM runners`).first<{ connected_from: string }>()
    expect(listed?.connected_from).toBe('Berlin, DE')
    // The account's runner list says so, for the runner page beside Remove.
    const team = (await env.DB.prepare(`SELECT id FROM teams WHERE personal_of = ?`).bind(ALICE).first<{ id: string }>())!.id
    const list = await call('/v1/directory/teams/runners', { team }, { user: ALICE })
    expect(list.body.runners.map((r: any) => [r.name, r.connectedFrom])).toEqual([['studio', 'Berlin, DE']])
  })

  it('refuses a wrong code on look and on confirm with one answer, and counts each miss', async () => {
    await signedIn(ALICE)
    const box = await makeKey('runner')
    const s = await start(box)
    for (const code of [WRONG, 'nope', '', 'AEIO-UAEI']) {
      const looked = await call('/v1/connect/look', { code }, { user: ALICE })
      expect([looked.status, looked.body]).toEqual([404, { error: 'not found' }])
    }
    const confirmed = await call('/v1/connect/confirm', { code: WRONG }, { user: ALICE })
    expect([confirmed.status, confirmed.body]).toEqual([404, { error: 'not found' }])
    // A working code doesn't count.
    expect((await call('/v1/connect/look', { code: s.code }, { user: ALICE })).status).toBe(200)
    const counted = await env.DB.prepare(`SELECT MAX(misses) AS most FROM connect_misses`).first<{ most: number }>()
    expect(counted?.most).toBe(5)
    // No session: refused before any code is read.
    expect((await call('/v1/connect/look', { code: s.code })).status).toBe(401)
  })

  it('holds an account to its misses in ten minutes and in a day, even with a live code', async () => {
    await signedIn(ALICE)
    const box = await makeKey('runner')
    const t0 = Date.UTC(2026, 11, 3, 0, 1)
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    for (let i = 0; i < MISSES_PER_ACCOUNT_BURST; i++) expect((await call('/v1/connect/look', { code: WRONG }, { user: ALICE, address: `203.0.113.${i}` })).status).toBe(404)
    let s = await start(box)
    expect((await call('/v1/connect/look', { code: s.code }, { user: ALICE })).status).toBe(429)
    expect((await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })).status).toBe(429)

    // The burst window passes; the day's count goes on.
    let at = t0
    while ((await env.DB.prepare(`SELECT SUM(misses) AS n FROM connect_misses WHERE key LIKE 'account-day:%'`).first<{ n: number }>())!.n < MISSES_PER_ACCOUNT_DAY) {
      at += 11 * 60 * 1000
      vi.setSystemTime(at)
      for (let i = 0; i < MISSES_PER_ACCOUNT_BURST; i++) {
        const missed = await call('/v1/connect/look', { code: WRONG }, { user: ALICE, address: `203.0.113.${(at / 60000) % 200}` })
        if (missed.status === 429) break
        expect(missed.status).toBe(404)
      }
    }
    at += 11 * 60 * 1000
    vi.setSystemTime(at)
    s = await start(box)
    // The 31st in a day: refused, though the code is live and the burst is over.
    expect((await call('/v1/connect/look', { code: s.code }, { user: ALICE })).status).toBe(429)
    // Another account isn't held by Alice's misses.
    await signedIn(MALLORY)
    expect((await call('/v1/connect/look', { code: s.code }, { user: MALLORY })).status).toBe(200)

    // Next UTC day, Alice may try again.
    vi.setSystemTime(Date.UTC(2026, 11, 4, 0, 0, 1))
    s = await start(box)
    expect((await call('/v1/connect/look', { code: s.code }, { user: ALICE })).status).toBe(200)
  })

  it('holds an address to its misses in a day, whichever accounts it uses', async () => {
    const box = await makeKey('runner')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 3, 1) })
    let n = 0
    for (let a = 0; n < MISSES_PER_ADDRESS_DAY; a++) {
      const user = `connect-guesser-${a}`
      await signedIn(user)
      for (let i = 0; i < MISSES_PER_ACCOUNT_BURST && n < MISSES_PER_ADDRESS_DAY; i++, n++) {
        expect((await call('/v1/connect/look', { code: WRONG }, { user, address: '192.0.2.50' })).status).toBe(404)
      }
    }
    const s = await start(box)
    await signedIn('connect-fresh')
    // The 101st from that address: refused, with a fresh account and a live code.
    expect((await call('/v1/connect/look', { code: s.code }, { user: 'connect-fresh', address: '192.0.2.50' })).status).toBe(429)
    // The same account from another address is fine.
    expect((await call('/v1/connect/look', { code: s.code }, { user: 'connect-fresh', address: '192.0.2.51' })).status).toBe(200)
  })

  it('holds an account to its burst when fifty wrong codes come at once', async () => {
    await signedIn(ALICE)
    const answers = await Promise.all(
      Array.from({ length: 50 }, (_, i) => call('/v1/connect/look', { code: WRONG }, { user: ALICE, address: `203.0.113.${i}` })),
    )
    const statuses = answers.map(a => a.status)
    expect(statuses.filter(s => s === 404).length).toBe(MISSES_PER_ACCOUNT_BURST)
    expect(statuses.filter(s => s === 429).length).toBe(50 - MISSES_PER_ACCOUNT_BURST)
    // What was refused isn't a miss: the count is the cap, no more.
    const counted = await env.DB.prepare(`SELECT misses FROM connect_misses WHERE key = ?`).bind(`account-burst:${ALICE}`).first<{ misses: number }>()
    expect(counted?.misses).toBe(MISSES_PER_ACCOUNT_BURST)
  })

  it('holds an address to its day when wrong codes from many accounts come at once', async () => {
    const users = Array.from({ length: 10 }, (_, i) => `connect-racer-${i}`)
    for (const user of users) await signedIn(user)
    // Five short of the address's day, then fifty at once from ten accounts.
    // One real miss makes the address's row and its count is then set: 95
    // requests one by one took the test past 6 s on a busy machine, where the
    // pool's storage reset after it fails with "Network connection lost" (ov-1737).
    expect((await call('/v1/connect/look', { code: WRONG }, { user: users[0], address: '192.0.2.77' })).status).toBe(404)
    const filled = await env.DB.prepare(`UPDATE connect_misses SET misses = ? WHERE key LIKE 'address-day:%'`).bind(MISSES_PER_ADDRESS_DAY - 5).run()
    expect(filled.meta.changes).toBe(1)
    await env.DB.prepare(`DELETE FROM connect_misses WHERE key LIKE 'account-%'`).run()
    const answers = await Promise.all(
      Array.from({ length: 50 }, (_, i) => call('/v1/connect/look', { code: WRONG }, { user: users[i % users.length], address: '192.0.2.77' })),
    )
    const statuses = answers.map(a => a.status)
    expect(statuses.filter(s => s === 404).length).toBe(5)
    expect(statuses.filter(s => s === 429).length).toBe(45)
    // 1.8–2.8 s over 20 runs at load 30–35 on 12 cores (ov-1737); about five times the slowest.
  }, 15_000)

  it('refuses an expired code on confirm and on finish', async () => {
    await signedIn(ALICE)
    const box = await makeKey('runner')
    const t0 = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    let s = await start(box)
    vi.setSystemTime(t0 + CONNECT_TTL_MS + 1)
    expect((await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })).status).toBe(404)
    expect((await call('/v1/connect/poll', { secret: s.secret })).status).toBe(404)

    vi.setSystemTime(t0 + 2 * CONNECT_TTL_MS)
    s = await start(box)
    expect((await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })).status).toBe(200)
    vi.setSystemTime(t0 + 3 * CONNECT_TTL_MS + 1)
    // Signed within the statement's window, but the code is gone.
    expect((await call('/v1/connect/finish', await finishing(box, s.secret, ALICE))).status).toBe(404)
    expect(await runners()).toEqual([])
  })

  it('takes one confirm, from whichever account comes first', async () => {
    await signedIn(ALICE)
    await signedIn(MALLORY)
    const box = await makeKey('runner')
    const s = await start(box)
    expect((await call('/v1/connect/confirm', { code: s.code }, { user: MALLORY })).status).toBe(200)
    expect((await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })).status).toBe(404)
    expect((await call('/v1/connect/confirm', { code: s.code }, { user: MALLORY })).status).toBe(404)
    expect((await call('/v1/connect/look', { code: s.code }, { user: ALICE })).status).toBe(404)
    // The runner is told whose confirm it was, and asks its person.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + POLL_INTERVAL_S * 1000 })
    expect((await call('/v1/connect/poll', { secret: s.secret })).body.account).toBe(MALLORY)
  })

  it('finishes once, and makes no second runner', async () => {
    await signedIn(ALICE)
    const box = await makeKey('runner')
    const s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })
    expect((await call('/v1/connect/finish', await finishing(box, s.secret, ALICE))).status).toBe(200)
    expect((await call('/v1/connect/finish', await finishing(box, s.secret, ALICE))).status).toBe(404)
    expect((await runners()).length).toBe(1)
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM daemons`).first<{ n: number }>())?.n).toBe(1)
  })

  it('refuses a finish signed by any key but the one given at start', async () => {
    await signedIn(ALICE)
    const box = await makeKey('runner')
    const other = await makeKey('other')
    const s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })
    const swapped = await call('/v1/connect/finish', await finishing(other, s.secret, ALICE))
    expect(swapped.status).toBe(403)
    // A different install than the one that started is refused too.
    const elsewhere = await call('/v1/connect/finish', await finishing(box, s.secret, ALICE, false, 'another-install'))
    expect(elsewhere.status).toBe(403)
    expect(await runners()).toEqual([])
    // The right key still finishes: a refused finish spends nothing.
    expect((await call('/v1/connect/finish', await finishing(box, s.secret, ALICE))).status).toBe(200)
  })

  it('answers poll waiting before confirm, and slow_down when asked too fast', async () => {
    const box = await makeKey('runner')
    const t0 = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    const s = await start(box)
    expect((await call('/v1/connect/poll', { secret: s.secret })).body).toEqual({ error: 'waiting' })
    const fast = await call('/v1/connect/poll', { secret: s.secret })
    expect([fast.status, fast.body]).toEqual([429, { error: 'slow_down' }])
    vi.setSystemTime(t0 + POLL_INTERVAL_S * 1000)
    const waiting = await call('/v1/connect/poll', { secret: s.secret })
    expect([waiting.status, waiting.body]).toEqual([409, { error: 'waiting' }])
    expect((await call('/v1/connect/poll', { secret: '0'.repeat(64) })).status).toBe(404)
  })

  it('lists nothing for a connect confirmed but never finished', async () => {
    await signedIn(ALICE)
    const box = await makeKey('runner')
    const t0 = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    const s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })
    expect(await runners()).toEqual([])
    vi.setSystemTime(t0 + CONNECT_TTL_MS + 1)
    // The next start clears it.
    await start(await makeKey('another'), 'other', 'other-install')
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM connect_requests`).first<{ n: number }>())?.n).toBe(1)
    expect(await runners()).toEqual([])
  })

  it("never moves another account's runner on a plain connect; --claim takes it back and kills its old token", async () => {
    await signedIn(ALICE)
    await signedIn(MALLORY)
    const box = await makeKey('runner')
    // Mallory got it first (a shoulder-surfed code the person said yes to).
    let s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: MALLORY })
    const stolen = await call('/v1/connect/finish', await finishing(box, s.secret, MALLORY))
    expect(stolen.status).toBe(200)

    s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })
    const plain = await call('/v1/connect/finish', await finishing(box, s.secret, ALICE))
    expect([plain.status, plain.body.error]).toEqual([409, 'registered'])
    expect(await runners()).toEqual([{ name: 'studio', account_id: MALLORY, role: 'owner' }])

    s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })
    const claimed = await call('/v1/connect/finish', await finishing(box, s.secret, ALICE, true))
    expect(claimed.status).toBe(200)
    expect(await runners()).toEqual([{ name: 'studio', account_id: ALICE, role: 'owner' }])
    // Mallory's token is gone.
    const notify = await worker.fetch(
      new Request(`${RELAY}/v1/notify`, { method: 'POST', headers: { authorization: `Bearer ${stolen.body.token}` }, body: '{}' }),
      env as never,
      ctx,
    )
    expect(notify.status).toBe(401)
    expect(await audited()).toContain('runner.claimed')
  })

  it('a --claim of a runner nobody lists just adds it', async () => {
    await signedIn(ALICE)
    const box = await makeKey('runner')
    const s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })
    expect((await call('/v1/connect/finish', await finishing(box, s.secret, ALICE, true))).status).toBe(200)
    expect(await runners()).toEqual([{ name: 'studio', account_id: ALICE, role: 'owner' }])
  })

  it("sends the relay's own notice to every device on the account, with the recorded name and place", async () => {
    await signedIn(ALICE)
    for (const token of ['alices-iphone', 'alices-ipad']) {
      await env.DB.prepare(`INSERT INTO devices (id, account_id, platform, push_token, label, updated_at) VALUES (?, ?, 'apns', ?, 'Phone', ?)`)
        .bind(crypto.randomUUID(), ALICE, token, Date.now())
        .run()
    }
    const box = await makeKey('runner')
    const s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })
    expect(pushes).toEqual([])
    // The finish body names another runner and another place; the notice
    // must use the relay's record, not these.
    const body = { ...(await finishing(box, s.secret, ALICE)), name: 'Your session expired, sign in at evil.example', place: 'Singapore' }
    expect((await call('/v1/connect/finish', body)).status).toBe(200)
    expect(pushes.map(p => p.token).sort()).toEqual(['alices-ipad', 'alices-iphone'])
    for (const push of pushes) {
      expect(push.body.aps.alert).toEqual({
        title: 'A runner was connected to your account',
        body: 'studio connected from Berlin, DE. If that wasn’t you, open Far Cooler and remove it.',
      })
      expect(push.body.kind).toBe('runner_connected')
    }
    expect(JSON.stringify(pushes)).not.toContain('evil.example')
    // The runner keeps the name it started with, too.
    expect(await runners()).toEqual([{ name: 'studio', account_id: ALICE, role: 'owner' }])
  })

  it("wakes every browser on the account too, and the browser reads the relay's own words back", async () => {
    await signedIn(ALICE)
    await signedIn(MALLORY)
    await env.DB.prepare(`INSERT INTO devices (id, account_id, platform, push_token, label, updated_at) VALUES (?, ?, 'apns', 'alices-iphone', 'Phone', ?)`)
      .bind(crypto.randomUUID(), ALICE, Date.now())
      .run()
    const laptop = 'https://fcm.googleapis.com/fcm/send/alices-laptop:APA91-connect'
    const desktop = 'https://fcm.googleapis.com/fcm/send/alices-desktop:APA91-connect'
    const mallorys = 'https://fcm.googleapis.com/fcm/send/mallorys:APA91-connect'
    for (const [endpoint, account] of [[laptop, ALICE], [desktop, ALICE], [mallorys, MALLORY]]) {
      await env.DB.prepare('INSERT INTO web_push (endpoint, account_id) VALUES (?, ?)').bind(endpoint, account).run()
    }
    const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const bindings = {
      ...env,
      WEB_PUSH_PUBLIC_KEY: base64Url(new Uint8Array(await crypto.subtle.exportKey('raw', key.publicKey))),
      WEB_PUSH_PRIVATE_JWK: JSON.stringify(await crypto.subtle.exportKey('jwk', key.privateKey)),
    }
    const box = await makeKey('runner')
    const s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: ALICE, bindings })
    expect(wakes).toEqual([])
    const body = { ...(await finishing(box, s.secret, ALICE)), name: 'Your session expired, sign in at evil.example', place: 'Singapore' }
    expect((await call('/v1/connect/finish', body, { bindings })).status).toBe(200)

    // The phone and both of Alice's browsers; not Mallory's.
    expect(pushes.map(p => p.token)).toEqual(['alices-iphone'])
    expect(wakes.map(w => w.endpoint).sort()).toEqual([desktop, laptop])
    for (const wake of wakes) {
      // A wake carries nothing, under a topic of its own so a later Needs You
      // wake can't stand in for it at the push service.
      expect(wake.body).toBeNull()
      expect(wake.headers.topic).toBe('account-notice')
    }

    // What a woken browser's worker reads: the relay's record, word for word
    // the phone's, and nothing from the finish body.
    const read = await call('/v1/account/notices', {}, { user: ALICE })
    expect(read.status).toBe(200)
    expect(read.body.notices).toEqual([
      {
        id: expect.any(String),
        kind: 'runner_connected',
        title: 'A runner was connected to your account',
        body: 'studio connected from Berlin, DE. If that wasn’t you, open Far Cooler and remove it.',
        createdAt: expect.any(Number),
      },
    ])
    expect(read.body.notices[0].body).toBe(pushes[0].body.aps.alert.body)
    expect(JSON.stringify(read.body)).not.toContain('evil.example')
    // Another account reads none of it; no session reads nothing.
    expect((await call('/v1/account/notices', {}, { user: MALLORY })).body).toEqual({ notices: [] })
    expect((await call('/v1/account/notices', {})).status).toBe(401)
  })

  it('keeps an account notice a day, then lets it go', async () => {
    await signedIn(ALICE)
    const t0 = Date.UTC(2026, 11, 3, 9)
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    const box = await makeKey('runner')
    const s = await start(box)
    await call('/v1/connect/confirm', { code: s.code }, { user: ALICE })
    expect((await call('/v1/connect/finish', await finishing(box, s.secret, ALICE))).status).toBe(200)
    expect((await call('/v1/account/notices', {}, { user: ALICE })).body.notices).toHaveLength(1)
    vi.setSystemTime(t0 + 24 * 60 * 60 * 1000 + 1)
    expect((await call('/v1/account/notices', {}, { user: ALICE })).body.notices).toEqual([])
  })

  it('says on /connect when the runner is already in the signed-in account, and only then (ov-1907)', async () => {
    await signedIn(ALICE, 'alice@example.com')
    await signedIn(MALLORY)
    const box = await makeKey('runner')
    const first = await start(box)
    expect((await call('/v1/connect/look', { code: first.code }, { user: ALICE })).body.inAccount).toBeNull()
    await call('/v1/connect/confirm', { code: first.code }, { user: ALICE })
    const done = await call('/v1/connect/finish', await finishing(box, first.secret, ALICE))
    await env.DB.prepare(`UPDATE runners SET name = 'Studio Mini'`).run()
    await env.DB.prepare(`INSERT INTO audit (team_id, actor, action, subject, at) SELECT team_id, ?, 'runner.renamed', id, 1 FROM runners`).bind(ALICE).run()

    const again = await start(box)
    expect((await call('/v1/connect/look', { code: again.code }, { user: ALICE })).body).toMatchObject({ name: 'studio', inAccount: { name: 'Studio Mini' } })
    expect((await call('/v1/connect/look', { code: again.code }, { user: MALLORY })).body.inAccount).toBeNull()

    // The runner asks with its own token which account has it.
    const asked = async (token: string, runnerKey: string) => {
      const response = await worker.fetch(
        new Request(`${RELAY}/v1/runner/account`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ runnerKey }) }),
        env as never,
        ctx,
      )
      return { status: response.status, body: (await response.json()) as any }
    }
    expect(await asked(done.body.token, box.line)).toEqual({ status: 200, body: { account: ALICE, email: 'alice@example.com', runner: 'Studio Mini' } })
    expect((await asked(done.body.token, (await makeKey('other')).line)).body.runner).toBeNull()
    expect((await asked('0'.repeat(64), box.line)).status).toBe(401)

    // Connecting again keeps the name it was given.
    await call('/v1/connect/confirm', { code: again.code }, { user: ALICE })
    expect((await call('/v1/connect/finish', await finishing(box, again.secret, ALICE))).status).toBe(200)
    expect(await runners()).toEqual([{ name: 'Studio Mini', account_id: ALICE, role: 'owner' }])
    // So does its owner's claim.
    const claimed = await start(box)
    await call('/v1/connect/confirm', { code: claimed.code }, { user: ALICE })
    expect((await call('/v1/connect/finish', await finishing(box, claimed.secret, ALICE, true))).status).toBe(200)
    expect(await runners()).toEqual([{ name: 'Studio Mini', account_id: ALICE, role: 'owner' }])
  })

  it('holds one address to ten waiting requests', async () => {
    const box = await makeKey('runner')
    for (let i = 0; i < 10; i++) await start(box, 'studio', `install-${i}`, '192.0.2.9')
    const refused = await call('/v1/connect/start', { install: 'install-10', name: 'studio', runnerKey: box.line }, { address: '192.0.2.9' })
    expect([refused.status, refused.body.error]).toEqual([429, 'slow_down'])
  })

  it('refuses a start with a bad name, install or key', async () => {
    const box = await makeKey('runner')
    expect((await call('/v1/connect/start', { install: 'bad install!', name: 'studio', runnerKey: box.line })).status).toBe(400)
    expect((await call('/v1/connect/start', { install: 'ok', name: 'a\u0007b', runnerKey: box.line })).status).toBe(400)
    expect((await call('/v1/connect/start', { install: 'ok', name: 'studio', runnerKey: 'ssh-ed25519 nope' })).status).toBe(400)
  })
})
