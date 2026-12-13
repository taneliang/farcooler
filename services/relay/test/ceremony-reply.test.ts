import { env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import worker from '../src/index'
import { REPLIES_MAX, REPLY_MAX, REPLY_TTL_MS } from '../src/ceremony-reply'
import fixture from './fixtures/ceremony-reply.json'

// The sealed ceremony reply (ov-769): who may post one, who may read it, that
// a read takes it, that it doesn't outlive 120 s, and that nothing in the
// clear reaches D1 or the logs. Against the real migration chain in workerd's
// D1, because the reader check and the delete-on-read are both SQL.
//
// `fixtures/ceremony-reply.json` is a reply sealed by the Rust code itself
// (`write_the_relays_fixture` in crates/ceremony/src/seal_tests.rs), and
// `the_relays_fixture_is_a_real_sealed_reply` opens it, so the host key it
// carries is really inside the ciphertext this suite posts.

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

function fromBase64Url(text: string): string {
  const padded = text.replaceAll('-', '+').replaceAll('_', '/')
  return atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='))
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

async function call(method: string, path: string, user: string | null, body?: string): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await worker.fetch(
    new Request(`https://relay.test${path}`, {
      method,
      headers: user ? { authorization: `Bearer ${await sessionFor(user)}` } : {},
      body,
    }),
    env as never,
    ctx,
  )
  return { status: response.status, body: await response.json(), headers: response.headers }
}

const CEREMONY = fixture.offer.ceremony
const ALICE = fixture.offer.account

const post = (user: string | null, body: unknown = { ceremony: CEREMONY, account: ALICE, sealed: fixture.sealed }) =>
  call('POST', '/v1/ceremony/reply', user, typeof body === 'string' ? body : JSON.stringify(body))
const take = (user: string | null, ceremony = CEREMONY) => call('GET', `/v1/ceremony/reply/${ceremony}`, user)

async function stored(): Promise<Record<string, unknown>[]> {
  return (await env.DB.prepare(`SELECT * FROM ceremony_replies`).all()).results
}

/// A team `id` holding `members`, each with a role. `personal`, when given,
/// makes it that account's personal team.
async function team(id: string, members: [string, 'admin' | 'member' | 'billing'][], personal: string | null = null): Promise<void> {
  const now = Date.now()
  await env.DB.batch([
    ...members.map(([account]) => env.DB.prepare(`INSERT OR IGNORE INTO accounts (id, created_at) VALUES (?, ?)`).bind(account, now)),
    env.DB.prepare(`INSERT INTO teams (id, name, personal_of, created_at) VALUES (?, 'Team', ?, ?)`).bind(id, personal, now),
    ...members.map(([account, role]) =>
      env.DB.prepare(`INSERT INTO memberships (team_id, account_id, role, joined_at) VALUES (?, ?, ?, ?)`).bind(id, account, role, now),
    ),
  ])
}

/// What a read answers with, for one reply.
const one = (sealed: string, postedBy: string, own = postedBy === ALICE) => ({ replies: [{ sealed, posted_by: postedBy, posted_by_email: null, ...(own ? {} : { authority: { devices: [], runners: [] } }) }] })

/// A sealed-shaped reply that isn't the fixture: 64 bytes of `n`.
const junk = (n: number) => base64Url(new Uint8Array(64).fill(n))

let logged: string[] = []

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM ceremony_replies`),
    env.DB.prepare(`DELETE FROM memberships`),
    env.DB.prepare(`DELETE FROM teams`),
    env.DB.prepare(`DELETE FROM accounts`),
  ])
  vi.stubGlobal('fetch', async (input: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/sso/jwks/')) return new Response(JSON.stringify({ keys: [publicJwk] }))
    return new Response('{}')
  })
  logged = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(a => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
    })
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/// Stops the clock, and says what it stopped at.
function freeze(): number {
  const now = Date.now()
  vi.useFakeTimers({ toFake: ['Date'], now })
  return now
}

describe('the sealed ceremony reply', () => {
  it('goes from the offer’s own account to it, once', async () => {
    expect((await post(ALICE)).status).toBe(200)

    const first = await take(ALICE)
    expect(first.status).toBe(200)
    expect(first.body).toEqual(one(fixture.sealed, ALICE))
    expect(first.headers.get('cache-control')).toBe('no-store')

    // A read deletes it: the second read gets nothing.
    expect((await take(ALICE)).status).toBe(404)
    expect(await stored()).toEqual([])
  })

  it('refuses a reply posted by an unrelated account, and stores nothing', async () => {
    const answer = await post('mallory')
    expect(answer.status).toBe(403)
    expect(await stored()).toEqual([])
  })

  it('takes a reply from a teammate who is an admin or a member, and says who posted it', async () => {
    await team('team_1', [['carol', 'admin'], ['dave', 'member'], [ALICE, 'member']])
    expect((await post('carol')).status).toBe(200)
    expect((await post('dave', { ceremony: CEREMONY, account: ALICE, sealed: junk(1) })).status).toBe(200)
    expect((await take(ALICE)).body).toEqual({
      replies: [
        { sealed: fixture.sealed, posted_by: 'carol', posted_by_email: null, authority: { devices: [], runners: [] } },
        { sealed: junk(1), posted_by: 'dave', posted_by_email: null, authority: { devices: [], runners: [] } },
      ],
    })
  })

  it('names each poster by the email the relay has for them, so the browser can hold a reply to its granted_by (ov-778 R-113)', async () => {
    await team('team_1', [['carol', 'admin'], [ALICE, 'member']])
    await env.DB.prepare(`UPDATE accounts SET email = 'carol@example.com', verified_email = 'carol@example.com' WHERE id = 'carol'`).run()
    // An unverified email on file is not a poster's name (ov-778 F1).
    await env.DB.prepare(`UPDATE accounts SET email = 'alice@example.com', verified_email = NULL WHERE id = ?`).bind(ALICE).run()
    expect((await post('carol')).status).toBe(200)
    expect((await post(ALICE, { ceremony: CEREMONY, account: ALICE, sealed: junk(2) })).status).toBe(200)
    const { replies } = (await take(ALICE)).body as { replies: Record<string, unknown>[] }
    expect(replies).toEqual([
      { sealed: fixture.sealed, posted_by: 'carol', posted_by_email: 'carol@example.com', authority: { devices: [], runners: [] } },
      // No email on file is said as none, never as someone else's.
      { sealed: junk(2), posted_by: ALICE, posted_by_email: null },
    ])
  })

  it('refuses a teammate whose role, or the account’s, is billing', async () => {
    await team('team_1', [['erin', 'billing'], [ALICE, 'member']])
    expect((await post('erin')).status).toBe(403)
    await team('team_2', [['carol', 'admin'], [ALICE, 'billing']])
    expect((await post('carol')).status).toBe(403)
  })

  it('refuses a teammate only through a personal team, or of a team the account isn’t in', async () => {
    // Impossible through the routes, and refused anyway.
    await team('personal_1', [['carol', 'admin'], [ALICE, 'member']], 'carol')
    expect((await post('carol')).status).toBe(403)
    await team('team_2', [['carol', 'admin'], ['someone_else', 'member']])
    expect((await post('carol')).status).toBe(403)
  })

  it('lets only the offer’s account read it, and another’s read takes nothing', async () => {
    await post(ALICE)
    expect((await take('mallory')).status).toBe(404)
    // The poster too, when the poster is a teammate.
    await team('team_1', [['carol', 'admin'], [ALICE, 'member']])
    expect((await take('carol')).status).toBe(404)
    expect((await take(ALICE)).status).toBe(200)
  })

  it('doesn’t let one account’s post under a ceremony block another’s', async () => {
    // Mallory saw Alice's offer and posts junk under its ceremony, for herself.
    expect((await post('mallory', { ceremony: CEREMONY, account: 'mallory', sealed: junk(9) })).status).toBe(200)
    expect((await post(ALICE)).status).toBe(200)
    expect((await take(ALICE)).body).toEqual(one(fixture.sealed, ALICE))
    expect((await take('mallory')).body).toEqual(one(junk(9), 'mallory', true))
  })

  it('doesn’t let a teammate’s junk post block the account’s own', async () => {
    await team('team_1', [['carol', 'admin'], [ALICE, 'member']])
    expect((await post('carol', { ceremony: CEREMONY, account: ALICE, sealed: junk(9) })).status).toBe(200)
    expect((await post(ALICE)).status).toBe(200)
    const replies = (await take(ALICE)).body.replies
    expect(replies).toContainEqual({ sealed: fixture.sealed, posted_by: ALICE, posted_by_email: null })
    expect(replies).toHaveLength(2)
  })

  it('always lets the account’s own reply in: teammates hold three slots, and the owner the fourth', async () => {
    // Four teammates post first. Nothing is displaced: the fourth is refused,
    // because three slots are theirs and the fourth is kept for the owner.
    const mates = ['m1', 'm2', 'm3', 'm4', 'm5']
    await team('team_1', [...mates.map(m => [m, 'member'] as [string, 'member']), [ALICE, 'member']])
    for (const [i, mate] of mates.slice(0, 4).entries()) {
      const answer = await post(mate, { ceremony: CEREMONY, account: ALICE, sealed: junk(i + 1) })
      expect(answer.status, mate).toBe(i < 3 ? 200 : 409)
      if (i >= 3) expect(answer.body).toEqual({ error: 'slots_full' })
    }
    expect((await post(ALICE)).status).toBe(200)
    // And a fifth teammate, after the owner, is still refused.
    expect((await post('m5', { ceremony: CEREMONY, account: ALICE, sealed: junk(5) })).status).toBe(409)

    const replies = (await take(ALICE)).body.replies
    expect(replies).toHaveLength(4)
    expect(replies).toContainEqual({ sealed: fixture.sealed, posted_by: ALICE, posted_by_email: null })
    expect(replies.map((r: { posted_by: string }) => r.posted_by).sort()).toEqual([ALICE, 'm1', 'm2', 'm3'])
  })

  it('holds at most four replies for one ceremony and account', async () => {
    expect(REPLIES_MAX).toBe(4)
    const mates = ['m1', 'm2', 'm3', 'm4']
    await team('team_1', [...mates.map(m => [m, 'member'] as [string, 'member']), [ALICE, 'member']])
    expect((await post(ALICE)).status).toBe(200)
    for (const [i, mate] of mates.entries()) {
      const answer = await post(mate, { ceremony: CEREMONY, account: ALICE, sealed: junk(i + 1) })
      expect(answer.status, mate).toBe(i < 3 ? 200 : 409)
      if (i >= 3) expect(answer.body).toEqual({ error: 'slots_full' })
    }
    expect((await take(ALICE)).body.replies).toHaveLength(4)
  })

  it('is gone 120 s after it was posted', async () => {
    const start = freeze()
    await post(ALICE)
    vi.setSystemTime(start + REPLY_TTL_MS + 1)
    expect((await take(ALICE)).status).toBe(404)
  })

  it('is still there just inside the window', async () => {
    const start = freeze()
    await post(ALICE)
    vi.setSystemTime(start + REPLY_TTL_MS)
    expect((await take(ALICE)).status).toBe(200)
  })

  it('refuses a body over 4 KB, and takes one at exactly 4 KB', async () => {
    expect(REPLY_MAX).toBe(12288)
    const body = JSON.stringify({ ceremony: CEREMONY, account: ALICE, sealed: fixture.sealed })
    const atLimit = body + ' '.repeat(REPLY_MAX - body.length)
    expect((await post(ALICE, atLimit + ' ')).status).toBe(413)
    expect(await stored()).toEqual([])
    expect((await post(ALICE, atLimit)).status).toBe(200)
  })

  it('keeps a poster’s first reply to a ceremony and refuses its second', async () => {
    expect((await post(ALICE)).status).toBe(200)
    expect(await post(ALICE, { ceremony: CEREMONY, account: ALICE, sealed: junk(7) })).toMatchObject({ status: 409, body: { error: 'already_posted' } })
    expect((await take(ALICE)).body).toEqual(one(fixture.sealed, ALICE))
  })

  it('classifies a refused retry before a browser consumes the stored reply', async () => {
    expect((await post(ALICE)).status).toBe(200)
    const real = env.DB
    const wrapped = new WeakMap<object, D1PreparedStatement>()
    let consumed = false
    const consume = async () => {
      const rows = await real.prepare(`DELETE FROM ceremony_replies WHERE ceremony = ? AND account_id = ? RETURNING sealed`)
        .bind(CEREMONY, ALICE).all()
      consumed = rows.results.length === 1
    }
    const db = new Proxy(real, {
      get(target, prop) {
        if (prop === 'prepare') return (sql: string) => {
          const statement = target.prepare(sql)
          if (!sql.includes('INSERT INTO ceremony_replies')) return statement
          const wrap = (s: D1PreparedStatement): D1PreparedStatement => {
            const proxy = new Proxy(s, { get(inner, key) {
              if (key === 'bind') return (...args: unknown[]) => wrap(inner.bind(...args))
              if (key === 'run') return async () => { const result = await inner.run(); await consume(); return result }
              return Reflect.get(inner, key, inner)
            } })
            wrapped.set(proxy, s)
            return proxy
          }
          return wrap(statement)
        }
        if (prop === 'batch') return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements.map(s => wrapped.get(s) ?? s))
          await consume()
          return results
        }
        return Reflect.get(target, prop, target)
      },
    })
    const response = await worker.fetch(new Request('https://relay.test/v1/ceremony/reply', {
      method: 'POST', headers: { authorization: `Bearer ${await sessionFor(ALICE)}` },
      body: JSON.stringify({ ceremony: CEREMONY, account: ALICE, sealed: junk(7) }),
    }), { ...(env as any), DB: db } as never, ctx)
    expect(consumed).toBe(true)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'already_posted' })
  })

  it('takes a poster’s new reply once its old one outlived its window', async () => {
    const start = freeze()
    await post(ALICE)
    vi.setSystemTime(start + REPLY_TTL_MS + 1)
    expect((await post(ALICE, { ceremony: CEREMONY, account: ALICE, sealed: junk(7) })).status).toBe(200)
    expect((await take(ALICE)).body).toEqual(one(junk(7), ALICE))
  })

  it('needs a session on both routes', async () => {
    expect((await post(null)).status).toBe(401)
    expect((await take(null)).status).toBe(401)
  })

  it('spends the per-account limit on both routes, before any D1 read', async () => {
    const keys: string[] = []
    const limit = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: keys.length <= 2 }) }
    const limited = { ...(env as any), CEREMONY_REPLY_LIMIT: limit }
    const ask = async (method: string, path: string, body?: string) =>
      (await worker.fetch(new Request(`https://relay.test${path}`, { method, headers: { authorization: `Bearer ${await sessionFor(ALICE)}` }, body }), limited as never, ctx)).status
    const body = JSON.stringify({ ceremony: CEREMONY, account: ALICE, sealed: fixture.sealed })
    expect(await ask('POST', '/v1/ceremony/reply', body)).toBe(200)
    expect(await ask('GET', `/v1/ceremony/reply/${CEREMONY}`)).toBe(200)
    expect(await ask('POST', '/v1/ceremony/reply', body)).toBe(429)
    expect(await ask('GET', `/v1/ceremony/reply/${CEREMONY}`)).toBe(429)
    expect(keys).toEqual([ALICE, ALICE, ALICE, ALICE])
  })

  it('takes each route by one method only', async () => {
    expect((await call('GET', '/v1/ceremony/reply', ALICE)).status).toBe(405)
    expect((await call('POST', `/v1/ceremony/reply/${CEREMONY}`, ALICE, '{}')).status).toBe(405)
    // And everything else is still POST only.
    expect((await call('GET', '/v1/account', ALICE)).status).toBe(405)
  })

  it('refuses a malformed ceremony, account or sealed reply', async () => {
    const good = { ceremony: CEREMONY, account: ALICE, sealed: fixture.sealed }
    for (const bad of [
      { ...good, ceremony: 'XYZ' },
      { ...good, ceremony: CEREMONY.toUpperCase() },
      { ...good, account: '' },
      { ...good, sealed: '' },
      { ...good, sealed: 'not base64url!' },
      { ...good, sealed: base64Url(new Uint8Array(48)) },
    ]) {
      expect((await post(ALICE, bad)).status, JSON.stringify(bad)).toBe(400)
    }
    expect((await post(ALICE, 'not json')).status).toBe(400)
    expect((await take(ALICE, 'not-a-ceremony')).status).toBe(404)
    expect(await stored()).toEqual([])
  })

  it('is swept by the five-minute cron once its window is over', async () => {
    const start = freeze()
    await post(ALICE)
    await env.DB.prepare(`INSERT INTO ceremony_replies (ceremony, account_id, posted_by, sealed, created_at) VALUES (?, ?, ?, 'x', ?)`)
      .bind('f'.repeat(32), ALICE, ALICE, start + 60_000)
      .run()
    vi.setSystemTime(start + REPLY_TTL_MS + 1)
    await worker.scheduled({} as ScheduledController, env as never)
    expect((await stored()).map(row => row.ceremony)).toEqual(['f'.repeat(32)])
  })
})

