/// The client shell served the way the Worker serves it, for a real browser.
///
/// Headers and files come from the Worker's own code (src/headers.ts,
/// src/assets.ts), so the CSP a browser enforces here is the one production
/// sends, on the real bundle from build.sh. What isn't the Worker's is only
/// what decides WHO gets the shell (sign-in and the flag, covered by vitest):
/// every visitor here is an admitted account, `acct-test`.

import { asset, isAsset, version } from '../../src/assets'
import { shellCsp, shellFiles, withHeaders } from '../../src/headers'

export interface Reports {
  /// Bodies posted to /csp, as the browser sent them.
  csp: string[]
  /// One read of the signed enrollment replies, as the real relay returns them.
  ceremonyReply?: unknown
  /// Registrations the stub relay accepted.
  registered?: number
  /// The sealed copies the stub relay keeps, by credential id (ov-779), and
  /// how many saves it took.
  vaults?: Map<string, { credential: string; uv: boolean; sealed: string }>
  vaultSaves?: number
  /// When true, a save for a credential the stub doesn't hold yet is refused
  /// as the relay refuses one for a full account: 409 `full`.
  vaultFull?: boolean
  /// The passkeys' pin statements the stub relay keeps (ov-1597), as the relay
  /// lists them, newest first. A check may rewrite them to play a relay that
  /// forges or swaps a pin.
  pins?: { id: string; credential: string; statement: string; authenticatorData: string; clientDataJSON: string; signature: string }[]
  /// When true, a new statement is refused as for a full account: 409 `full`.
  pinsFull?: boolean
}

export interface ShellOptions {
  /// How long `directory/me` takes to answer, in ms, asked on each request: a
  /// slow relay or link, for the start screen's count (ov-869).
  meDelay?: () => number
  /// The account's devices `directory/me` lists, asked on each request: none
  /// when not given. A web passkey's shows as an sk-ecdsa `keyA`.
  devices?: () => unknown[]
}

