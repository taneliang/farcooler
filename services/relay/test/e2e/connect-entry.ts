// The relay as `wrangler dev` runs it for the connect walk (ov-1612,
// `connect-walk.mjs`) and the push walk: the real worker, with one thing stood in. A session's
// signature is checked against WorkOS's published keys, fetched from
// api.workos.com; here that one fetch answers with the walk's own test key
// (`E2E_JWKS`), so the walk can sign in as anyone it makes up. Never deployed:
// wrangler.toml's `main` is `src/index.ts`, and this file is named only on the
// walk's own command line.

import worker from '../../src/index'

export { Signal } from '../../src/index'

let real: typeof fetch | null = null

export default {
  async fetch(request: Request, env: any, ctx: ExecutionContext): Promise<Response> {
    if (!real) {
      real = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (url.startsWith('https://api.workos.com/sso/jwks/')) return new Response(env.E2E_JWKS)
        // `push-walk.mjs` plays the browsers' push services (ov-1904).
        if (env.E2E_PUSHES && /^https:\/\/(fcm\.googleapis\.com\/fcm\/send|web\.push\.apple\.com)\//.test(url)) {
          return await real!(env.E2E_PUSHES, { ...init, body: JSON.stringify({ url, headers: init?.headers, body: init?.body ?? null }) })
        }
        // Pushes and anything else leave nowhere: the walk has no devices.
        if (!url.startsWith('http://127.0.0.1')) return new Response('{}')
        return await real!(input, init)
      }) as typeof fetch
    }
    return await worker.fetch(request, env, ctx)
  },
}