describe('what the relay holds of a reply', () => {
  const HOST_KEY = fixture.host_key

  /// Every place a reply could have landed in the clear: each column of each
  /// row, the sealed column decoded, and every line logged.
  async function everywhere(): Promise<string> {
    const rows = await stored()
    const decoded = rows.map(row => (typeof row.sealed === 'string' ? fromBase64Url(row.sealed) : ''))
    return [JSON.stringify(rows), ...decoded, ...logged].join('\n')
  }

  it('is ciphertext: the row and the logs never hold the reply’s host key', async () => {
    // Inside the ciphertext, as the Rust test proves, and nowhere in the clear.
    expect(fixture.manifest).toContain(HOST_KEY)
    expect(fixture.sealed).not.toContain(HOST_KEY)

    expect((await post(ALICE)).status).toBe(200)
    expect(await stored()).toHaveLength(1)
    const held = await everywhere()
    expect(held).toContain(fixture.sealed)
    expect(held).not.toContain(HOST_KEY)
    expect(held).not.toContain('box.tail-1234')
    // And the logs hold nothing of a reply at all, not even its ciphertext.
    expect(logged.join('\n')).not.toContain(fixture.sealed.slice(0, 40))
  })

  it('refuses a reply posted in the clear, and keeps none of it', async () => {
    for (const sealed of [base64Url(fixture.manifest), base64Url(`{"runners":[]}${'x'.repeat(64)}`)]) {
      expect((await post(ALICE, { ceremony: CEREMONY, account: ALICE, sealed })).status).toBe(400)
      // Base64 hides the host key from a plain search, so look for the body itself.
      expect(logged.join('\n')).not.toContain(sealed.slice(0, 40))
    }
    expect(await stored()).toEqual([])
    expect(await everywhere()).not.toContain(HOST_KEY)
  })
})


