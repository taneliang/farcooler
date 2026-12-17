import { afterEach, describe, expect, it, vi } from 'vitest'

import { shellCsp, shellFiles } from '../src/headers'
import { envWith, FILES as FILES_IN_DIST, get, ORIGIN, relay, SESSION } from './helpers'

// The shell's content security policy and the headers on every response
// (plan-763 §1). Each directive is asserted, so loosening any one goes red.

afterEach(() => vi.unstubAllGlobals())

function directives(csp: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (csp ?? '').split(';')) {
    const [name, ...rest] = part.trim().split(/\s+/)
    // A browser keeps the first of two, so the second would hide here what it runs under.
    if (name && name in out) throw new Error(`${name} is given twice`)
    if (name) out[name] = rest.join(' ')
  }
  return out
}

describe("the shell's CSP", () => {
  const FILES = { script: '/a/app.0123456789abcdef.js', worker: '/a/shared-worker.0123456789abcdef.js', style: '/a/app.0123456789abcdef.css', manifest: '/a/app.0123456789abcdef.webmanifest' }

  it('is exactly the narrowest policy the app runs under (ov-1590)', async () => {
    relay()
    const res = await get('/', envWith(), { headers: { cookie: SESSION } })
    expect(directives(res.headers.get('content-security-policy'))).toEqual({
      'default-src': "'none'",
      'script-src': `${ORIGIN}/a/app.0123456789abcdef.js 'wasm-unsafe-eval'`,
      'style-src': `${ORIGIN}/a/app.0123456789abcdef.css`,
      'img-src': `${ORIGIN}/a/ blob:`,
      // Signaling is this origin's own /api/relay; WebRTC isn't connect-src's.
      'connect-src': "'self'",
      'worker-src': `${ORIGIN}/web-push-worker.js ${ORIGIN}${FILES.worker}`,
      'manifest-src': `${ORIGIN}/a/app.0123456789abcdef.webmanifest`,
      'object-src': "'none'",
      'form-action': "'self' https://api.workos.com",
      'frame-ancestors': "'none'",
      'base-uri': "'none'",
      'require-trusted-types-for': "'script'",
      'trusted-types': 'fc',
      'report-to': 'csp',
      'report-uri': '/csp',
    })
    expect(res.headers.get('reporting-endpoints')).toBe('csp="/csp"')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('never allows unsafe-eval or unsafe-inline script', () => {
    const csp = directives(shellCsp(ORIGIN, FILES))
    expect(csp['default-src']).toBe("'none'")
    expect(csp['script-src']).not.toContain("'unsafe-eval'")
    expect(csp['script-src']).not.toContain("'unsafe-inline'")
  })

  it('takes only hashed paths under /a/ from version.json', () => {
    const files = (f: Record<string, string>) => JSON.stringify({ files: { 'app.js': FILES.script, 'shared-worker.js': FILES.worker, 'app.css': FILES.style, 'app.webmanifest': FILES.manifest, ...f } })
    expect(shellFiles(files({}))).toEqual(FILES)
    for (const bad of ["/a/app.0123456789abcdef.js; script-src *", '/a/app.js', '/index.html', 'https://evil.example/a/app.0123456789abcdef.js', "/a/app.0123456789abcdef.js 'unsafe-inline'"]) {
      expect(shellFiles(files({ 'app.js': bad })), bad).toBeNull()
    }
    expect(shellFiles(files({ 'shared-worker.js': '/web-push-worker.js' }))).toBeNull()
    expect(shellFiles(files({ 'app.css': '/a/app.0123456789abcdef.js' }))).toBeNull()
    expect(shellFiles('{"files":{}}')).toBeNull()
    expect(shellFiles('not json')).toBeNull()
  })

  it('serves no shell when version.json names no files', async () => {
    relay()
    const original = FILES_IN_DIST['/version.json']
    FILES_IN_DIST['/version.json'] = '{"files":{}}'
    try {
      const res = await get('/', envWith(), { headers: { cookie: SESSION } })
      expect(res.status).toBe(503)
      expect(res.headers.get('content-security-policy')).not.toContain('script-src')
    } finally {
      FILES_IN_DIST['/version.json'] = original
    }
  })
})

describe('every response', () => {
  it('carries the base headers, on pages, files and refusals alike', async () => {
    relay()
    const env = envWith()
    const responses = [
      await get('/', env, { headers: { cookie: SESSION } }),
      await get('/', env),
      await get('/a/app.0123456789abcdef.js', env),
      await get('/a/farcooler_web.0123456789abcdef.wasm', env),
      await get('/version.json', env),
      await get('/nowhere', env),
      await get('/api/relay/directory/me', env, { method: 'POST' }),
    ]
    for (const res of responses) {
      expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin')
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin')
      expect(res.headers.get('permissions-policy')).toBe(
        'camera=(self), publickey-credentials-create=(self), publickey-credentials-get=(self), microphone=(), geolocation=()',
      )
      expect(res.headers.get('referrer-policy')).toBe('same-origin')
      expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      // No COEP: nothing uses threads (plan-763 §1).
      expect(res.headers.get('cross-origin-embedder-policy')).toBeNull()
    }
  })

  it("gives the Worker's own pages a policy with no script at all", async () => {
    relay()
    for (const res of [await get('/', envWith()), await get('/', envWith({ WEB_CLIENT: '' })), await get('/nowhere', envWith())]) {
      const csp = directives(res.headers.get('content-security-policy'))
      expect(csp['default-src']).toBe("'none'")
      expect(csp['script-src']).toBeUndefined()
      expect(csp['connect-src']).toBeUndefined()
      expect(csp['frame-ancestors']).toBe("'none'")
    }
  })
})

// A browser lets a page on any host under the RP ID, or any origin a
// `/.well-known/webauthn` file on it names, ask the passkey to sign, and
// sshd checks only the RP ID's hash (crates/web/src/passkey.rs). So the app
// host serves no such file, signed in or not (ov-767 review).
describe('the passkey related-origins file', () => {
  it('is never served', async () => {
    relay()
    for (const init of [{}, { headers: { cookie: SESSION } }]) {
      const res = await get('/.well-known/webauthn', envWith(), init)
      expect(res.status).toBe(404)
    }
  })
})
