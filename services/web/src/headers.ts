/// The headers on every response the web client's Worker makes, and the two
/// content security policies (plan-763 §1, "Headers on every response").
///
/// Two policies, because there are two kinds of page:
/// - The Worker's own pages (sign-in, "Not available yet", errors) run no
///   script at all, under the site's /app policy.
/// - The client shell runs the build's one script and its wasm, and connects
///   to this origin alone (signaling is its /api/relay).

/// On every response, page or file.
export const BASE_HEADERS: Record<string, string> = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy':
    'camera=(self), publickey-credentials-create=(self), publickey-credentials-get=(self), microphone=(), geolocation=()',
  // Nothing leaves the origin in a Referer, as on www. Not no-referrer: under
  // no-referrer a browser serializes the Origin of this page's own POSTs, a
  // fetch() as well as a form, as `null` (Fetch, "serialize a request
  // origin"), and the API's exact-Origin check and Sign Out would refuse the
  // shell itself (ov-602 found this on www; test/browser/ checks it in Chromium).
  'referrer-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
}

/// The Worker's own pages: no script, no connections, inline style only.
export const PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self' https://api.workos.com; frame-ancestors 'none'; base-uri 'none'"

/// The files the shell loads by name, from build.sh's version.json: its one
/// script, the shared connection's worker, its one stylesheet and its manifest. Each is a hashed path under
/// /a/ (a name never changes content, src/assets.ts), so naming the file in
/// the policy pins the exact bytes the build made.
export interface ShellFiles {
  script: string
  worker: string
  style: string
  manifest: string
}

const HASHED = (ext: string) => new RegExp(`^/a/[A-Za-z0-9_-]+\\.[0-9a-f]{8,64}\\.${ext}$`)

/// The shell's files from version.json's text, or null when any is missing or
/// isn't a hashed path under /a/: nothing that could end a CSP source or start
/// a new directive gets into the policy.
export function shellFiles(text: string): ShellFiles | null {
  let files: Record<string, unknown>
  try {
    files = JSON.parse(text)?.files ?? {}
  } catch {
    return null
  }
  const script = files['app.js']
  const worker = files['shared-worker.js']
  const style = files['app.css']
  const manifest = files['app.webmanifest']
  if (typeof script !== 'string' || !HASHED('js').test(script)) return null
  if (typeof worker !== 'string' || !HASHED('js').test(worker)) return null
  if (typeof style !== 'string' || !HASHED('css').test(style)) return null
  if (typeof manifest !== 'string' || !HASHED('webmanifest').test(manifest)) return null
  return { script, worker, style, manifest }
}

/// The client shell's policy (ov-1590). Whoever runs script in this origin can
/// use an enrolled browser's key while the page is open, so it is as narrow as
/// the app allows:
///
/// - Script is the build's one module, by its exact URL, and nothing else: no
///   inline script, no eval, no other file on this origin. `wasm-unsafe-eval`
///   compiles the wasm module and is not `unsafe-eval`.
/// - Styles are the one stylesheet; images are the build's own files under
///   /a/ and the blob: URLs chat makes from a runner's bytes (no data:); the
///   manifest is one URL, and the workers are two: push's service worker, and
///   the shared connection's (src/client/shared), which src/assets.ts serves
///   with a policy that lets it fetch nothing. No fonts, frames,
///   objects or media sources.
/// - `connect-src` is this origin alone. The relay is reached through its
///   /api/relay, and the data channel to a runner (tunnel.ts) is WebRTC,
///   which `connect-src` does not govern in any engine (paths-part.mjs relays
///   through a TURN server the policy doesn't name, with no violation), so a
///   TURN host there only let a script fetch() one more host.
/// - Trusted Types refuse any string-to-script sink but through the one policy
///   named `fc` (src/client/script-url.ts, the two workers' URLs).
/// - `form-action` keeps AuthKit: Sign Out's POST redirects to its logout.
export function shellCsp(origin: string, files: ShellFiles): string {
  return [
    "default-src 'none'",
    `script-src ${origin}${files.script} 'wasm-unsafe-eval'`,
    `style-src ${origin}${files.style}`,
    `img-src ${origin}/a/ blob:`,
    "connect-src 'self'",
    `worker-src ${origin}/web-push-worker.js ${origin}${files.worker}`,
    `manifest-src ${origin}${files.manifest}`,
    "object-src 'none'",
    "form-action 'self' https://api.workos.com",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types fc',
    'report-to csp',
    // Firefox reads only report-uri.
    'report-uri /csp',
  ].join('; ')
}

/// A response with the base headers and anything else given.
export function withHeaders(body: BodyInit | null, status: number, extra: Record<string, string> = {}, cookies: string[] = []): Response {
  const headers = new Headers({ ...BASE_HEADERS, ...extra })
  for (const value of cookies) headers.append('set-cookie', value)
  return new Response(body, { status, headers })
}

/// One of the Worker's own pages.
export function page(html: string, status: number, extra: Record<string, string> = {}, cookies: string[] = []): Response {
  return withHeaders(
    html,
    status,
    { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP, 'x-frame-options': 'DENY', ...extra },
    cookies,
  )
}

export const redirect = (location: string, cookies: string[] = []) => withHeaders(null, 303, { 'cache-control': 'no-store', location }, cookies)
