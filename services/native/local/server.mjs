#!/usr/bin/env node
// The spike's local test setup (ov-1945), one process on the computer the
// emulator runs on (the emulator reaches it at 10.0.2.2):
//
//   GET  /api/manifest            a self-hosted expo-updates server, protocol 1:
//                                 the newest update published for the runtime
//                                 version the app asks with (local/publish.mjs)
//   GET  /store/...               that update's bundle and assets
//   POST /passkey/register/options, /passkey/register,
//        /passkey/login/options, /passkey/login
//                                 a stand-in runner's passkey sign-in: WebAuthn
//                                 with ES256 alone, as farcoolerd's enrollment
//                                 takes (crates/web/src/passkey.rs)
//   POST /session                 a session key's public key, signed for
//   GET  /log                     what happened, for the report
//
//   node local/server.mjs [--port 8787] [--rp-id localhost]
//
// No account, no secret, nothing leaves the computer.

import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const STORE = resolve(here, 'store')

const flag = (name, fallback) => {
  const at = process.argv.indexOf(name)
  return at > 0 ? process.argv[at + 1] : fallback
}

const b64url = buf => Buffer.from(buf).toString('base64url')
export const sha256 = buf => createHash('sha256').update(buf).digest()

const TYPES = { '.hbc': 'application/javascript', '.bundle': 'application/javascript', '.js': 'application/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.ttf': 'font/ttf', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' }

/// The newest update in `store` for `platform` and `runtime`, as the manifest
/// expo-updates reads; null when none was published for it.
export function newestManifest(store, platform, runtime, origin) {
  const dir = join(store, runtime)
  if (!existsSync(dir)) return null
  const updates = readdirSync(dir).filter(name => existsSync(join(dir, name, 'metadata.json'))).sort()
  if (!updates.length) return null
  const id = updates.at(-1)
  const root = join(dir, id)
  const metadata = JSON.parse(readFileSync(join(root, 'metadata.json'), 'utf8'))
  const files = metadata.fileMetadata?.[platform]
  if (!files) return null
  const asset = (path, ext) => {
    const bytes = readFileSync(join(root, path))
    return {
      hash: b64url(sha256(bytes)),
      key: createHash('md5').update(bytes).digest('hex'),
      fileExtension: `.${ext}`,
      contentType: TYPES[`.${ext}`] ?? 'application/octet-stream',
      url: `${origin}/store/${runtime}/${id}/${path}`,
    }
  }
  const launch = asset(files.bundle, 'bundle')
  launch.contentType = 'application/javascript'
  const published = JSON.parse(readFileSync(join(root, 'published.json'), 'utf8'))
  return {
    id: published.id,
    createdAt: published.createdAt,
    runtimeVersion: runtime,
    launchAsset: launch,
    assets: files.assets.map(a => asset(a.path, a.ext)),
    metadata: {},
    extra: { expoClient: published.expoClient },
  }
}

/// The manifest as protocol 1's multipart body.
export function multipart(manifest) {
  const boundary = `fc-${randomUUID()}`
  const body = [
    `--${boundary}`,
    'Content-Disposition: form-data; name="manifest"',
    'Content-Type: application/json; charset=utf-8',
    '',
    JSON.stringify(manifest),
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

// ---- The stand-in runner's passkeys -------------------------------------

const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex')

export function makeRunner(rpId) {
  const challenges = new Set()
  const credentials = new Map()
  const log = []
  const note = (what, detail) => { log.push({ at: new Date().toISOString(), what, ...detail }); console.log(what, JSON.stringify(detail)) }
  const challenge = () => { const c = b64url(randomBytes(32)); challenges.add(c); return c }
  const client = (response, type) => {
    const data = JSON.parse(Buffer.from(response.clientDataJSON, 'base64url').toString('utf8'))
    if (data.type !== type) throw new Error(`clientData type ${data.type}`)
    if (!challenges.delete(data.challenge)) throw new Error('unknown or used challenge')
    return data
  }
  return {
    log,
    note,
    registerOptions(user = 'owner') {
      return {
        challenge: challenge(),
        rp: { id: rpId, name: 'Far Cooler (local test runner)' },
        user: { id: b64url(Buffer.from(user)), name: user, displayName: user },
        // ES256 only, as farcoolerd's enrollment.
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        timeout: 60_000,
        attestation: 'none',
      }
    },
    register(json) {
      const data = client(json.response, 'webauthn.create')
      const spki = Buffer.from(json.response.publicKey ?? '', 'base64url')
      if (json.response.publicKeyAlgorithm !== -7 || spki.length !== 91 || !spki.subarray(0, 26).equals(P256_SPKI_PREFIX)) {
        throw new Error('not an ES256 P-256 key')
      }
      credentials.set(json.id, spki)
      note('passkey registered', { id: json.id, origin: data.origin })
      return { ok: true, origin: data.origin }
    },
    loginOptions() {
      return { challenge: challenge(), rpId, userVerification: 'required', timeout: 60_000, allowCredentials: [] }
    },
    login(json) {
      const data = client(json.response, 'webauthn.get')
      const spki = credentials.get(json.id)
      if (!spki) throw new Error('unknown credential')
      const auth = Buffer.from(json.response.authenticatorData, 'base64url')
      if (!auth.subarray(0, 32).equals(sha256(Buffer.from(rpId)))) throw new Error('rpIdHash')
      if (!(auth[32] & 0x01) || !(auth[32] & 0x04)) throw new Error('user not present and verified')
      const signed = Buffer.concat([auth, sha256(Buffer.from(json.response.clientDataJSON, 'base64url'))])
      const key = createPublicKey({ key: spki, format: 'der', type: 'spki' })
      if (!verify('sha256', signed, key, Buffer.from(json.response.signature, 'base64url'))) throw new Error('bad signature')
      note('passkey sign-in', { id: json.id, origin: data.origin })
      return { ok: true, origin: data.origin }
    },
    /// A session key's public key and its signature over `challenge`: the
    /// runner's check that the key is the one the device holds.
    session({ publicKey, signature, challenge: signedChallenge, securityLevel }) {
      const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
      const ok = verify('sha256', Buffer.from(signedChallenge, 'utf8'), key, Buffer.from(signature, 'base64'))
      note('session key', { ok, securityLevel })
      return { ok }
    },
  }
}

async function bodyOf(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

export function serve({ port = 8787, rpId = 'localhost', store = STORE } = {}) {
  const runner = makeRunner(rpId)
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`)
    const origin = `http://${req.headers.host}`
    const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    try {
      if (url.pathname === '/api/manifest') {
        const platform = req.headers['expo-platform'] ?? url.searchParams.get('platform')
        const runtime = req.headers['expo-runtime-version'] ?? url.searchParams.get('runtime-version')
        const current = req.headers['expo-current-update-id']
        const manifest = platform && runtime ? newestManifest(store, platform, runtime, origin) : null
        runner.note('manifest asked', { platform, runtime, current, served: manifest?.id ?? null })
        if (!manifest) {
          res.writeHead(204, { 'expo-protocol-version': '1', 'expo-sfv-version': '0', 'cache-control': 'private, max-age=0' })
          return res.end()
        }
        const { body, type } = multipart(manifest)
        res.writeHead(200, { 'expo-protocol-version': '1', 'expo-sfv-version': '0', 'cache-control': 'private, max-age=0', 'content-type': type })
        return res.end(body)
      }
      if (url.pathname.startsWith('/store/')) {
        const path = normalize(join(store, decodeURIComponent(url.pathname.slice('/store/'.length))))
        if (!path.startsWith(store + '/') || !existsSync(path) || !statSync(path).isFile()) return json(404, { error: 'no such file' })
        runner.note('asset', { path: path.slice(store.length + 1) })
        res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' })
        return res.end(readFileSync(path))
      }
      if (req.method === 'POST' && url.pathname === '/passkey/register/options') return json(200, runner.registerOptions())
      if (req.method === 'POST' && url.pathname === '/passkey/register') return json(200, runner.register(await bodyOf(req)))
      if (req.method === 'POST' && url.pathname === '/passkey/login/options') return json(200, runner.loginOptions())
      if (req.method === 'POST' && url.pathname === '/passkey/login') return json(200, runner.login(await bodyOf(req)))
      if (req.method === 'POST' && url.pathname === '/session') return json(200, runner.session(await bodyOf(req)))
      if (req.method === 'POST' && url.pathname === '/note') { const b = await bodyOf(req); runner.note(b.what ?? 'note', b); return json(200, { ok: true }) }
      if (url.pathname === '/log') return json(200, runner.log)
      json(404, { error: 'not found' })
    } catch (error) {
      runner.note('refused', { path: url.pathname, error: String(error?.message ?? error) })
      json(400, { error: String(error?.message ?? error) })
    }
  })
  server.listen(port)
  return { server, runner }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(flag('--port', '8787'))
  serve({ port, rpId: flag('--rp-id', 'localhost') })
  console.log(`local test setup on :${port}, store ${STORE}`)
}
