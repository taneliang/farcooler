// `farcooler runner connect` in the web app (ov-1612): /connect is its own
// page, served as the shell is, and the page's look and confirm reach the
// relay through /api/relay with only the code in them. The look's answer
// gains the browser's own country, so the page can warn when the runner asked
// from somewhere else.

import { afterEach, describe, expect, it, vi } from 'vitest'

import { ROUTES } from '../src/api'
import { ACCESS, envWith, get, ORIGIN, OWNER, relay, SESSION } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const good = { 'x-fc': '1', origin: ORIGIN, cookie: SESSION, 'content-type': 'application/json' }
const send = (route: string, body: unknown, cf?: Record<string, string>) =>
  get(`/api/relay/${route}`, envWith(), { method: 'POST', headers: good, body: JSON.stringify(body), ...(cf ? { cf } : {}) } as RequestInit)

describe('/connect', () => {
  it('is the shell for a signed-in browser, and sign-in for one signed out', async () => {
    relay()
    const home = await get('/', envWith(), { headers: { cookie: SESSION } })
    const page = await get('/connect', envWith(), { headers: { cookie: SESSION } })
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toBe(home.headers.get('content-security-policy'))
    expect(await page.text()).toBe(await home.text())
    const out = await get('/connect', envWith())
    expect(out.status).toBe(200)
    expect(await out.text()).toContain('/sign-in')
  })
})

describe('connect/look and connect/confirm', () => {
  it('are on the allowlist', () => {
    expect(ROUTES.has('connect/look')).toBe(true)
    expect(ROUTES.has('connect/confirm')).toBe(true)
    expect(ROUTES.has('connect/start')).toBe(false)
    expect(ROUTES.has('connect/finish')).toBe(false)
  })

  it('forward only the code, with the session’s bearer', async () => {
    const calls = relay(OWNER, {
      '/v1/connect/look': () => Response.json({ name: 'studio', place: 'Berlin, DE', country: 'DE', createdAt: 1, expiresAt: 2 }),
      '/v1/connect/confirm': () => Response.json({ ok: true, name: 'studio' }),
    })
    expect((await send('connect/look', { code: 'WDJB-MJHT', account: 'someone-else', secret: 'x' })).status).toBe(200)
    expect((await send('connect/confirm', { code: 'WDJB-MJHT', team: 'theirs' })).status).toBe(200)
    const asked = calls.filter(c => c.path.startsWith('/v1/connect/'))
    expect(asked.map(c => [c.path, c.body])).toEqual([
      ['/v1/connect/look', { code: 'WDJB-MJHT' }],
      ['/v1/connect/confirm', { code: 'WDJB-MJHT' }],
    ])
    expect(asked[0].authorization).toBe(`Bearer ${ACCESS}`)
  })

  it('refuses a code that is not a short string, before the relay hears of it', async () => {
    const calls = relay()
    for (const code of [undefined, 3, 'W'.repeat(65), { code: 'x' }]) {
      expect((await send('connect/look', { code })).status, String(code)).toBe(400)
    }
    expect(calls.some(c => c.path.startsWith('/v1/connect/'))).toBe(false)
  })

  it('adds the browser’s own country to the look, from Cloudflare, never from the page', async () => {
    relay(OWNER, { '/v1/connect/look': () => Response.json({ name: 'studio', place: 'Berlin, DE', country: 'DE', createdAt: 1, expiresAt: 2 }) })
    const looked = await send('connect/look', { code: 'WDJB-MJHT', here: 'DE' }, { country: 'SG' })
    expect(await looked.json()).toMatchObject({ name: 'studio', country: 'DE', here: 'SG' })
    const unknown = await send('connect/look', { code: 'WDJB-MJHT' })
    expect((await unknown.json<any>()).here).toBeNull()
  })

  it('passes the relay’s refusals through: a wrong code, and too many', async () => {
    relay(OWNER, {
      '/v1/connect/look': () => Response.json({ error: 'not found' }, { status: 404 }),
      '/v1/connect/confirm': () => Response.json({ error: 'too_many' }, { status: 429 }),
    })
    const wrong = await send('connect/look', { code: 'BBBB-BBBB' })
    expect([wrong.status, (await wrong.json<any>()).error]).toEqual([404, 'not found'])
    const many = await send('connect/confirm', { code: 'BBBB-BBBB' })
    // Any 429 is the Worker's `limited`: the page says to wait either way.
    expect([many.status, (await many.json<any>()).error]).toEqual([429, 'limited'])
  })
})
