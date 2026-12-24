import { afterEach, describe, expect, it, vi } from 'vitest'

import { ROUTES } from '../src/api'
import { oldPairedRunners } from '../src/client/old-paired'
import { ACCESS, envWith, get, ORIGIN, OWNER, relay, SESSION } from './helpers'

// /api/relay: the page's only way to the relay (src/api.ts). Each of its
// three checks has a case here that goes red without it.

afterEach(() => vi.unstubAllGlobals())

const good = { 'x-fc': '1', origin: ORIGIN, cookie: SESSION }
const post = (path: string, headers: Record<string, string>, body?: string) => get(path, envWith(), { method: 'POST', headers, body })

describe('/api/relay', () => {
  it("forwards an allowed route with the session's bearer, and answers the relay's body", async () => {
    const calls = relay()
    const res = await post('/api/relay/directory/me', good)
    expect(res.status).toBe(200)
    expect((await res.json<any>()).user.id).toBe('user_OWNER')
    expect(calls.map(c => c.path)).toEqual(['/v1/directory/me'])
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('refuses a request without x-fc: 1, before asking the relay anything', async () => {
    for (const value of [undefined, '0', 'true']) {
      const calls = relay()
      const headers: Record<string, string> = { origin: ORIGIN, cookie: SESSION }
      if (value) headers['x-fc'] = value
      expect((await post('/api/relay/directory/me', headers)).status, String(value)).toBe(403)
      expect(calls).toEqual([])
    }
  })

  it("refuses an Origin that isn't exactly this host, or none", async () => {
    for (const origin of [undefined, 'null', 'https://www.farcooler.com', 'https://app.farcooler.com', `${ORIGIN}.evil.com`, 'http://app.canary.farcooler.com']) {
      const calls = relay()
      const headers: Record<string, string> = { 'x-fc': '1', cookie: SESSION }
      if (origin) headers.origin = origin
      expect((await post('/api/relay/directory/me', headers)).status, String(origin)).toBe(403)
      expect(calls).toEqual([])
    }
  })

  it('forwards nothing off the allowlist, however the path is spelled', async () => {
    expect([...ROUTES]).toEqual(['directory/me', 'directory/devices/challenge', 'directory/devices/register', 'directory/teams/runners', 'directory/runners/old-paired', 'ceremony/reply', 'ceremony/reply/post', 'join/ticket', 'join/approve', 'join/state', 'web/vault', 'web/vault/save', 'web/vault/delete', 'web/pins', 'web/pins/save', 'account/web-push/key', 'account/web-push/add', 'account/web-push/remove', 'rtc/open', 'rtc/send', 'rtc/poll', 'account/web/overview', 'account/web/devices/remove', 'account/web/installs/remove', 'account/web/runners/remove', 'account/web/runners/rename', 'account/web/signout-all', 'directory/runners/invitations/mine', 'directory/runners/invitations/list', 'directory/runners/invitations/create', 'directory/runners/invitations/remove', 'connect/look', 'connect/confirm', 'account/notices'])
    // The phone apps' session-only routes for the account page's changes
    // (ov-1549) are never forwarded, so a session cookie alone removes nothing.
    for (const path of ['account', 'daemons/revoke', 'devices/revoke', 'account/web', 'account/web/', 'account/web/signout', 'web/vault/', 'web/vault/../me', 'web', 'web/vault/remove', 'directory/teams/members', 'join', 'join/register', 'join/reply', 'directory/teams/audit', 'ceremony/reply/0123456789abcdef0123456789abcdef', 'ceremony', 'directory/devices/revoke', 'directory/devices/certify', 'account/signout-all', 'auth/token', 'rtc/runner', 'rtc/open/', 'rtc', 'directory/me/', 'directory/me/../teams', 'directory//me', '../v1/directory/me']) {
      const calls = relay()
      const res = await post(`/api/relay/${path}`, good)
      // 404, or 405 for a path that normalized out of /api/relay/.
      expect([404, 405], path).toContain(res.status)
      expect(calls, path).toEqual([])
    }
  })

  // ov-1594: the page's own call, through the Worker. Off ROUTES it got a 404,
  // which the page shows as no older pairings at all.
  it("carries the page's call for its older pairings to the relay", async () => {
    const mac = { name: 'This Mac', lastSeenAt: 5 }
    const calls = relay(OWNER, { '/v1/directory/runners/old-paired': () => Response.json({ runners: [mac] }) })
    const listed = await oldPairedRunners(async (route, body) => {
      const res = await post(`/api/relay/${route}`, { ...good, 'content-type': 'application/json' }, JSON.stringify(body))
      return { status: res.status, body: await res.json() }
    })
    expect(listed).toEqual([mac])
    expect(calls.at(-1)).toEqual({ path: '/v1/directory/runners/old-paired', method: 'POST', authorization: `Bearer ${ACCESS}`, body: {} })
  })

  it('takes POST only', async () => {
    relay()
    expect((await get('/api/relay/directory/me', envWith(), { headers: good })).status).toBe(405)
  })

  it('answers 401 signed out, and 404 to an account the flag does not admit', async () => {
    relay()
    expect((await post('/api/relay/directory/me', { 'x-fc': '1', origin: ORIGIN })).status).toBe(401)
    relay('user_SOMEONE_ELSE')
    expect((await post('/api/relay/directory/me', good)).status).toBe(404)
  })

  // ov-1549: the account page. The relay checks each change's passkey; the
  // Worker forwards the body as it is, and signing out everywhere ends this
  // browser's session too.
  describe('the account page', () => {
    const send = (route: string, body: unknown) => post(`/api/relay/${route}`, { ...good, 'content-type': 'application/json' }, JSON.stringify(body))

    it("forwards a change's body to the relay's account route", async () => {
      const calls = relay(OWNER, { '/v1/account/web/devices/remove': () => Response.json({ ok: true }) })
      const body = { device: 'd-1', challenge: 'c'.repeat(64), keyA: 'sk-ecdsa key', proof: 'proof' }
      const res = await send('account/web/devices/remove', body)
      expect(res.status).toBe(200)
      expect(calls.find(c => c.path === '/v1/account/web/devices/remove')).toMatchObject({ authorization: `Bearer ${ACCESS}`, body })
    })

    it("passes the relay's refusal on with its word", async () => {
      relay(OWNER, { '/v1/account/web/runners/remove': () => Response.json({ error: 'not_admin' }, { status: 403 }) })
      const res = await send('account/web/runners/remove', { runner: 'r-1' })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'not_admin' })
    })

    it('clears the session cookie once signing out everywhere succeeds, and only then', async () => {
      relay(OWNER, { '/v1/account/web/signout-all': () => Response.json({ error: 'proof' }, { status: 403 }) })
      const refused = await send('account/web/signout-all', {})
      expect(refused.status).toBe(403)
      expect(refused.headers.getSetCookie().join()).not.toContain('Max-Age=0')

      relay(OWNER, { '/v1/account/web/signout-all': () => Response.json({ ok: true, complete: true }) })
      const done = await send('account/web/signout-all', {})
      expect(done.status).toBe(200)
      expect(done.headers.getSetCookie().join()).toContain('Max-Age=0')
    })
  })

  // ov-1490: an approval is posted as the session's account, whatever the page says.
  describe('approving another browser (ceremony/reply/post) and join', () => {
    const ceremony = '0123456789abcdef0123456789abcdef'
    const send = (route: string, body: unknown) => post(`/api/relay/${route}`, { ...good, 'content-type': 'application/json' }, JSON.stringify(body))

    it("posts the sealed reply for the session's own account, never one the page names", async () => {
      const calls = relay(OWNER, { '/v1/ceremony/reply': () => Response.json({ ok: true }) })
      expect((await send('ceremony/reply/post', { ceremony, sealed: 'AAAA', account: 'user_SOMEONE_ELSE' })).status).toBe(200)
      const asked = calls.find(c => c.path === '/v1/ceremony/reply')
      expect(asked).toMatchObject({ method: 'POST', authorization: `Bearer ${ACCESS}` })
      expect(asked!.body).toEqual({ ceremony, sealed: 'AAAA', account: OWNER })
    })

    it('forwards only a ceremony id to the join routes, and refuses a bad one', async () => {
      const calls = relay(OWNER, { '/v1/join/ticket': () => Response.json({ ticket: 't', team: 'x' }) })
      expect((await send('join/ticket', { ceremony, team: 'theirs' })).status).toBe(200)
      expect(calls.find(c => c.path === '/v1/join/ticket')!.body).toEqual({ ceremony })
      for (const bad of ['../me', 'A'.repeat(32), undefined]) {
        expect((await send('join/approve', { ceremony: bad })).status, String(bad)).toBe(400)
        expect((await send('ceremony/reply/post', { ceremony: bad, sealed: 'AAAA' })).status, String(bad)).toBe(400)
      }
      expect(calls.some(c => c.path === '/v1/join/approve')).toBe(false)
      // An approval also carries what its touch signed (ov-2036), and only an approval does.
      const session = { request: 'r', statement: 's' }
      for (const route of ['join/approve', 'join/state', 'join/ticket']) await send(route, { ceremony, session, team: 'theirs' })
      const sent = (path: string) => calls.filter(c => c.path === path).at(-1)!.body
      expect(sent('/v1/join/approve')).toEqual({ ceremony, session })
      expect(sent('/v1/join/state')).toEqual({ ceremony })
      expect(sent('/v1/join/ticket')).toEqual({ ceremony })
    })
  })

  // ov-771: the sealed reply is read through the Worker, as a GET at the relay.
  describe('the sealed reply (ceremony/reply)', () => {
    const ceremony = '0123456789abcdef0123456789abcdef'
    const read = (body: unknown) => post('/api/relay/ceremony/reply', { ...good, 'content-type': 'application/json' }, JSON.stringify(body))

    it("reads the relay's reply for that ceremony as a GET with the session's bearer", async () => {
      const calls = relay(OWNER, { [`/v1/ceremony/reply/${ceremony}`]: () => Response.json({ replies: [{ sealed: 'AAAA', posted_by: OWNER }] }) })
      const res = await read({ ceremony })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ replies: [{ sealed: 'AAAA', posted_by: OWNER }] })
      const asked = calls.find(c => c.path.startsWith('/v1/ceremony/'))
      expect(asked).toMatchObject({ path: `/v1/ceremony/reply/${ceremony}`, method: 'GET', authorization: `Bearer ${ACCESS}` })
      expect(asked?.body).toBeNull()
    })

    it('answers 404 while there is no reply, as the relay does', async () => {
      relay()
      expect((await read({ ceremony })).status).toBe(404)
    })

    it('never puts anything but a ceremony id in the relay path', async () => {
      for (const bad of ['../directory/me', `${ceremony}/../../me`, `${ceremony}?x=1`, ceremony.toUpperCase(), '', 7, null]) {
        const calls = relay()
        expect((await read({ ceremony: bad })).status, String(bad)).toBe(400)
        expect(calls.filter(c => c.path.startsWith('/v1/ceremony/')), String(bad)).toEqual([])
      }
    })
  })

  // ov-779: a browser's sealed copy, read as a GET and saved as a POST at the relay.
  describe('the sealed copy (web/vault)', () => {
    const send = (route: string, body: unknown) => post(`/api/relay/${route}`, { ...good, 'content-type': 'application/json' }, JSON.stringify(body))

    it("reads the account's copies as a GET with the session's bearer", async () => {
      const vaults = { vaults: [{ credential: 'Y3JlZA', uv: false, sealed: 'AAAA' }] }
      const calls = relay(OWNER, { '/v1/web/vault': () => Response.json(vaults) })
      const res = await send('web/vault', {})
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual(vaults)
      const asked = calls.filter(c => c.path === '/v1/web/vault')
      expect(asked).toEqual([{ path: '/v1/web/vault', method: 'GET', authorization: `Bearer ${ACCESS}`, body: null }])
    })

    it('saves a copy as a POST, body and all', async () => {
      const calls = relay(OWNER, { '/v1/web/vault': () => Response.json({ ok: true }) })
      const copy = { credential: 'Y3JlZA', uv: true, sealed: 'AAAA' }
      expect((await send('web/vault/save', copy)).status).toBe(200)
      expect(calls.filter(c => c.path === '/v1/web/vault')).toEqual([{ path: '/v1/web/vault', method: 'POST', authorization: `Bearer ${ACCESS}`, body: copy }])
    })

    it('forwards a full-sized conditional save, while keeping the body bounded', async () => {
      const calls = relay(OWNER, { '/v1/web/vault': () => Response.json({ ok: true }) })
      const copy = { credential: 'Y3JlZA', uv: true, sealed: 'A'.repeat(12_288), expected: 'B'.repeat(12_288) }
      expect((await send('web/vault/save', copy)).status).toBe(200)
      expect(calls.find(c => c.path === '/v1/web/vault')?.body).toEqual(copy)
      expect((await send('web/vault/save', { ...copy, expected: 'B'.repeat(32 * 1024) })).status).toBe(413)
    })

    it('deletes a copy as a POST to the relay’s delete route, body and all', async () => {
      const calls = relay(OWNER, { '/v1/web/vault/delete': () => Response.json({ ok: true }) })
      expect((await send('web/vault/delete', { credential: 'Y3JlZA' })).status).toBe(200)
      expect(calls.filter(c => c.path.startsWith('/v1/web/vault'))).toEqual([{ path: '/v1/web/vault/delete', method: 'POST', authorization: `Bearer ${ACCESS}`, body: { credential: 'Y3JlZA' } }])
    })

    it('reads pin statements as a GET and saves one as a POST, body and all (ov-1597)', async () => {
      const calls = relay(OWNER, { '/v1/web/pins': () => Response.json({ pins: [] }), '/v1/web/pins/save': () => Response.json({ ok: true }) })
      expect((await send('web/pins', {})).status).toBe(200)
      const pin = { credential: 'Y3JlZA', statement: '{"v":"farcooler-pin-v1"}', authenticatorData: 'AA', clientDataJSON: 'AA', signature: 'AA', replaces: [] }
      expect((await send('web/pins/save', pin)).status).toBe(200)
      expect(calls.filter(c => c.path.startsWith('/v1/web/pins'))).toEqual([
        { path: '/v1/web/pins', method: 'GET', authorization: `Bearer ${ACCESS}`, body: null },
        { path: '/v1/web/pins/save', method: 'POST', authorization: `Bearer ${ACCESS}`, body: pin },
      ])
    })

    it("passes the relay's refusal through", async () => {
      relay(OWNER, { '/v1/web/vault': () => Response.json({ error: 'full' }, { status: 409 }) })
      const res = await send('web/vault/save', { credential: 'Y3JlZA', uv: true, sealed: 'AAAA' })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: 'full' })
    })
  })

  it('forwards the device challenge and registration to the directory, body and all', async () => {
    const calls = relay(OWNER, {
      '/v1/directory/devices/challenge': () => Response.json({ challenge: 'ab'.repeat(32), expiresAt: 1 }),
      '/v1/directory/devices/register': () => Response.json({ device: { id: 'd1' } }),
    })
    expect((await post('/api/relay/directory/devices/challenge', { ...good, 'content-type': 'application/json' }, '{}')).status).toBe(200)
    const registration = { label: 'Chrome on Mac', challenge: 'ab'.repeat(32), keyA: 'sk-ecdsa x', proofA: 'p' }
    expect((await post('/api/relay/directory/devices/register', { ...good, 'content-type': 'application/json' }, JSON.stringify(registration))).status).toBe(200)
    const sent = calls.filter(c => c.path.startsWith('/v1/directory/devices/'))
    expect(sent.map(c => [c.path, c.method])).toEqual([
      ['/v1/directory/devices/challenge', 'POST'],
      ['/v1/directory/devices/register', 'POST'],
    ])
    expect(sent[1].body).toEqual(registration)
  })
})

