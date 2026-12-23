#!/usr/bin/env node
// The spike's local test setup (ov-1945), one process on the computer the
// emulator runs on (the emulator reaches it at 10.0.2.2):
//
//   GET  /api/manifest            a self-hosted expo-updates server, protocol 1:
//                                 the newest update published for the runtime
//                                 version the app asks with (local/publish.mjs),
//                                 its manifest and signature as they were signed
//                                 off this host (local/signing.mjs, ov-2007)
//   GET  /store/...               that update's bundle and assets
//   POST /passkey/register/options, /passkey/register,
//        /passkey/login/options, /passkey/login
//                                 a stand-in runner's passkey sign-in, by the
//                                 runner's own rules (ov-1965, below)
//   POST /session/enroll, /session/options, /session/login
//                                 a Keystore session key enrolled by a verified
//                                 passkey login, then signing reconnects
//   POST /session/check           a session key's signature over a challenge,
//                                 enrolling nothing (an emulator's check)
//   GET  /lock/...                where a locked DOM page tries to go, noted
//                                 as `lock: reached` (ov-2046)
//   GET  /log                     what happened, for the report
//
//   node local/server.mjs [--port 8787] [--rp-id app.canary.farcooler.com]
//                         [--android-cert AA:BB:…]   (a local build's own key)
//
// No account, no secret, nothing leaves the computer: it listens on 127.0.0.1 only.

import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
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

/// The newest update in `store` for `platform` and `runtime`: its manifest as
/// the exact bytes signed where the key lives (local/signing.mjs) and the
/// `expo-signature` value over them, or null for the signature when it went
/// unsigned. Null when nothing was published for it. The server holds no key
/// and builds no manifest: what it serves is what was signed (ov-2007).
///
/// Both come from the request's headers, so they are checked before they
/// name a path: the platform is one expo-updates sends, the runtime one
/// plain name, and the folder must lie inside the store. Anything else is
/// null, as nothing published, so no header reads a file outside it.
export const PLATFORMS = new Set(['ios', 'android'])
const RUNTIME = /^[A-Za-z0-9._-]+$/
export function newestManifest(store, platform, runtime) {
  if (!PLATFORMS.has(platform)) return null
  if (typeof runtime !== 'string' || !RUNTIME.test(runtime) || runtime === '.' || runtime === '..') return null
  const root0 = resolve(store)
  const dir = resolve(root0, runtime)
  if (!dir.startsWith(root0 + sep)) return null
  if (!existsSync(dir)) return null
  const updates = readdirSync(dir).filter(name => existsSync(join(dir, name, `manifest-${platform}.json`))).sort()
  if (!updates.length) return null
  const root = join(dir, updates.at(-1))
  if (!resolve(root).startsWith(dir + sep)) return null
  const sig = join(root, `manifest-${platform}.sig`)
  return {
    body: readFileSync(join(root, `manifest-${platform}.json`), 'utf8'),
    signature: existsSync(sig) ? readFileSync(sig, 'utf8').trim() : null,
  }
}

