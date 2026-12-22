// Whose a runner's sealed notice is (ov-1926): the runner's, by its install,
// whatever token it holds now; and nobody's once the runner is gone.

import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import noticeSeal from '../../../test/fixtures/notice-seal.json'
import { deleteOwned } from '../src/account'
import { RUNNER_NAMESPACE, removeRunnerAs, runnerStatement } from '../src/directory/runners'
import worker from '../src/index'
import { makeKey, type TestKey } from './sshsig-signer'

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
const vapid = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
const bindings = {
  ...env,
  WEB_PUSH_PUBLIC_KEY: base64Url(new Uint8Array(await crypto.subtle.exportKey('raw', vapid.publicKey) as ArrayBuffer)),
  WEB_PUSH_PRIVATE_JWK: JSON.stringify(await crypto.subtle.exportKey('jwk', vapid.privateKey)),
}

async function sessionFor(user: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = { sub: user, iss: (env as any).WORKOS_ISSUER, client_id: (env as any).WORKOS_CLIENT_ID, sid: 'session_test', iat: now, exp: now + 3600 }
  const text = `${base64Url(JSON.stringify({ alg: 'RS256', kid: 'test-key' }))}.${base64Url(JSON.stringify(claims))}`
  return `${text}.${base64Url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signing.privateKey, new TextEncoder().encode(text))))}`
}

async function call(path: string, body: unknown, bearer: string): Promise<any> {
  const waiting: Promise<unknown>[] = []
  const response = await worker.fetch(
    new Request(`https://relay.test${path}`, { method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) }),
    bindings as never,
    { waitUntil: (p: Promise<unknown>) => void waiting.push(p), passThroughOnException() {} } as never,
  )
  await Promise.allSettled(waiting)
  expect(response.status, path).toBe(200)
  return await response.json()
}
const as = async (user: string, route: string, body: unknown = {}) => await call(`/v1/directory/${route}`, body, await sessionFor(user))

const ALICE = 'source-alice'
const BOB = 'source-bob'
const K = `SHA256:${'A'.repeat(43)}`
const sealed = [{ k: K, c: noticeSeal.sealed }]
/// A summary that isn't the fixture's, to tell one from the other.
const older = [{ k: K, c: 'X'.repeat(124) }]

/// The kinds `user`'s browsers would be told of, and the ciphertext of each.
async function told(user = ALICE): Promise<[string, string][]> {
  const { notices } = await call('/v1/account/notices', {}, await sessionFor(user))
  return notices.filter((n: any) => n.sealed).map((n: any) => [n.kind, n.sealed[0].c]).sort()
}
/// The runner `install` speaking with `token`.
const says = (token: string, install: string, body: object) => call('/v1/notify', { kind: 'count', install, ...body }, token)
/// Pair the old way: a new token, which names no install until it speaks.
const pairAgain = async (user = ALICE) => (await call('/v1/daemons', { label: 'This Mac' }, await sessionFor(user))).token as string

/// `user` adds the runner `box`, or takes it with `claim`.
async function add(user: string, team: string, box: TestKey, install: string, action: 'register' | 'claim' = 'register') {
  const issuedAt = Date.now()
  const proof = await box.sign(RUNNER_NAMESPACE, runnerStatement(action, user, team, install, 'https://relay.test', issuedAt))
  return await as(user, `runners/${action}`, { team, install, name: install, runnerKey: box.line, issuedAt, proof }) as { runner: string; token: string }
}
const home = async (user: string): Promise<string> => (await as(user, 'me')).teams.find((t: any) => t.personal).id

beforeEach(async () => {
  for (const table of ['runner_roles', 'runners', 'daemons', 'audit', 'account_notices', 'web_push']) await env.DB.prepare(`DELETE FROM ${table}`).run()
  vi.stubGlobal('fetch', async (input: any) => {
    const url = typeof input === 'string' ? input : input.url
    return url.includes('/sso/jwks/') ? new Response(JSON.stringify({ keys: [publicJwk] })) : new Response(null, { status: 201 })
  })
  for (const user of [ALICE, BOB]) {
    await as(user, 'me')
    await env.DB.prepare('INSERT INTO web_push (endpoint, account_id) VALUES (?, ?)').bind(`https://fcm.googleapis.com/fcm/send/${user}`, user).run()
  }
})

