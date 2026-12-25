// A runner joining its owner's account from its own terminal (ov-1490),
// against the real migration chain in workerd's D1: the ticket, the claim and
// the approval are all checked in SQL.

import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import worker from '../src/index'
import { RUNNER_NAMESPACE, runnerStatement } from '../src/directory/runners'
import fixture from './fixtures/ceremony-reply.json'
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

/// A session with the claims a real WorkOS access token carries, which do not
/// include `email` (`workos.ts`): the email reaches the relay only from the
/// authenticate response, at sign-in and refresh (`signIn` below).
async function sessionFor(user: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    sub: user,
    iss: (env as any).WORKOS_ISSUER,
    client_id: (env as any).WORKOS_CLIENT_ID,
    sid: 'session_test',
    iat: now,
    exp: now + 3600,
  }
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

const RELAY = 'https://relay.test'
/// What the relay hands `waitUntil` (a new runner's notice); each call awaits it.
const waiting: Promise<unknown>[] = []
const ctx = { waitUntil: (p: Promise<unknown>) => void waiting.push(p), passThroughOnException() {} } as never

async function call(path: string, body: unknown, user?: string, method = 'POST'): Promise<{ status: number; body: any }> {
  const response = await worker.fetch(
    new Request(`${RELAY}${path}`, {
      method,
      headers: user ? { authorization: `Bearer ${await sessionFor(user)}` } : {},
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    }),
    env as never,
    ctx,
  )
  await Promise.allSettled(waiting.splice(0))
  return { status: response.status, body: await response.json() }
}

const CEREMONY = fixture.offer.ceremony
const ALICE = 'join-alice'

/// A signed-in person's ticket for the command their browser shows.
async function ticket(user = ALICE): Promise<{ ticket: string; team: string }> {
  expect((await call('/v1/directory/me', {}, user)).status).toBe(200)
  const made = await call('/v1/join/ticket', { ceremony: CEREMONY }, user)
  expect(made.status).toBe(200)
  return made.body
}

/// The fields `farcooler join` signs for `register`, by `box`.
async function proof(box: TestKey, claim: string, team: string, user = ALICE, name = 'studio') {
  const issuedAt = Date.now()
  return {
    claim,
    install: 'join-install',
    name,
    runnerKey: box.line,
    issuedAt,
    proof: await box.sign(RUNNER_NAMESPACE, runnerStatement('register', user, team, 'join-install', RELAY, issuedAt)),
  }
}

const runners = async () => (await env.DB.prepare(`SELECT name FROM runners ORDER BY name`).all<{ name: string }>()).results
const notices = async () => (await env.DB.prepare(`SELECT account_id, kind, title FROM account_notices`).all()).results
const audited = async () => (await env.DB.prepare(`SELECT action FROM audit ORDER BY id`).all<{ action: string }>()).results.map(r => r.action)

beforeEach(async () => {
  for (const table of ['join_tickets', 'ceremony_replies', 'runner_invitations', 'runner_roles', 'runners', 'daemons', 'audit', 'account_notices']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run()
  }
})