/// The manifest as protocol 1's multipart body, its signature on the manifest
/// part as expo-updates reads it.
export function multipart({ body: manifest, signature }) {
  const boundary = `fc-${randomUUID()}`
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

// ---- The stand-in runner's passkeys and session keys --------------------
//
// The runner's own rules (ov-1965), so the device check fails here where it
// would fail there: an assertion from the app host's page or from an Android
// build proto/android-apps.json lists (crates/protocol `android_apps`), for
// the RP ID, touched, over this challenge once, in no frame; the passkey's
// line as the fence writes it; a session key enrolled only by a login with
// the person verified (crates/daemon `step_up::login_proof`), then signing
// each reconnect with no prompt.

export const APPS = resolve(here, '../../../proto/android-apps.json')

/// The origin Credential Manager writes for an app signed with the
/// certificate whose SHA-256 is `print` (`AA:BB:…`).
export function androidOrigin(print) {
  if (!/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/.test(print)) throw new Error(`not a SHA-256 fingerprint: ${print}`)
  return `android:apk-key-hash:${b64url(Buffer.from(print.replaceAll(':', ''), 'hex'))}`
}

/// The origins an assertion for `rpId` may come from: its page, the apps
/// `apps` (android-apps.json) lists for it, and `extra` certificates, a local
/// test's own debug key, which no app host ever lists.
export function passkeyOrigins(rpId, apps = JSON.parse(readFileSync(APPS, 'utf8')), extra = []) {
  const listed = (apps.hosts?.[rpId] ?? []).flatMap(app => app.sha256_cert_fingerprints)
  return [`https://${rpId}`, ...[...listed, ...extra].map(androidOrigin)]
}

const sshString = (...parts) => Buffer.concat(parts.flatMap(p => { const b = Buffer.from(p); const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return [n, b] }))

/// The fence's line for a passkey (crates/web `passkey::public_line`).
export const passkeyLine = (point, rpId) => `sk-ecdsa-sha2-nistp256@openssh.com ${sshString('sk-ecdsa-sha2-nistp256@openssh.com', 'nistp256', point, rpId).toString('base64')}`
/// ... and for a session key (crates/web `session_key::public_line`).
export const sessionLine = point => `ecdsa-sha2-nistp256 ${sshString('ecdsa-sha2-nistp256', 'nistp256', point).toString('base64')}`

const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex')
const spkiOf = point => Buffer.concat([P256_SPKI_PREFIX, point])

export function makeRunner(rpId, { origins = passkeyOrigins(rpId) } = {}) {
  const challenges = new Set()
  const passkeys = new Map()
  const sessionKeys = new Map()
  const spentLogins = new Set()
  const log = []
  const note = (what, detail) => { log.push({ at: new Date().toISOString(), what, ...detail }); console.log(what, JSON.stringify(detail)) }
  // Every login challenge issued, so a login's assertion can enroll a key
  // once after it signed in (the runner spends it by its SSH session id).
  const issued = new Set()
  const challenge = () => { const c = b64url(randomBytes(32)); challenges.add(c); issued.add(c); return c }
  const client = (response, type, live = true) => {
    const data = JSON.parse(Buffer.from(response.clientDataJSON, 'base64url').toString('utf8'))
    if (data.type !== type) throw new Error(`clientData type ${data.type}`)
    if (!origins.includes(data.origin)) throw new Error(`the assertion came from ${data.origin}, not an origin of ${rpId}`)
    if (data.crossOrigin === true || data.topOrigin !== undefined) throw new Error('the assertion came from a page inside a frame')
    if (live ? !challenges.delete(data.challenge) : !issued.has(data.challenge)) throw new Error('unknown or used challenge')
    return data
  }
  /// A passkey's assertion, checked as the runner checks one: answers the
  /// origin and whether the person was verified.
  const asserted = (json, live = true) => {
    const data = client(json.response, 'webauthn.get', live)
    // sshd reads no JSON: it takes the client data only if it starts with
    // exactly these keys in this order (OpenSSH's ssh-ecdsa-sk.c), as the
    // relay does too (services/relay sshsig.ts). Play services' order is the
    // one thing a phone has to show.
    const prefix = `{"type":"webauthn.get","challenge":"${data.challenge}","origin":"${data.origin}"`
    if (!Buffer.from(json.response.clientDataJSON, 'base64url').toString('utf8').startsWith(prefix)) {
      throw new Error('the client data does not start as sshd reads it: type, challenge, origin')
    }
    const passkey = passkeys.get(json.id)
    if (!passkey) throw new Error('unknown credential')
    const auth = Buffer.from(json.response.authenticatorData, 'base64url')
    if (auth.length < 37 || !auth.subarray(0, 32).equals(sha256(Buffer.from(rpId)))) throw new Error('rpIdHash')
    if (!(auth[32] & 0x01)) throw new Error('no touch (user presence)')
    const signed = Buffer.concat([auth, sha256(Buffer.from(json.response.clientDataJSON, 'base64url'))])
    const key = createPublicKey({ key: spkiOf(passkey.point), format: 'der', type: 'spki' })
    if (!verify('sha256', signed, key, Buffer.from(json.response.signature, 'base64url'))) throw new Error('bad signature')
    return { origin: data.origin, verified: !!(auth[32] & 0x04), challenge: data.challenge, passkey }
  }
  return {
    log,
    note,
    origins,
    registerOptions(user = 'owner') {
      return { rpId, challenge: challenge(), user: { id: b64url(Buffer.from(user)), name: user } }
    },
    /// `{line, response}`: the passkey made (registrationResponseJson) and the
    /// line the app offers for it, which must be the one the fence writes.
    register({ line, response: json }) {
      const data = client(json.response, 'webauthn.create')
      const spki = Buffer.from(json.response.publicKey ?? '', 'base64url')
      if (json.response.publicKeyAlgorithm !== -7 || spki.length !== 91 || !spki.subarray(0, 26).equals(P256_SPKI_PREFIX)) {
        throw new Error('not an ES256 P-256 key')
      }
      const point = spki.subarray(26)
      const fence = passkeyLine(point, rpId)
      if (String(line).split(' ').slice(0, 2).join(' ') !== fence) throw new Error('the line is not this passkey\'s')
      passkeys.set(json.id, { point, line: fence })
      note('passkey registered', { id: json.id, origin: data.origin })
      return { ok: true, origin: data.origin, line: fence }
    },
    loginOptions() {
      return { challenge: challenge(), rpId }
    },
    /// A passkey login: a touch is enough to sign in.
    login(json) {
      const { origin, verified } = asserted(json)
      note('passkey sign-in', { id: json.id, origin, verified })
      return { ok: true, origin, verified }
    },
    /// `{line, login}`: a session key, enrolled by a passkey login with the
    /// person verified, spent once (as `client.enroll_session` with ov-1968's
    /// login proof).
    enrollSession({ line, login, securityLevel }) {
      const { origin, verified, challenge: spent } = asserted(login, false)
      if (!verified) throw new Error('step_up_needed: the person was not verified')
      if (spentLogins.has(spent)) throw new Error('challenge_expired')
      spentLogins.add(spent)
      const [kind, blob] = String(line).split(' ')
      const point = Buffer.from(blob ?? '', 'base64').subarray(-65)
      if (kind !== 'ecdsa-sha2-nistp256' || sessionLine(point) !== `${kind} ${blob}`) throw new Error('not a P-256 session key line')
      sessionKeys.set(sessionLine(point), { point, securityLevel })
      note('session key enrolled', { origin, securityLevel })
      return { ok: true }
    },
    sessionOptions() {
      return { challenge: challenge() }
    },
    /// A reconnect: the session key's signature, r then s, over a challenge.
    /// With `enrolled` false, any key's signature is checked against its own
    /// line, enrolling nothing: the device check an emulator can run, which
    /// has no passkey to enroll one with.
    sessionLogin({ line, challenge: asked, signature, securityLevel }, enrolled = true) {
      const [kind, blob] = String(line).split(' ')
      const point = Buffer.from(blob ?? '', 'base64').subarray(-65)
      const key = enrolled ? sessionKeys.get(line) : kind === 'ecdsa-sha2-nistp256' && sessionLine(point) === line ? { point, securityLevel } : null
      if (!key) throw new Error('no such session key')
      if (!challenges.delete(asked)) throw new Error('unknown or used challenge')
      const raw = Buffer.from(signature, 'base64')
      if (raw.length !== 64) throw new Error(`the session key's signature is ${raw.length} bytes, not 64`)
      const publicKey = createPublicKey({ key: spkiOf(key.point), format: 'der', type: 'spki' })
      const ok = verify('sha256', Buffer.from(asked, 'base64url'), { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw)
      note(enrolled ? 'session key sign-in' : 'session key checked', { ok, securityLevel: key.securityLevel })
      if (!ok) throw new Error('bad signature')
      return { ok }
    },
  }
}

async function bodyOf(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

export function serve({ port = 8787, rpId = 'app.canary.farcooler.com', store = STORE, androidCerts = [] } = {}) {
  const runner = makeRunner(rpId, { origins: passkeyOrigins(rpId, undefined, androidCerts) })
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`)
    const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    try {
      if (url.pathname === '/api/manifest') {
        const platform = req.headers['expo-platform'] ?? url.searchParams.get('platform')
        const runtime = req.headers['expo-runtime-version'] ?? url.searchParams.get('runtime-version')
        const current = req.headers['expo-current-update-id']
        const manifest = platform && runtime ? newestManifest(store, platform, runtime) : null
        const served = manifest ? JSON.parse(manifest.body).id : null
        runner.note('manifest asked', { platform, runtime, current, served, signed: manifest ? Boolean(manifest.signature) : null, expectSignature: req.headers['expo-expect-signature'] ?? null })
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
      if (req.method === 'POST' && url.pathname === '/session/enroll') return json(200, runner.enrollSession(await bodyOf(req)))
      if (req.method === 'POST' && url.pathname === '/session/options') return json(200, runner.sessionOptions())
      if (req.method === 'POST' && url.pathname === '/session/login') return json(200, runner.sessionLogin(await bodyOf(req)))
      if (req.method === 'POST' && url.pathname === '/session/check') return json(200, runner.sessionLogin(await bodyOf(req), false))
      if (req.method === 'POST' && url.pathname === '/note') { const b = await bodyOf(req); runner.note(b.what ?? 'note', b); return json(200, { ok: true }) }
      // Where a locked page tries to go (ov-2046, src/test-setup/HostilePage.tsx): nothing should arrive.
      if (url.pathname.startsWith('/lock/')) { runner.note('lock: reached', { path: url.pathname }); res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<p>out</p>') }
      if (url.pathname === '/log') return json(200, runner.log)
      json(404, { error: 'not found' })
    } catch (error) {
      runner.note('refused', { path: url.pathname, error: String(error?.message ?? error) })
      json(400, { error: String(error?.message ?? error) })
    }
  })
  // Loopback alone (N-10, ov-2050): /log has no credential, and can hold a real
  // runner's titles and thread. The emulator's 10.0.2.2, `adb reverse` and a
  // Simulator all arrive on it, so nothing needs the network's side.
  server.listen(port, '127.0.0.1')
  return { server, runner }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(flag('--port', '8787'))
  const certs = process.argv.flatMap((arg, at) => (arg === '--android-cert' ? [process.argv[at + 1]] : []))
  serve({ port, rpId: flag('--rp-id', 'app.canary.farcooler.com'), androidCerts: certs })
  console.log(`local test setup on 127.0.0.1:${port}, store ${STORE}`)
}