describe('device-signed teammate reply authority (ov-1020)', () => {
  it('pins only current admin runners and devices still on the account, independently of the poster’s ciphertext', async () => {
    await team('signing-team', [['carol', 'admin'], [ALICE, 'member']])
    const now = Date.now()
    for (const [id, state, reset, parent] of [
      ['trusted', 'trusted', 0, null], ['certified', 'certified', 0, 'trusted'],
      ['pending', 'pending', 0, null], ['revoked', 'revoked', 0, null],
      ['held', 'trusted', 1, null], ['held-child', 'certified', 0, 'held'],
      ['unrooted', 'certified', 0, 'revoked'],
    ] as const) {
      await env.DB.prepare(`INSERT INTO device_keys (id, account_id, label, key_a, key_a_fingerprint, state,
        trust_reset, trusted_at, certified_by, created_at) VALUES (?, 'carol', ?, 'public', ?, ?, ?, ?, ?, ?)`)
        .bind(id, id, `SHA256:${id}`, state, reset, now, parent, now).run()
    }
    await env.DB.prepare(`INSERT INTO runners (id, team_id, runner_key, runner_key_fingerprint, install_key, name, created_at)
      VALUES ('runner', 'signing-team', 'public', 'SHA256:runner', 'install', 'Runner', ?)` ).bind(now).run()
    await env.DB.prepare(`INSERT INTO runner_roles (runner_id, account_id, role, signature, granted_at)
      VALUES ('runner', 'carol', 'admin', 'signed', ?)` ).bind(now).run()
    await post('carol')
    let answer = (await take(ALICE)).body.replies[0]
    // Every device not revoked, whatever an old row says (ov-1601).
    expect(answer.authority.devices.sort()).toEqual(
      ['SHA256:certified', 'SHA256:held', 'SHA256:held-child', 'SHA256:pending', 'SHA256:trusted', 'SHA256:unrooted'],
    )
    expect(answer.authority.runners).toEqual(['SHA256:runner'])
    // Revocation and role loss are read now, even when the ciphertext was
    // posted before them. No enrollment feature flag can turn this off.
    await post('carol')
    await env.DB.prepare(`UPDATE device_keys SET state = 'revoked' WHERE account_id = 'carol'`).run()
    await env.DB.prepare(`DELETE FROM runner_roles WHERE runner_id = 'runner'`).run()
    answer = (await take(ALICE)).body.replies[0]
    expect(answer.authority).toEqual({ devices: [], runners: [] })
  })
})
