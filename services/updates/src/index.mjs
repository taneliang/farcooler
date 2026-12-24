// updates.farcooler.com/native/*: the app's signed updates (ov-2007, ov-2106).
//
//   GET /native/manifest     the newest update stored for the platform and
//                            runtime the app names in its headers
//   GET /native/store/...    that update's bundle and assets
//
// It holds no key and signs nothing. It hands out a manifest and signature as
// services/native/local/sign.mjs wrote them on the owner's machine, and the app
// refuses anything the owner didn't sign. The bucket's keys are
// <runtime>/<update>/<file>, as local/upload.mjs puts them.

import { MANIFEST_HEADERS, multipart, PLATFORMS, runtimeName } from '../../native/local/protocol.mjs'

const STORE = '/native/store/'
const said = (status, text, headers = {}) => new Response(`${text}\n`, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers } })

/// The newest update that is whole: its manifest is uploaded last, so one still
/// on its way is passed over. A folder's name starts with its date.
async function newest(bucket, platform, runtime) {
  const folders = []
  let cursor
  do {
    const page = await bucket.list({ prefix: `${runtime}/`, delimiter: '/', cursor })
    folders.push(...page.delimitedPrefixes)
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  for (const folder of folders.sort().reverse()) {
    const [manifest, signature] = await Promise.all(['json', 'sig'].map(async end => (await bucket.get(`${folder}manifest-${platform}.${end}`))?.text()))
    if (manifest && signature) return { body: manifest, signature: signature.trim() }
  }
  return null
}

async function answer(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return said(405, 'Only GET and HEAD.', { allow: 'GET, HEAD' })
  const { pathname } = new URL(request.url)
  if (pathname === '/native/manifest') {
    const platform = request.headers.get('expo-platform')
    const runtime = request.headers.get('expo-runtime-version')
    if (!PLATFORMS.has(platform) || !runtimeName(runtime)) return said(400, 'The Far Cooler app asks here for its updates, with expo-platform and expo-runtime-version.')
    const update = await newest(env.UPDATES, platform, runtime)
    if (!update) return new Response(null, { status: 204, headers: MANIFEST_HEADERS })
    const { body, type } = multipart(update)
    return new Response(body, { headers: { ...MANIFEST_HEADERS, 'content-type': type } })
  }
  if (pathname.startsWith(STORE)) {
    // An R2 key is only a name: nothing in it climbs out of the bucket.
    const file = await env.UPDATES.get(pathname.slice(STORE.length))
    if (!file) return said(404, 'No such file.')
    // A folder is written once, and its manifest names each file by its hash.
    return new Response(file.body, { headers: { 'content-type': file.httpMetadata?.contentType ?? 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } })
  }
  return said(404, 'Not found.')
}

export default { fetch: answer }