// WebRTC signaling (ov-1536). The relay says who may signal which runner
// (services/relay/src/signal.ts); this Worker carries the calls.
describe('/api/relay/rtc', () => {
  const everyone = envWith({ WEB_CLIENT: 'everyone', WEB_ACCOUNTS: '' })
  const send = (path: string, env = everyone, body: unknown = { runner: 'r', device: 'd' }) =>
    get(`/api/relay/${path}`, env, { method: 'POST', headers: good, body: JSON.stringify(body) })

  it('forwards each call to the relay with the session’s bearer and the body as sent', async () => {
    for (const route of ['open', 'send', 'poll']) {
      const calls = relay(undefined, { [`/v1/rtc/${route}`]: () => Response.json({ session: 's' }) })
      const res = await send(`rtc/${route}`, everyone, { runner: 'r', session: 's', after: 3, wait: 20 })
      expect(res.status, route).toBe(200)
      expect(await res.json()).toEqual({ session: 's' })
      expect(calls.at(-1)).toMatchObject({ path: `/v1/rtc/${route}`, method: 'POST', authorization: `Bearer ${ACCESS}`, body: { runner: 'r', session: 's', after: 3, wait: 20 } })
    }
  })

  // One dial is about a dozen calls, and the relay limits directory/me per
  // account (ov-815). The relay checks the session on every rtc route itself.
  it('asks the relay once per call when every account is admitted', async () => {
    const calls = relay(undefined, { '/v1/rtc/poll': () => Response.json({ messages: [] }) })
    await send('rtc/poll')
    expect(calls.map(c => c.path)).toEqual(['/v1/rtc/poll'])
  })

  it('still refuses an account the flag doesn’t admit, before the relay hears of it', async () => {
    for (const route of ['rtc/open', 'rtc/send', 'rtc/poll']) {
      const calls = relay('user_SOMEONE', { '/v1/rtc/open': () => Response.json({}) })
      expect((await send(route, envWith())).status, route).toBe(404)
      expect(calls.map(c => c.path)).toEqual(['/v1/directory/me'])
    }
  })

  it.each([
    [503, 'runner_offline', 503],
    [404, 'not found', 404],
    [410, 'ended', 410],
  ])('passes on the relay’s %i %s, which the page has words for', async (status, error, want) => {
    relay(undefined, { '/v1/rtc/open': () => Response.json({ error }, { status }) })
    const res = await send('rtc/open')
    expect(res.status).toBe(want)
    expect(await res.json()).toEqual({ error })
  })

  it('calls any other server failure unreachable', async () => {
    relay(undefined, { '/v1/rtc/open': () => Response.json({ error: 'boom' }, { status: 503 }) })
    expect((await send('rtc/open')).status).toBe(502)
  })

  it('ends the session cookie when the relay no longer takes it', async () => {
    relay(undefined, { '/v1/rtc/poll': () => Response.json({ error: 'unauthorized' }, { status: 401 }) })
    const res = await send('rtc/poll')
    expect(res.status).toBe(401)
    expect(res.headers.get('set-cookie')).toContain('__Host-fc_session=;')
  })

  it('takes an offer as long as the relay does, and no longer', async () => {
    relay(undefined, { '/v1/rtc/send': () => Response.json({ ok: true }) })
    const offer = (n: number) => ({ runner: 'r', device: 'd', message: { sdp: 'x'.repeat(n) } })
    expect((await send('rtc/send', everyone, offer(32 * 1024))).status).toBe(200)
    expect((await send('rtc/send', everyone, offer(40 * 1024))).status).toBe(413)
  })
})