describe('a runner paired again', () => {
  it('replaces the summary its old token left, and takes it back once the item is handled', async () => {
    await says(await pairAgain(), 'one', { needsYou: 1, web: 'needs', sealed: older })
    const fresh = await pairAgain()
    await says(fresh, 'one', { needsYou: 1, web: 'needs', sealed })
    expect(await told(), 'one runner, one summary').toEqual([['needs_you', noticeSeal.sealed]])
    await says(fresh, 'one', { needsYou: 0 })
    expect(await told()).toEqual([])
  })

  it("takes its old token's summary back when its first count says one was handled in between", async () => {
    await says(await pairAgain(), 'other', { needsYou: 1, web: 'needs', sealed })
    for (const left of [1, 0]) {
      await says(await pairAgain(), 'one', { needsYou: 2, web: 'needs', sealed: older })
      await says(await pairAgain(), 'one', { needsYou: left })
      expect(await told(), `${left} left`).toEqual([['needs_you', noticeSeal.sealed]])
    }
  })

  it('ends the red main its old token told of', async () => {
    await says(await pairAgain(), 'one', { web: 'main_red', sealed })
    const fresh = await pairAgain()
    await says(fresh, 'one', { web: 'main_red', sealed: older })
    expect(await told()).toEqual([['main_red', older[0]!.c]])
    await says(await pairAgain(), 'one', { web: 'main_green' })
    expect(await told()).toEqual([])
  })

  it('keeps its summary through a new directory token, and still answers for it', async () => {
    const [team, box] = [await home(ALICE), await makeKey('box')]
    await says((await add(ALICE, team, box, 'one')).token, 'one', { needsYou: 1, web: 'needs', sealed })
    const again = await add(ALICE, team, box, 'one')
    await call('/v1/heartbeat', { install: 'one' }, again.token)
    expect(await told(), 'nothing was handled').toHaveLength(1)
    await says(again.token, 'one', { needsYou: 0 })
    expect(await told()).toEqual([])
  })
})

describe("a runner that is no longer the account's", () => {
  /// Runner `one` as `ALICE`'s, told of something, beside another of hers.
  async function two() {
    const [team, box] = [await home(ALICE), await makeKey('box')]
    const one = await add(ALICE, team, box, 'one')
    await says(await pairAgain(), 'other', { needsYou: 1, web: 'needs', sealed })
    for (const web of ['needs', 'main_red', 'landed', 'finished']) await says(one.token, 'one', { needsYou: 1, web, sealed: older })
    expect(await told()).toHaveLength(5)
    return { box, ...one }
  }
  const others = [['needs_you', noticeSeal.sealed]]

  it('takes its notices with it when it is removed', async () => {
    const { runner } = await two()
    expect((await removeRunnerAs(bindings as never, ALICE, runner)).status).toBe(200)
    expect(await told()).toEqual(others)
  })

  it('takes them when its token is revoked, and not while another token is left', async () => {
    await two()
    const spare = await pairAgain()
    await says(spare, 'one', { needsYou: 1 })
    const row = async (which: string) => (await env.DB.prepare(`SELECT id FROM daemons d WHERE install_id = (SELECT install_id FROM daemons ORDER BY created_at LIMIT 1) AND ${which} EXISTS (SELECT 1 FROM runners WHERE daemon_id = d.id)`).first<{ id: string }>())!.id
    const [named, old] = [await row(''), await row('NOT')]
    await says(spare, 'one', { needsYou: 2, web: 'needs', sealed: older })
    expect(await deleteOwned(bindings as never, ALICE, 'daemons', named)).toBe(true)
    expect(await told()).toHaveLength(5)
    expect(await deleteOwned(bindings as never, ALICE, 'daemons', old)).toBe(true)
    expect(await told()).toEqual(others)
  })

  it('takes them when someone else claims it', async () => {
    const { box } = await two()
    await add(BOB, await home(BOB), box, 'one', 'claim')
    expect(await told()).toEqual(others)
  })

  it('takes them when it is unpaired', async () => {
    const { token } = await two()
    await call('/v1/heartbeat', { withdrawn: true, install: 'one' }, token)
    expect(await told()).toEqual(others)
  })

  it('takes them from a member who left the team it stays in', async () => {
    const team = (await as(ALICE, 'teams/create', { name: 'Acme' })).team.id
    const { code } = await as(ALICE, 'teams/invites/create', { team, uses: 1, role: 'member' })
    await as(BOB, 'invites/accept', { code })
    const { token } = await add(BOB, team, await makeKey('box'), 'one')
    await says(token, 'one', { needsYou: 1, web: 'needs', sealed })
    expect(await told(BOB)).toHaveLength(1)
    await as(ALICE, 'teams/members/remove', { team, user: BOB })
    expect(await told(BOB)).toEqual([])
  })
})
