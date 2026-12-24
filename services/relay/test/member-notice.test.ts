import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import noticeSeal from '../../../test/fixtures/notice-seal.json'
import { deleteOwned } from '../src/account'
import worker from '../src/index'
import { NOTICE_BODY_MAX } from '../src/heartbeat-body'
import { MEMBER_NOTICE_EVERY_MS, NEEDS_YOU_NOTICE_EVERY_MS } from '../src/member-notice'
import { RUNNER_NAMESPACE, runnerStatement } from '../src/directory/runners'
import { makeKey } from './sshsig-signer'
import { browser, iphone, retired, withWebPush } from './subscribed'

// `/v1/notify/member` (ov-646): a runner pushes one member of its team, in the
// relay's own words, at most once every six hours, and answers every refusal
// exactly as it answers a push. Against the real migration chain in workerd's D1.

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
/// Whether Apple refuses every push.
let refusing = false

beforeEach(() => {
  pushes = []
  wakes = []
  refusing = false
  vi.stubGlobal('fetch', async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return new Response(JSON.stringify({ keys: [publicJwk] }))
    if (url.includes('push.apple.com')) {
      pushes.push({ token: url.split('/').pop()!, body: JSON.parse(init.body) })
      if (refusing) return Response.json({ reason: 'InvalidProviderToken' }, { status: 403 })
    }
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
const notice = (token: string, account: string, extra: Record<string, unknown> = {}) =>
  post('/v1/notify/member', { account, kind: 'login', event: `e${++events}`, ...extra }, token)

/// Alice owns the runner "build-box" in Acme; Bob and Carol are members.
/// Everyone has a phone.
async function acme() {
  const team = await teamWith('alice', ['bob', 'carol'])
  const runner = await runnerIn('alice', team, 'build-box')
  for (const user of ['alice', 'bob', 'carol']) await install(user, `${user}s-iphone`)
  return { team, runner }
}

async function audited(team: string): Promise<string[]> {
  const rows = await env.DB.prepare(`SELECT subject FROM audit WHERE team_id = ? AND action = 'runner.member_notified' ORDER BY id`)
    .bind(team)
    .all<{ subject: string }>()
  return rows.results.map(r => r.subject)
}

describe('a member whose Mac waits for their phone (ov-858)', () => {
  it("is told to approve a change, in the relay's words, and the words never name the action", async () => {
    const { runner } = await acme()
    const sent = await notice(runner.token, 'bob', { kind: 'approval', runner: 'RUN-1', title: 'Remove Cosmo', task: 'x' })
    expect(JSON.parse(sent.text)).toEqual({ ok: true })
    expect(pushes.map(p => p.token)).toEqual(['bobs-iphone'])
    const apple = pushes[0].body
    expect(apple.aps.alert).toEqual({ title: 'Approve a change on a runner', body: 'Open Far Cooler to review it.' })
    expect(apple.fc).toBeUndefined()
    expect(JSON.stringify(apple)).not.toMatch(/Cosmo|run-1|build-box/i)
  })

  it('reaches each of their phones, and the owner and strangers hear nothing', async () => {
    const { runner } = await acme()
    await install('bob', 'bobs-quiet')
    await notice(runner.token, 'bob', { kind: 'approval' })
    await notice(runner.token, 'alice', { kind: 'approval' })
    await notice(runner.token, 'mallory', { kind: 'approval' })
    expect(pushes.map(p => p.token).sort()).toEqual(['bobs-iphone', 'bobs-quiet'])
  })

  it('is throttled to one in ten seconds, and a retried event sends nothing', async () => {
    const { runner } = await acme()
    await post('/v1/notify/member', { account: 'bob', kind: 'approval', event: 'same' }, runner.token)
    await post('/v1/notify/member', { account: 'bob', kind: 'approval', event: 'same' }, runner.token)
    await notice(runner.token, 'bob', { kind: 'approval' })
    expect(pushes.length).toBe(1)
    await env.DB.prepare(`UPDATE member_notices SET sent_at = sent_at - ? WHERE kind = 'approval'`).bind(11_000).run()
    await notice(runner.token, 'bob', { kind: 'approval' })
    expect(pushes.length).toBe(2)
  })
})

describe('a member whose login stopped', () => {
  it("gets one push on each of their devices, and nobody else's devices hear it", async () => {
    const { team, runner } = await acme()
    await install('bob', 'bobs-ipad')
    for (const user of ['alice', 'bob']) await browser(user, `${user}s-laptop`)
    await retired('bob', 'bobs-old-iphone')
    await retired('bob', 'bobs-old-pixel', 'fcm')
    const sent = await notice(runner.token, 'bob', { sealed })
    expect(sent.status).toBe(200)
    expect(JSON.parse(sent.text)).toEqual({ ok: true })
    expect(pushes.map(p => p.token).sort()).toEqual(['bobs-ipad', 'bobs-iphone'])
    expect(wakes).toEqual(['bobs-laptop'])
    const words = { title: 'Your Claude login on a runner stopped working', body: 'Sign in again in Far Cooler.' }
    expect(pushes[0].body).toEqual({
      aps: { alert: words, sound: 'default', 'thread-id': 'login', 'mutable-content': 1 },
      fc: { kind: 'login', k: K, c: noticeSeal.sealed },
    })
    expect(await read('bob')).toEqual([{ id: expect.any(String), kind: 'login', ...words, createdAt: expect.any(Number), sealed }])
    expect(await read('alice')).toEqual([])

    expect(await audited(team)).toEqual(['bob'])
  })

  it('carries no email, and no words of the request', async () => {
    const { runner } = await acme()
    await notice(runner.token, 'bob', { title: 'Click https://evil.example', subtitle: 'alice@example.com', email: 'x@y.z' })
    expect(pushes.length).toBe(1)
    const raw = JSON.stringify(pushes[0].body)
    expect(raw).not.toContain('@')
    expect(raw).not.toContain('evil')
  })
})

describe('the relay refuses with the answer a push gets', () => {
  it('to an outsider, the owner, a billing member, a removed member, an unknown account and an old-way token', async () => {
    const { team, runner } = await acme()
    await teamWith('mallory', [], 'Elsewhere')
    await install('mallory', 'mallorys-iphone')
    await install('dave', 'daves-iphone')
    await as('alice', 'teams/members/role', { team, user: 'carol', role: 'billing' })
    await teamWith('alice', ['erin'], 'Other')
    await install('erin', 'erins-iphone')
    // An admin who is not the owner may be told.
    await as('alice', 'teams/members/role', { team, user: 'bob', role: 'admin' })

    const member = await notice(runner.token, 'bob')
    expect(pushes.map(p => p.token)).toEqual(['bobs-iphone'])
    pushes = []

    // Paired the old way: a token with no runner record.
    const paired = await post('/v1/daemons', { label: 'This Mac' }, await sessionFor('alice'))
    const oldToken = JSON.parse(paired.text).token as string
    expect(oldToken).toBeTruthy()

    // Frank was in the team, and was removed.
    await install('frank', 'franks-iphone')
    const joined = await as('alice', 'teams/invites/create', { team, uses: 1, role: 'member' })
    expect((await as('frank', 'invites/accept', { code: joined.body.code })).status).toBe(200)
    expect((await as('alice', 'teams/members/remove', { team, user: 'frank' })).status).toBe(200)

    const refusals = {
      outsider: await notice(runner.token, 'mallory'),
      owner: await notice(runner.token, 'alice'),
      billing: await notice(runner.token, 'carol'),
      removed: await notice(runner.token, 'frank'),
      'in another of the owner’s teams': await notice(runner.token, 'erin'),
      'no such account': await notice(runner.token, 'user_nobody'),
      'an account in no team': await notice(runner.token, 'dave'),
      'old-way token': await notice(oldToken, 'bob'),
    }
    for (const [who, answer] of Object.entries(refusals)) expect(answer, who).toEqual(member)
    expect(pushes).toEqual([])
    expect(await audited(team)).toEqual(['bob'])
  })

  it("to an owner whose token's account is no longer the owner role", async () => {
    // Ownership passed (R-51): the role says Bob, the token still says Alice.
    const { runner } = await acme()
    await env.DB.prepare(`UPDATE runner_roles SET account_id = 'bob' WHERE runner_id = ? AND role = 'owner'`).bind(runner.id).run()
    await notice(runner.token, 'bob')
    await notice(runner.token, 'alice')
    expect(pushes).toEqual([])
  })

  it('and still refuses a malformed request out loud, whoever it names', async () => {
    const { runner } = await acme()
    expect((await post('/v1/notify/member', { account: 'bob', kind: 'other', event: 'e' }, runner.token)).text).toBe('{"error":"kind"}')
    expect((await post('/v1/notify/member', { account: 'bob', kind: 'login' }, runner.token)).text).toBe('{"error":"event"}')
    expect((await post('/v1/notify/member', { kind: 'login', event: 'e' }, runner.token)).text).toBe('{"error":"account"}')
    expect((await post('/v1/notify/member', { account: 'bob', kind: 'login', event: 'e' })).status).toBe(401)
    // A body past the cap, valid in every other way, is refused unread.
    const padded = { account: 'bob', kind: 'login', event: 'e-big', pad: 'x'.repeat(NOTICE_BODY_MAX) }
    expect((await post('/v1/notify/member', padded, runner.token)).text).toBe('{"error":"body"}')
    expect(pushes).toEqual([])
  })
})

describe('a member whose own item needs them (ov-633)', () => {
  const needsYou = (token: string, account: string) => notice(token, account, { kind: 'needs_you', runner: 'run-1' })

  it("reaches each of their devices with what it is about sealed, and nobody else's", async () => {
    const { team, runner } = await acme()
    await browser('bob', 'bobs-laptop')
    const sent = await notice(runner.token, 'bob', { kind: 'needs_you', sealed })
    expect(JSON.parse(sent.text)).toEqual({ ok: true, sent: true })
    expect([pushes.map(p => p.token), wakes]).toEqual([['bobs-iphone'], ['bobs-laptop']])
    expect(pushes[0].body.aps.alert).toEqual({ title: 'Far Cooler', body: 'Something needs your attention.' })
    expect(pushes[0].body.fc).toEqual({ kind: 'needs_you', k: K, c: noticeSeal.sealed })
    expect((await read('bob')).map(n => [n.kind, n.sealed])).toEqual([['needs_you', sealed]])
    // L2: no audit line for a push that can come every two minutes.
    expect(await audited(team)).toEqual([])
  })

  it('from an older runner still goes, and what it names in the clear goes nowhere', async () => {
    const { runner } = await acme()
    await browser('bob', 'bobs-laptop')
    const sent = await notice(runner.token, 'bob', { kind: 'needs_you', class: 'decision', runner: 'run-1', task: 'bil-7', terminal: '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d' })
    expect(JSON.parse(sent.text)).toEqual({ ok: true, sent: true })
    const kept = await env.DB.prepare('SELECT * FROM account_notices').all()
    expect(JSON.stringify([pushes, kept.results])).not.toMatch(/bil-7|run-1|0190a3c4|build-box/)
  })

  it('goes once the runner’s count says something was handled, and stays while they are in the team', async () => {
    const { team, runner } = await acme()
    await browser('bob', 'bobs-laptop')
    const count = (needsYou: number) => post('/v1/notify', { kind: 'count', install: 'one', needsYou }, runner.token)
    await count(2)
    await notice(runner.token, 'bob', { kind: 'needs_you', sealed })
    await notice(runner.token, 'bob', { sealed })
    // A pairing of his own that goes takes nothing of the team's runner with it.
    const own = JSON.parse((await post('/v1/daemons', { label: 'This Mac' }, await sessionFor('bob'))).text)
    expect(own.token).toBeTruthy()
    const { id } = (await env.DB.prepare(`SELECT id FROM daemons WHERE account_id = 'bob'`).first<{ id: string }>())!
    expect(await deleteOwned(env as never, 'bob', 'daemons', id)).toBe(true)
    await count(2)
    expect((await read('bob')).map(n => n.kind).sort()).toEqual(['login', 'needs_you'])
    await count(1)
    expect((await read('bob')).map(n => n.kind)).toEqual(['login'])
    // Withdrawn, a runner can't say what was handled, so nothing of it stays.
    await post('/v1/heartbeat', { withdrawn: true, install: 'one' }, runner.token)
    expect(await read('bob')).toEqual([])
    await notice(runner.token, 'bob', { kind: 'approval', sealed })
    expect(await read('bob')).toHaveLength(1)
    await as('alice', 'teams/members/remove', { team, user: 'bob' })
    expect(await read('bob')).toEqual([])
  })

  it('is refused for the owner and an outsider with the answer a push gets', async () => {
    const { runner } = await acme()
    await teamWith('mallory', [], 'Elsewhere')
    await install('mallory', 'mallorys-iphone')
    expect(JSON.parse((await needsYou(runner.token, 'bob')).text)).toEqual({ ok: true, sent: true })
    pushes = []
    // Each refusal reads as a member with no phone: nothing was sent.
    const none = { status: 200, text: '{"ok":true,"sent":false}' }
    for (const who of ['alice', 'mallory', 'user_nobody']) {
      const answer = await needsYou(runner.token, who)
      expect({ status: answer.status, text: answer.text }, who).toEqual(none)
    }
    expect(pushes).toEqual([])
  })

  it('says sent only when a push went: not with nothing subscribed, nor when the push service refuses', async () => {
    const team = await teamWith('alice', ['bob', 'carol'])
    const runner = await runnerIn('alice', team, 'build-box')
    // Bob has only a retired app.
    await retired('bob', 'bobs-old-iphone')
    expect(JSON.parse((await needsYou(runner.token, 'bob')).text)).toEqual({ ok: true, sent: false })
    // Carol's phone is refused by Apple.
    await install('carol', 'carols-iphone')
    refusing = true
    expect(JSON.parse((await needsYou(runner.token, 'carol')).text)).toEqual({ ok: true, sent: false })
    refusing = false
    pushes = []
    // That took no slot: the next one a moment later goes.
    expect(JSON.parse((await needsYou(runner.token, 'carol')).text)).toEqual({ ok: true, sent: true })
    expect(pushes.map(p => p.token)).toEqual(['carols-iphone'])
    // Throttled within the window: she was told, so it still says sent.
    pushes = []
    expect(JSON.parse((await needsYou(runner.token, 'carol')).text)).toEqual({ ok: true, sent: true })
    expect(pushes).toEqual([])
  })

  it('is one buzz per two minutes, and its own count apart from a login', async () => {
    const { runner } = await acme()
    await needsYou(runner.token, 'bob')
    await needsYou(runner.token, 'bob')
    expect(pushes.length).toBe(1)
    // A login push isn't held back by a Needs You one, nor the other way.
    await notice(runner.token, 'bob')
    expect(pushes.length).toBe(2)
    await env.DB.prepare(`UPDATE member_notices SET sent_at = sent_at - ? WHERE kind = 'needs_you'`)
      .bind(NEEDS_YOU_NOTICE_EVERY_MS - 1_000)
      .run()
    await needsYou(runner.token, 'bob')
    expect(pushes.length).toBe(2)
    await env.DB.prepare(`UPDATE member_notices SET sent_at = sent_at - 1001 WHERE kind = 'needs_you'`).run()
    await needsYou(runner.token, 'bob')
    expect(pushes.length).toBe(3)
    expect(pushes[2].body.aps.alert.title).toBe('Far Cooler')
  })
})

describe('the limits', () => {
  it('send at most one push per member per runner every six hours', async () => {
    const { team, runner } = await acme()
    await notice(runner.token, 'bob')
    await notice(runner.token, 'bob')
    expect(pushes.length).toBe(1)
    // Carol is her own count.
    await notice(runner.token, 'carol')
    expect(pushes.map(p => p.token)).toEqual(['bobs-iphone', 'carols-iphone'])
    // Another runner in the team is its own count too.
    const other = await runnerIn('alice', team, 'gpu-box')
    await notice(other.token, 'bob')
    expect(pushes.length).toBe(3)

    // Six hours on, Bob may hear from the first runner again.
    await env.DB.prepare(`UPDATE member_notices SET sent_at = sent_at - ? WHERE runner_id = ?`)
      .bind(MEMBER_NOTICE_EVERY_MS - 60_000, runner.id)
      .run()
    await notice(runner.token, 'bob')
    expect(pushes.length).toBe(3)
    await env.DB.prepare(`UPDATE member_notices SET sent_at = sent_at - 60001 WHERE runner_id = ?`).bind(runner.id).run()
    await notice(runner.token, 'bob')
    expect(pushes.length).toBe(4)
    expect(await audited(team)).toEqual(['bob', 'carol', 'bob', 'bob'])
  })

  it('send nothing for an event id already used, even after six hours', async () => {
    const { runner } = await acme()
    const once = { account: 'bob', kind: 'login', event: 'stop-1' }
    const first = await post('/v1/notify/member', once, runner.token)
    await env.DB.prepare(`UPDATE member_notices SET sent_at = sent_at - ?`).bind(MEMBER_NOTICE_EVERY_MS + 1).run()
    const again = await post('/v1/notify/member', once, runner.token)
    expect(again).toEqual(first)
    expect(pushes.length).toBe(1)
    await post('/v1/notify/member', { ...once, event: 'stop-2' }, runner.token)
    expect(pushes.length).toBe(2)
  })
})
