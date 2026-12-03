import { env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import worker from '../src/index'
import { PINS_MAX, STATEMENT_MAX } from '../src/web-pins'

// A passkey's pin statements (ov-1597): only its own account reads or writes
// them, a save replaces only that account's statements under the same
// passkey, and there is a ceiling on how many one account keeps. The relay
// doesn't check the signature (the page does, test in services/web
// test/pins.test.ts), so these are shapes, not real assertions. Against the
// real migration chain in workerd's D1.

const signing = (await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
)) as CryptoKeyPair
const publicJwk = { ...(await crypto.subtle.exportKey('jwk', signing.publicKey)), kid: 'test-key' }

function base64Url(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

async function sessionFor(user: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = { sub: user, iss: (env as any).WORKOS_ISSUER, client_id: (env as any).WORKOS_CLIENT_ID, sid: `sid_${user}`, iat: now, exp: now + 3600 }
  const header = base64Url(JSON.stringify({ alg: 'RS256', kid: 'test-key' }))
  const payload = base64Url(JSON.stringify(claims))
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signing.privateKey, new TextEncoder().encode(`${header}.${payload}`))
  return `${header}.${payload}.${base64Url(new Uint8Array(signature))}`
}

const ctx = { waitUntil() {}, passThroughOnException() {} } as never

async function call(method: string, user: string | null, body: string | undefined, path: string): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await worker.fetch(
    new Request(`https://relay.test${path}`, { method, headers: user ? { authorization: `Bearer ${await sessionFor(user)}` } : {}, body }),
    env as never,
    ctx,
  )
  return { status: response.status, body: await response.json(), headers: response.headers }
}

const CRED = base64Url(new Uint8Array(16).fill(7))
const OTHER = base64Url(new Uint8Array(16).fill(8))

/// A statement as the page makes it, for `credential`, told apart by `n`.
const statementOf = (n: number, credential = CRED) => JSON.stringify({ v: 'farcooler-pin-v1', rp: 'app.canary.farcooler.com', account: 'x', credential, spki: 'AA', issued: n, runners: [{ id: `r${n}`, label: 'studio', user: 'u', host_key: 'SHA256:x', at: n }] })
const pinOf = (n: number, credential = CRED, replaces: string[] = []) => ({ credential, statement: statementOf(n, credential), authenticatorData: 'AAAA', clientDataJSON: 'eyJ9', signature: 'MEUC', replaces })

const save = (user: string | null, body: unknown) => call('POST', user, typeof body === 'string' ? body : JSON.stringify(body), '/v1/web/pins/save')
const list = (user: string | null) => call('GET', user, undefined, '/v1/web/pins')

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare(`DELETE FROM web_pins`), env.DB.prepare(`DELETE FROM accounts`)])
  vi.stubGlobal('fetch', async (input: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return new Response(JSON.stringify({ keys: [publicJwk] }))
    return new Response('{}')
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a passkey’s pin statements', () => {
  it('are kept for their own account and read back as signed, newest first', async () => {
    const first = await save('alice', pinOf(1))
    expect(first.status).toBe(200)
    await save('alice', pinOf(2))
    const read = await list('alice')
    expect(read.status).toBe(200)
    expect(read.headers.get('cache-control')).toBe('no-store')
    expect(read.body.pins.map((p: any) => p.statement)).toEqual([statementOf(2), statementOf(1)])
    expect(read.body.pins[1]).toEqual({ id: first.body.id, credential: CRED, statement: statementOf(1), authenticatorData: 'AAAA', clientDataJSON: 'eyJ9', signature: 'MEUC' })
  })

  it('are named by the SHA-256 of the statement, so saving one again keeps one', async () => {
    const a = await save('alice', pinOf(1))
    const b = await save('alice', pinOf(1))
    expect(a.body.id).toBe(b.body.id)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(statementOf(1))))
    expect(a.body.id).toBe(base64Url(digest))
    expect((await list('alice')).body.pins).toHaveLength(1)
  })

  it('are never shown to another account, and another account can’t replace them', async () => {
    const kept = await save('alice', pinOf(1))
    expect((await list('bob')).body).toEqual({ pins: [] })
    await save('bob', pinOf(2, CRED, [kept.body.id]))
    expect((await list('alice')).body.pins.map((p: any) => p.id)).toEqual([kept.body.id])
  })

  it('replace only those named, under the same passkey', async () => {
    const one = await save('alice', pinOf(1))
    const other = await save('alice', pinOf(2, OTHER))
    await save('alice', pinOf(3, CRED, [one.body.id, other.body.id]))
    expect((await list('alice')).body.pins.map((p: any) => p.statement).sort()).toEqual([statementOf(2, OTHER), statementOf(3)].sort())
  })

  it('stop at PINS_MAX per account without dropping any, and a replacing save still fits', async () => {
    const ids: string[] = []
    for (let n = 0; n < PINS_MAX; n++) ids.push((await save('alice', pinOf(n))).body.id)
    const full = await save('alice', pinOf(99))
    expect(full.status).toBe(409)
    expect(full.body).toEqual({ error: 'full' })
    expect((await list('alice')).body.pins).toHaveLength(PINS_MAX)
    // One already kept saves again; one that replaces another takes its place.
    expect((await save('alice', pinOf(0))).status).toBe(200)
    expect((await save('alice', pinOf(99, CRED, [ids[0]]))).status).toBe(200)
    expect((await list('alice')).body.pins).toHaveLength(PINS_MAX)
  })

  it('refuse what can’t be a statement for that passkey', async () => {
    const bad: unknown[] = [
      'not json',
      { ...pinOf(1), credential: 'not base64url!' },
      { ...pinOf(1), statement: 'not json' },
      { ...pinOf(1), statement: statementOf(1, OTHER) },
      { ...pinOf(1), statement: JSON.stringify({ ...JSON.parse(statementOf(1)), v: 'farcooler-pin-v2' }) },
      { ...pinOf(1), signature: 'A'.repeat(129) },
      { ...pinOf(1), authenticatorData: 'not base64url!' },
      { ...pinOf(1), replaces: 'nope' },
      { ...pinOf(1), replaces: Array(PINS_MAX + 1).fill('AA') },
    ]
    for (const body of bad) expect((await save('alice', body)).status, JSON.stringify(body).slice(0, 80)).toBe(400)
    expect((await save('alice', { ...pinOf(1), statement: 'x'.repeat(STATEMENT_MAX + 1) })).status).toBe(413)
    expect((await list('alice')).body.pins).toEqual([])
  })

  it('need a session', async () => {
    expect((await list(null)).status).toBe(401)
    expect((await save(null, pinOf(1))).status).toBe(401)
    expect((await call('PUT', 'alice', undefined, '/v1/web/pins')).status).toBe(405)
  })
})