describe('farcooler join (ov-1490)', () => {
  it('posts the sealed reply under the ticket, and adds the runner only once the person approves', async () => {
    const t = await ticket()
    expect((await call('/v1/join/check', { ticket: t.ticket })).status).toBe(200)
    const replied = await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })
    expect(replied.status).toBe(200)
    // The ticket is spent: no second reply, and a check says so.
    expect((await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).status).toBe(404)
    expect((await call('/v1/join/check', { ticket: t.ticket })).status).toBe(404)
    // The browser reads it as its own account's.
    const read = await call(`/v1/ceremony/reply/${CEREMONY}`, null, ALICE, 'GET')
    expect(read.body.replies.map((r: any) => [r.sealed, r.posted_by])).toEqual([[fixture.sealed, ALICE]])

    const box = await makeKey('runner')
    const early = await call('/v1/join/register', await proof(box, replied.body.claim, t.team))
    expect([early.status, early.body.error]).toEqual([409, 'waiting'])
    expect(await runners()).toEqual([])

    expect((await call('/v1/join/approve', { ceremony: CEREMONY }, ALICE)).status).toBe(200)
    const added = await call('/v1/join/register', await proof(box, replied.body.claim, t.team))
    expect(added.status).toBe(200)
    expect(added.body.token).toMatch(/^[0-9a-f]{64}$/)
    expect(await runners()).toEqual([{ name: 'studio' }])
    expect(await audited()).toEqual(['runner.join_approved', 'runner.registered'])
    // Once: the claim is spent with the runner.
    expect((await call('/v1/join/register', await proof(box, replied.body.claim, t.team))).status).toBe(404)
  })

  it('approves nothing without a session, for another account, or before a reply', async () => {
    const t = await ticket()
    expect((await call('/v1/join/ticket', { ceremony: CEREMONY })).status).toBe(401)
    expect((await call('/v1/join/approve', { ceremony: CEREMONY }, ALICE)).status).toBe(404)
    const claim = (await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).body.claim
    expect((await call('/v1/join/approve', { ceremony: CEREMONY })).status).toBe(401)
    expect((await call('/v1/join/approve', { ceremony: CEREMONY }, 'join-mallory')).status).toBe(404)
    const box = await makeKey('runner')
    expect((await call('/v1/join/register', await proof(box, claim, t.team))).status).toBe(409)
    expect(await runners()).toEqual([])
  })

  it('takes no reply or runner without a live ticket and claim', async () => {
    const t = await ticket()
    for (const bad of ['0'.repeat(64), 'nope', undefined]) {
      expect((await call('/v1/join/reply', { ticket: bad, sealed: fixture.sealed })).status).toBe(404)
      expect((await call('/v1/join/register', { claim: bad })).status).toBe(404)
    }
    expect((await call('/v1/join/reply', { ticket: t.ticket, sealed: 'SHA256:clear' })).status).toBe(400)
    await env.DB.prepare(`UPDATE join_tickets SET expires_at = ?`).bind(Date.now() - 1).run()
    expect((await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).status).toBe(404)
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM ceremony_replies`).first<{ n: number }>())?.n).toBe(0)
  })

  it("registers on the runner's own signature for that account and team, and a bad proof keeps the claim", async () => {
    const t = await ticket()
    const claim = (await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).body.claim
    await call('/v1/join/approve', { ceremony: CEREMONY }, ALICE)
    const box = await makeKey('runner')
    const wrong = await call('/v1/join/register', await proof(box, claim, t.team, 'join-mallory'))
    expect([wrong.status, wrong.body.error]).toEqual([403, 'proof'])
    expect(await runners()).toEqual([])
    expect((await call('/v1/join/register', await proof(box, claim, t.team))).status).toBe(200)
  })

  it('tells a live ticket whether its own account lists the runner asking, and under what name (ov-2040)', async () => {
    const box = await makeKey('runner')
    const asks = async (user: string, runnerKey?: unknown) => (await call('/v1/join/check', { ticket: (await ticket(user)).ticket, runnerKey })).body
    expect(await asks(ALICE, box.line)).toMatchObject({ ok: true, listed: null })
    const t = await ticket()
    const claim = (await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).body.claim
    await call('/v1/join/approve', { ceremony: CEREMONY }, ALICE)
    expect((await call('/v1/join/register', await proof(box, claim, t.team))).status).toBe(200)

    expect(await asks(ALICE, box.line)).toMatchObject({ ok: true, listed: 'studio' })
    // Another runner of hers, a CLI that sends no key, and someone else's account.
    expect((await asks(ALICE, (await makeKey('runner')).line)).listed).toBeNull()
    for (const none of [undefined, null, 'nope']) expect(await asks(ALICE, none)).toMatchObject({ ok: true, listed: null })
    expect((await asks('join-mallory', box.line)).listed).toBeNull()
    expect(await call('/v1/join/check', { ticket: '0'.repeat(64), runnerKey: box.line })).toEqual({ status: 404, body: { error: 'not found' } })
    // A teammate's runner she has no role on isn't on her page either.
    await env.DB.prepare(`DELETE FROM runner_roles WHERE account_id = ?`).bind(ALICE).run()
    expect((await asks(ALICE, box.line)).listed).toBeNull()
  })

  it("names the ticket's account by its verified email and never an unverified one (ov-2147)", async () => {
    const asks = async (user: string) => (await call('/v1/join/check', { ticket: (await ticket(user)).ticket })).body
    await ticket()
    const emails = (email: string, verified: string | null) =>
      env.DB.prepare(`UPDATE accounts SET email = ?, verified_email = ? WHERE id = ?`).bind(email, verified, ALICE).run()
    await emails('alice@example.com', 'alice@example.com')
    expect(await asks(ALICE)).toEqual({ ok: true, account: ALICE, email: 'alice@example.com', listed: null })
    // Someone else's command is their account's, whoever runs it.
    expect(await asks('join-mallory')).toEqual({ ok: true, account: 'join-mallory', email: null, listed: null })
    await emails('owner@example.com', null)
    expect(await asks(ALICE)).toEqual({ ok: true, account: ALICE, email: null, listed: null })
  })

  /// Recovery, and Set Up on another browser: the same runner joins again.
  it('lets its owner join a listed runner again, with a new token, and lets no other account take it', async () => {
    const box = await makeKey('runner')
    const joinAs = async (user: string) => {
      const t = await ticket(user)
      const claim = (await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).body.claim
      expect((await call('/v1/join/approve', { ceremony: CEREMONY }, user)).status).toBe(200)
      return await call('/v1/join/register', await proof(box, claim, t.team, user))
    }
    const connected = { account_id: ALICE, kind: 'runner_connected', title: 'A runner was connected to your account' }
    const first = await joinAs(ALICE)
    // A new runner is told to every device, as `runner connect`'s is (ov-1907).
    expect(first.body.already).toBeUndefined()
    expect(await notices()).toEqual([connected])
    // Renamed on Account, it keeps that name when it joins again.
    await env.DB.prepare(`UPDATE runners SET name = 'Studio Mini'`).run()
    await env.DB.prepare(`INSERT INTO audit (team_id, actor, action, subject, at) SELECT team_id, ?, 'runner.renamed', id, 1 FROM runners`).bind(ALICE).run()
    const again = await joinAs(ALICE)
    expect(again.status).toBe(200)
    expect(again.body).toMatchObject({ already: true, name: 'Studio Mini' })
    // Nothing new was added, so nothing more is told.
    expect(await notices()).toEqual([connected])
    expect(again.body.runner).toBe(first.body.runner)
    expect(again.body.token).not.toBe(first.body.token)
    expect(await runners()).toEqual([{ name: 'Studio Mini' }])

    // Each of these tickets shares the fixture's ceremony, so clear the first
    // account's reply and tickets before another account answers it.
    await env.DB.prepare(`DELETE FROM ceremony_replies`).run()
    await env.DB.prepare(`DELETE FROM join_tickets`).run()
    const taken = await joinAs('join-mallory')
    expect([taken.status, taken.body.error]).toEqual([409, 'registered'])
    expect(await runners()).toEqual([{ name: 'Studio Mini' }])
  })

  /// An invitation's second way on (ov-1588): someone who can sign in to a
  /// teammate's runner runs the invitee's command there. The browser is
  /// enrolled by the runner itself; the relay adds nothing, and says the
  /// runner is already in a team the invitee is in, so the command ends as
  /// done rather than telling them to claim a teammate's runner.
  it("ends cleanly for an invitee on a teammate's runner, which stays the owner's", async () => {
    const BOB = 'join-bob'
    for (const user of [ALICE, BOB]) expect((await call('/v1/directory/me', {}, user)).status).toBe(200)
    const team = (await call('/v1/directory/teams/create', { name: 'Acme' }, ALICE)).body.team.id
    const code = (await call('/v1/directory/teams/invites/create', { team, uses: 1, role: 'member' }, ALICE)).body.code
    expect((await call('/v1/directory/invites/accept', { code }, BOB)).status).toBe(200)
    const box = await makeKey('runner')
    const issuedAt = Date.now()
    const made = await call(
      '/v1/directory/runners/register',
      {
        team,
        install: 'join-install',
        name: 'studio',
        runnerKey: box.line,
        issuedAt,
        proof: await box.sign(RUNNER_NAMESPACE, runnerStatement('register', ALICE, team, 'join-install', RELAY, issuedAt)),
      },
      ALICE,
    )
    expect(made.status).toBe(200)
    const runner = made.body.runner
    expect((await call('/v1/directory/runners/invitations/create', { runner, user: BOB, level: 'viewer' }, ALICE)).body).toEqual({ ok: true })

    const t = await ticket(BOB)
    const claim = (await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).body.claim
    expect((await call('/v1/join/approve', { ceremony: CEREMONY }, BOB)).status).toBe(200)
    const joined = await call('/v1/join/register', await proof(box, claim, t.team, BOB))
    expect([joined.status, joined.body]).toEqual([409, { error: 'in_team' }])

    // Nothing granted or moved: one runner, Alice's, in Acme, with no token for Bob.
    const roles = await env.DB.prepare(`SELECT account_id, role FROM runner_roles WHERE runner_id = ?`).bind(runner).all()
    expect(roles.results).toEqual([{ account_id: ALICE, role: 'owner' }])
    expect((await env.DB.prepare(`SELECT team_id FROM runners WHERE id = ?`).bind(runner).first())?.team_id).toBe(team)
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM daemons WHERE account_id = ?`).bind(BOB).first<{ n: number }>())?.n).toBe(0)
    // The invitation has done its job and goes; the claim is spent.
    expect((await call('/v1/directory/runners/invitations/mine', {}, BOB)).body.invitations).toEqual([])
    expect(await audited()).toContain('runner.invitation_accepted')
    expect((await call('/v1/join/register', await proof(box, claim, t.team, BOB))).status).toBe(404)

    // Someone in no team with it is still refused, as before.
    await env.DB.prepare(`DELETE FROM ceremony_replies`).run()
    await env.DB.prepare(`DELETE FROM join_tickets`).run()
    const t2 = await ticket('join-mallory')
    const claim2 = (await call('/v1/join/reply', { ticket: t2.ticket, sealed: fixture.sealed })).body.claim
    expect((await call('/v1/join/approve', { ceremony: CEREMONY }, 'join-mallory')).status).toBe(200)
    const taken = await call('/v1/join/register', await proof(box, claim2, t2.team, 'join-mallory'))
    expect([taken.status, taken.body.error]).toEqual([409, 'registered'])
  })

  /// ov-2036: the touch at They Match also asks for the browser's session key.
  const SESSION = { request: '{"v":"farcooler-join-session-v1"}', statement: '{"v":"farcooler-pin-v1"}', authenticatorData: 'AAAA', clientDataJSON: 'BBBB', signature: 'CCCC' }
  const stateOf = async (user = ALICE) => await call('/v1/join/state', { ceremony: CEREMONY }, user)

  it('hands the approval’s session request to the runner once, and says when the browser is let in', async () => {
    const t = await ticket()
    const claim = (await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).body.claim
    expect((await stateOf()).status).toBe(404)
    expect((await call('/v1/join/approve', { ceremony: CEREMONY, session: SESSION }, ALICE)).status).toBe(200)
    expect((await stateOf()).body).toEqual({ state: 'waiting', sessionExpiresAt: null })
    // Before it registers, a runner has let nobody in.
    expect((await call('/v1/join/done', { claim, sessionExpiresAt: 5 })).status).toBe(404)

    const box = await makeKey('runner')
    const added = await call('/v1/join/register', await proof(box, claim, t.team))
    expect(added.status).toBe(200)
    expect(added.body.session).toEqual(SESSION)
    expect((await stateOf()).body).toEqual({ state: 'registered', sessionExpiresAt: null })
    expect((await env.DB.prepare(`SELECT session FROM join_tickets`).first<{ session: string | null }>())?.session).toBeNull()

    expect((await call('/v1/join/done', { claim: '0'.repeat(64), sessionExpiresAt: 5 })).status).toBe(404)
    expect((await call('/v1/join/done', { claim, sessionExpiresAt: 1234 })).status).toBe(200)
    expect((await call('/v1/join/done', { claim, sessionExpiresAt: 9999 })).status).toBe(404)
    expect((await stateOf()).body).toEqual({ state: 'let_in', sessionExpiresAt: 1234 })
    // The account's own to read.
    expect((await stateOf('join-mallory')).status).toBe(404)
    expect((await call('/v1/join/state', { ceremony: CEREMONY })).status).toBe(401)
  })

  it('takes an approval with no session request, and a runner that has no key to tell of', async () => {
    const t = await ticket()
    const claim = (await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).body.claim
    expect((await call('/v1/join/approve', { ceremony: CEREMONY }, ALICE)).status).toBe(200)
    const added = await call('/v1/join/register', await proof(await makeKey('runner'), claim, t.team))
    expect(added.body.session).toBeUndefined()
    expect((await call('/v1/join/done', { claim, sessionExpiresAt: null })).status).toBe(200)
    expect((await stateOf()).body).toEqual({ state: 'let_in', sessionExpiresAt: null })
  })

  it('refuses what can’t be a session request, and approves nothing with it', async () => {
    const t = await ticket()
    await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })
    for (const session of ['x', [], {}, { ...SESSION, signature: 'not base64url!' }, { ...SESSION, request: 'x'.repeat(2049) }, { ...SESSION, statement: undefined }]) {
      expect((await call('/v1/join/approve', { ceremony: CEREMONY, session }, ALICE)).status).toBe(400)
    }
    expect((await call('/v1/join/approve', { ceremony: CEREMONY, session: { ...SESSION, statement: 'x'.repeat(60_000) } }, ALICE)).status).toBe(413)
    expect((await env.DB.prepare(`SELECT approved_at FROM join_tickets`).first<{ approved_at: number | null }>())?.approved_at).toBeNull()
  })

  it('keeps no ticket or claim in the clear', async () => {
    const t = await ticket()
    const claim = (await call('/v1/join/reply', { ticket: t.ticket, sealed: fixture.sealed })).body.claim
    const rows = JSON.stringify((await env.DB.prepare(`SELECT * FROM join_tickets`).all()).results)
    expect(rows).not.toContain(t.ticket)
    expect(rows).not.toContain(claim)
  })
})