export function shellHandler(dist: (path: string) => Uint8Array | null, reports: Reports, options: ShellOptions = {}) {
  const assets = {
    async fetch(input: URL | string): Promise<Response> {
      const bytes = dist(new URL(input).pathname)
      return bytes ? new Response(bytes) : new Response(null, { status: 404 })
    },
  } as unknown as Fetcher

  let minted = ''
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const path = url.pathname
    if (path.startsWith('/a/')) return (isAsset(path) && (await asset(assets, url, request.method))) || new Response(null, { status: 404 })
    if (path === '/version.json') return await version(assets, url)
    if (path === '/csp') {
      reports.csp.push(await request.text())
      return new Response(null, { status: 204 })
    }
    // Signing out ends at the sign-in page. What the page deletes before it
    // posts here is what the check looks for; the Worker's own Clear-Site-Data
    // is vitest's (test/sign-in.test.ts).
    if (path === '/sign-out' && request.method === 'POST') return new Response(null, { status: 303, headers: { location: '/signed-out' } })
    if (path === '/signed-out') return withHeaders('signed out', 200, { 'content-type': 'text/plain' })
    if (path === '/api/relay/directory/me') {
      const delay = options.meDelay?.() ?? 0
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
      return withHeaders(JSON.stringify({ user: { id: 'acct-test', email: 'owner@example.com' }, devices: options.devices?.() ?? [] }), 200, { 'content-type': 'application/json' })
    }
    // The relay's device directory and sealed-reply routes the enroll flow calls
    // (ov-771), as far as the page can tell: a challenge it minted, a
    // registration that must echo it with a key and an armored proof, and no
    // reply yet. A registration that doesn't (a page that skipped the passkey's
    // signature, or sent another challenge) is refused, so the walk still
    // proves the page registers before it shows its code.
    if (path === '/api/relay/directory/devices/challenge') {
      minted = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
      return withHeaders(JSON.stringify({ challenge: minted }), 200, { 'content-type': 'application/json' })
    }
    if (path === '/api/relay/directory/devices/register') {
      const sent = (await request.json().catch(() => null)) as Record<string, unknown> | null
      const ok =
        minted !== '' &&
        sent?.challenge === minted &&
        typeof sent.label === 'string' &&
        sent.label !== '' &&
        typeof sent.keyA === 'string' &&
        sent.keyA.startsWith('sk-ecdsa-sha2-nistp256@openssh.com ') &&
        typeof sent.proofA === 'string' &&
        sent.proofA.includes('BEGIN SSH SIGNATURE')
      if (ok) reports.registered = (reports.registered ?? 0) + 1
      return withHeaders(JSON.stringify(ok ? {} : { error: 'refused' }), ok ? 200 : 400, { 'content-type': 'application/json' })
    }
    if (path === '/api/relay/ceremony/reply') {
      const answer = reports.ceremonyReply
      delete reports.ceremonyReply
      return withHeaders(JSON.stringify(answer ?? {}), answer ? 200 : 404, { 'content-type': 'application/json' })
    }
    // A browser's sealed copies (ov-779), kept as the relay keeps them: by
    // credential id, a save replacing the one before. Ciphertext only, so the
    // walk can check nothing in the clear reached it.
    if (path === '/api/relay/web/vault') {
      return withHeaders(JSON.stringify({ vaults: [...(reports.vaults?.values() ?? [])] }), 200, { 'content-type': 'application/json' })
    }
    if (path === '/api/relay/web/vault/save') {
      const sent = (await request.json().catch(() => null)) as { credential?: unknown; uv?: unknown; sealed?: unknown } | null
      if (typeof sent?.credential !== 'string' || typeof sent.uv !== 'boolean' || typeof sent.sealed !== 'string') return withHeaders('{"error":"body"}', 400, { 'content-type': 'application/json' })
      reports.vaults ??= new Map()
      if (reports.vaultFull && !reports.vaults.has(sent.credential)) return withHeaders('{"error":"full"}', 409, { 'content-type': 'application/json' })
      reports.vaults.set(sent.credential, { credential: sent.credential, uv: sent.uv, sealed: sent.sealed })
      reports.vaultSaves = (reports.vaultSaves ?? 0) + 1
      return withHeaders('{"ok":true}', 200, { 'content-type': 'application/json' })
    }
    if (path === '/api/relay/web/vault/delete') {
      const sent = (await request.json().catch(() => null)) as { credential?: unknown } | null
      if (typeof sent?.credential !== 'string') return withHeaders('{"error":"body"}', 400, { 'content-type': 'application/json' })
      reports.vaults?.delete(sent.credential)
      return withHeaders('{"ok":true}', 200, { 'content-type': 'application/json' })
    }
    // A passkey's pin statements (ov-1597), kept as the relay keeps them: by
    // the statement's SHA-256, a save deleting those it names under the same
    // passkey. The signature is the page's to check, as at the relay.
    if (path === '/api/relay/web/pins') {
      return withHeaders(JSON.stringify({ pins: reports.pins ?? [] }), 200, { 'content-type': 'application/json' })
    }
    if (path === '/api/relay/web/pins/save') {
      const sent = (await request.json().catch(() => null)) as Record<string, unknown> | null
      const text = (v: unknown): v is string => typeof v === 'string'
      if (!sent || !text(sent.credential) || !text(sent.statement) || !text(sent.authenticatorData) || !text(sent.clientDataJSON) || !text(sent.signature)) {
        return withHeaders('{"error":"body"}', 400, { 'content-type': 'application/json' })
      }
      if (reports.pinsFull) return withHeaders('{"error":"full"}', 409, { 'content-type': 'application/json' })
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sent.statement)))
      const id = btoa(String.fromCharCode(...digest)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
      const replaces = Array.isArray(sent.replaces) ? sent.replaces : []
      const kept = (reports.pins ?? []).filter(p => p.id !== id && !(p.credential === sent.credential && replaces.includes(p.id)))
      const { credential, statement, authenticatorData, clientDataJSON, signature } = sent
      reports.pins = [{ id, credential, statement, authenticatorData, clientDataJSON, signature }, ...kept]
      return withHeaders(JSON.stringify({ ok: true, id }), 200, { 'content-type': 'application/json' })
    }
    if (path === '/' || path === '/connect' || path === '/app') {
      const shell = dist('/index.html')
      const built = dist('/version.json')
      const files = built && shellFiles(new TextDecoder().decode(built))
      if (!shell || !files) throw new Error('dist/ has no index.html, or its version.json names no shell files')
      return withHeaders(shell, 200, {
        'cache-control': 'no-store',
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': shellCsp(url.origin, files),
        'reporting-endpoints': 'csp="/csp"',
        'x-frame-options': 'DENY',
      })
    }
    return new Response(null, { status: 404 })
  }
}
