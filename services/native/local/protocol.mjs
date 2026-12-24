// What a host of signed updates says to expo-updates (protocol 1), shared by
// the local one (server.mjs) and updates.farcooler.com (services/updates). It
// runs in Node and in a Worker, so it imports nothing.

export const PLATFORMS = new Set(['ios', 'android'])

/// The runtime comes from a request's header and names a folder, so it is one
/// plain name: no separator, and not a folder's own name for itself or its parent.
export const runtimeName = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value) && value !== '.' && value !== '..'

/// Where the update folder `name` for `runtime` is served, under the host. The
/// manifest's asset URLs are made from it, so it is part of what is signed.
export const storePath = (runtime, name) => `/native/store/${runtime}/${name}/`

export const MANIFEST_HEADERS = { 'expo-protocol-version': '1', 'expo-sfv-version': '0', 'cache-control': 'private, max-age=0' }

/// The manifest as protocol 1's multipart body, its signature on the manifest
/// part as expo-updates reads it.
export function multipart({ body: manifest, signature }) {
  const boundary = `fc-${crypto.randomUUID()}`
  const body = [
    `--${boundary}`,
    'Content-Disposition: form-data; name="manifest"',
    'Content-Type: application/json; charset=utf-8',
    ...(signature ? [`expo-signature: ${signature}`] : []),
    '',
    manifest,
    `--${boundary}`,
    'Content-Disposition: form-data; name="extensions"',
    'Content-Type: application/json',
    '',
    JSON.stringify({ assetRequestHeaders: {} }),
    `--${boundary}--`,
    '',
  ].join('\r\n')
  return { body, type: `multipart/mixed; boundary=${boundary}` }
}

/// The manifest part of that body, read back: its bytes and its signature.
export function readMultipart(body) {
  const [head, manifest] = body.split('\r\n--')[0].split('\r\n\r\n')
  const signature = head.split('\r\n').find(l => l.startsWith('expo-signature: '))?.slice('expo-signature: '.length) ?? null
  return { body: manifest, signature }
}
