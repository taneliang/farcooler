// What the walks that run in all three engines share (sleep-part.mjs and
// paths-part.mjs): a passkey every engine can sign with, a real sshd in front of
// crates/web's fake daemon, and how each engine is launched.

import { execFileSync, spawnSync } from 'node:child_process'
import { webcrypto } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'

import { chromium, firefox, webkit } from 'playwright-core'

export const ENGINES = { chromium, webkit, firefox }

/// Whether a `pageerror` is WebKit's own console line for a data channel send
/// that failed under it (ov-1630), and not anything the page threw.
///
/// WebKit's `send` throws only while the channel's `readyState` isn't `open`.
/// A channel whose transport has just gone (the far end closed it, or ICE
/// gave up) is still `open` to the page until a queued task says otherwise.
/// A send in that gap returns normally: WebKit drops the bytes and logs
/// "Error sending binary data through RTCDataChannel." to the console
/// (WebCore's RTCDataChannel.cpp), and Playwright's WebKit reports that
/// console line as a page error. Its `name` is empty. A thrown exception carries one:
/// `InvalidStateError`, `OperationError` or `Error`. No check the page could
/// make first would have caught it (the readyState it reads is the stale
/// one), and the bytes were bound for a link that was ending. A walk still
/// proves the bytes it needs arrived.
export function webkitDroppedSend(engine, error) {
  return engine === 'webkit' && !error.name && error.message === 'Error sending binary data through RTCDataChannel.'
}

/// Launch `engine`. On macOS, Playwright's Firefox finds its application
/// support folder through CoreFoundation, which reads CFFIXED_USER_HOME and
/// not HOME; without it, it exits with "Could not find profile folder". The
/// folder is in the walk's scratch directory, never the person's own.
export function launch(engine, scratch, options = {}) {
  const extra = {}
  if (engine === 'chromium') extra.executablePath = process.env.CHROME_PATH
  // The walks' TURN server is on loopback, which Firefox won't use unasked.
  if (engine === 'firefox') extra.firefoxUserPrefs = { 'media.peerconnection.ice.loopback': true }
  if (engine === 'firefox' && process.platform === 'darwin') {
    const home = join(scratch, 'firefox-home')
    mkdirSync(home, { recursive: true })
    extra.env = { ...process.env, CFFIXED_USER_HOME: home }
  }
  return ENGINES[engine].launch({ ...extra, ...options })
}

/// A real sshd on a loopback port, whose forced command for the enrolled key
/// is the fake daemon. Stopped by its pid.
export async function scratchSshd(scratch, fakeDaemon, settings = []) {
  const dir = join(scratch, 'sshd')
  mkdirSync(dir)
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'host', '-f', join(dir, 'host')])
  const hostKey = execFileSync('/usr/bin/ssh-keygen', ['-lf', join(dir, 'host.pub')]).toString().split(' ')[1]
  const port = await new Promise(done => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => done(port))
    })
  })
  const keys = join(dir, 'authorized_keys')
  const pidFile = join(dir, 'sshd.pid')
  const typedLog = join(dir, 'typed')
  writeFileSync(keys, '')
  const config = join(dir, 'sshd_config')
  const lines = [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${join(dir, 'host')}`, `AuthorizedKeysFile ${keys}`, `PidFile ${pidFile}`, 'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'MaxSessions 10', 'LogLevel DEBUG1', ...settings]
  // OpenSSH 9.8 and later refuse an address for a while once its logins run
  // past LoginGraceTime (PerSourcePenalties: 10 s for each, enforced once 15 s
  // have built up). Every login here comes from 127.0.0.1, and a walk that
  // outlasts a short LoginGraceTime on purpose (slow-passkey-part.mjs) does so
  // two or three times in 20 s: refused, its next dial ends in
  // `handshake_failed` (ov-1984). An older sshd doesn't know the word, and
  // has no penalties to turn off.
  writeFileSync(config, [...lines, 'PerSourcePenalties no', ''].join('\n'))
  if (spawnSync('/usr/sbin/sshd', ['-t', '-f', config]).status !== 0) writeFileSync(config, [...lines, ''].join('\n'))
  const started = spawnSync('/usr/sbin/sshd', ['-f', config, '-E', join(dir, 'sshd.log')])
  if (started.status !== 0) throw new Error(`sshd did not start: ${started.stderr}`)
  let pid = 0
  for (let i = 0; i < 200 && !pid; i++) {
    pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) || 0 : 0
    if (!pid) await new Promise(r => setTimeout(r, 50))
  }
  if (!pid) throw new Error('sshd wrote no pid')
  return {
    dir,
    port,
    pid,
    hostKey,
    /// The Key A line an enrollment has the daemon write.
    enroll: keyA => writeFileSync(keys, `restrict,command="cd '${dir}' && '${fakeDaemon}' typed" ${keyA}\n`),
    /// What the fake daemon was typed.
    typed: () =>
      (existsSync(typedLog) ? readFileSync(typedLog, 'utf8') : '')
        .split('\n')
        .filter(Boolean)
        .map(hex => Buffer.from(hex, 'hex').toString())
        .join(''),
    stop: () => spawnSync('/bin/kill', [String(pid)]),
  }
}

/// One P-256 key for every engine's software passkey.
export async function passkeyParts() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
  return {
    spki: Array.from(Buffer.from(await webcrypto.subtle.exportKey('spki', pair.publicKey))),
    pkcs8: Array.from(Buffer.from(await webcrypto.subtle.exportKey('pkcs8', pair.privateKey))),
    id: Array.from(webcrypto.getRandomValues(new Uint8Array(16))),
  }
}

/// The shell server's answer, put into a routed request.
export function router(handle, brotliDecompressSync) {
  return async route => {
    const request = route.request()
    const method = request.method()
    const body = method === 'GET' || method === 'HEAD' ? undefined : (request.postDataBuffer() ?? undefined)
    const response = await handle(new Request(request.url(), { method, headers: request.headers(), body }))
    const headers = {}
    response.headers.forEach((value, key) => (headers[key] = value))
    let bytes = Buffer.from(await response.arrayBuffer())
    // A fulfilled body is never decoded, so the Worker's brotli is undone here.
    if (headers['content-encoding'] === 'br') {
      bytes = brotliDecompressSync(bytes)
      delete headers['content-encoding']
      delete headers['content-length']
    }
    await route.fulfill({ status: response.status, headers, body: bytes })
  }
}

/// The IndexedDB device the page keeps.
export const device = page =>
  page.evaluate(async () => {
    const db = await new Promise(r => (indexedDB.open('farcooler').onsuccess = e => r(e.target.result)))
    const d = await new Promise(r => (db.transaction('device').objectStore('device').get('this').onsuccess = e => r(e.target.result)))
    db.close()
    return d
  })
export const edit = (page, change) =>
  page.evaluate(async change => {
    const db = await new Promise(r => (indexedDB.open('farcooler').onsuccess = e => r(e.target.result)))
    const store = () => db.transaction('device', 'readwrite').objectStore('device')
    const d = await new Promise(r => (store().get('this').onsuccess = e => r(e.target.result)))
    Object.assign(d, change)
    await new Promise(r => (store().put(d, 'this').onsuccess = r))
    db.close()
  }, change)

// The ceiling on waiting for a screen while connecting. A passing run does not
// spend it: it only decides how long a screen that never comes takes to fail.
// Measured Nov 28, 2026 (ov-1530, M-series Mac, load 6 to 8, three runs of
// CI's sleep check): the slowest of 63 such waits took 785 ms, and a whole run
// 134 to 138 s. CI's step took 139 to 143 s on Linux in six green runs (its
// waits were not timed one by one). Those runs predate the data channel
// (ov-1536). 30 s leaves room for a loaded machine.
// It was 90 s from the sleep check's first commit, with no reason given. A run
// that ends in this timeout is waiting for a screen the page no longer shows, as
// when Add Runner became a new browser's first screen (ov-1523).
export const SCREEN_WITHIN_MS = 30_000

export const statusSays = (page, text, timeout = SCREEN_WITHIN_MS) =>
  page.waitForFunction(t => !document.getElementById('status')?.hidden && document.getElementById('status')?.textContent?.includes(t), text, { timeout })

/// Wait for a page that loads to be at work, pressing Connect if it asks: one
/// on a login this browser still has goes straight in (ov-1898). Answers
/// whether it asked.
export async function connectIfAsked(page, timeout = SCREEN_WITHIN_MS) {
  const at = await page.waitForFunction(() => {
    if (document.querySelector('.page[data-screen="work"]')) return 'work'
    const status = document.getElementById('status')
    return status && !status.hidden && !document.getElementById('status-action').hidden && status.textContent.includes('Connect to') && 'asks'
  }, null, { timeout })
  const asked = (await at.jsonValue()) === 'asks'
  if (asked) await page.click('#status-action')
  return asked
}

/// From whichever door a browser with no runner to open is at, on to the screen
/// that waits for another device (ov-1490, ov-1907): a runner's own, then Show
/// QR Code, or, on an account with none, Approve From Another Device.
export async function throughTheDoors(page, timeout = SCREEN_WITHIN_MS) {
  await page.waitForSelector('#enroll:not([hidden]), #runners:not([hidden]), #door:not([hidden])', { timeout })
  if (await page.locator('#runners:not([hidden])').count()) {
    // With the directory unread there's no runner to pick: Add a New Runner.
    const row = page.locator('#runners li button')
    await ((await row.count()) ? row.first() : page.locator('#runners-add-new')).click()
    await page.waitForSelector('#door:not([hidden])', { timeout })
  }
  if (await page.locator('#door:not([hidden])').count()) await page.locator('#door-show-code:visible, #join-from-device:visible').first().click()
}

/// Load `page` from now on as a browser that keeps no worker across a reload,
/// as Safari and Firefox don't: every load signs in for itself. `alone` in its
/// init script (below) reads the name, which a reload keeps.
export const signsInAlone = (page, on = true) => page.evaluate(name => void (window.name = name), on ? 'alone' : '')

/// The init script behind `signsInAlone`.
export function alone() {
  if (window.name === 'alone') delete globalThis.SharedWorker
}

/// Register This Browser, from the page that says what it asks for: the
/// passkey is asked only from its button (ov-1616).
export async function registerBrowser(page, timeout = SCREEN_WITHIN_MS) {
  await statusSays(page, 'Select Register This Browser', timeout)
  await page.click('#status-action')
}

/// From a browser with nothing kept to one that holds `studio`: make the
/// passkey, take the offer its screen shows, enroll that key on the sshd and
/// the relay, and write the runner into the device as a taken reply would.
export async function enroll(page, { sshd, rtc, me }) {
  await statusSays(page, 'Make a passkey')
  await page.click('#status-action')
  await registerBrowser(page)
  // A new browser opens on a door (ov-1490, ov-1907). The offer this check enrolls
  // comes from the screen that waits for another device.
  await throughTheDoors(page)
  await page.waitForFunction(() => !document.getElementById('enroll')?.hidden && document.getElementById('offer-fingerprint')?.textContent?.includes('SHA256:'), null, { timeout: SCREEN_WITHIN_MS })
  const offer = JSON.parse((await device(page)).offer)
  sshd.enroll(offer.key_a)
  rtc.trust(offer.key_a)
  await edit(page, { runners: [{ id: 'r1', label: 'studio', user: me, host_key: sshd.hostKey, token: 'test', why: '' }] })
  await page.reload()
}

/// `navigator.credentials` made of that key. Counts each sign-in in `__touches`.
///
/// `needsClick` makes it Safari's (ov-1653): a sign-in with no click or key
/// press in the last 5 s is refused `NotAllowedError`, as Safari refuses a
/// passkey prompt outside a user gesture, and counted in `__refused`. Any
/// other engine's own authenticator can't be told to, so a walk that must not
/// lean on a sign-in nobody clicked for says this.
///
/// `__holds`, set on the page, is how the next prompts go (ov-1900): each is
/// answered after `ms`, or then dismissed.
///
/// `__tripsOnPrf`, set on the page, makes it a passkey manager that fails each
/// prompt asking for PRF, a moment after the person picks the passkey (ov-1903).
export function softPasskey({ spki, pkcs8, id, origin, rpId, needsClick = false, verifies = false }) {
  const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  globalThis.__touches = 0
  globalThis.__refused = 0
  let gestureAt = -Infinity
  const gesture = e => e.isTrusted && (gestureAt = performance.now())
  for (const type of ['click', 'keydown', 'pointerup']) addEventListener(type, gesture, true)
  let key
  const privateKey = async () => (key ??= await crypto.subtle.importKey('pkcs8', new Uint8Array(pkcs8), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']))
  const der = raw => {
    const int = part => {
      let i = 0
      while (i < part.length - 1 && part[i] === 0) i++
      let v = Array.from(part.slice(i))
      if (v[0] & 0x80) v = [0, ...v]
      return [2, v.length, ...v]
    }
    const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))]
    return new Uint8Array([0x30, body.length, ...body])
  }
  // Playwright's Linux WebKit is built without WebAuthn: no
  // CredentialsContainer, and a PublicKeyCredential that isn't a constructor,
  // so the page says it can't use passkeys (ov-1553). Safari and Playwright's
  // macOS WebKit have both. This stands in for the authenticator anyway, so it
  // stands in for the interface too, and says so in `__noWebAuthn`.
  if (typeof PublicKeyCredential !== 'function') {
    globalThis.__noWebAuthn = true
    Object.defineProperty(globalThis, 'PublicKeyCredential', { configurable: true, writable: true, value: function PublicKeyCredential() {} })
  }
  Object.defineProperty(navigator, 'credentials', {
    configurable: true,
    value: {
      create: async () => ({
        rawId: new Uint8Array(id).buffer,
        response: { getPublicKey: () => new Uint8Array(spki).buffer, getPublicKeyAlgorithm: () => -7 },
      }),
      get: async options => {
        if (needsClick && performance.now() - gestureAt > 5000) {
          globalThis.__refused++
          throw new DOMException('The request is not allowed without a user gesture.', 'NotAllowedError')
        }
        const held = globalThis.__holds?.shift()
        if (held) await new Promise(done => setTimeout(done, held.ms))
        if (held?.dismiss) throw new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError')
        if (globalThis.__tripsOnPrf && options.publicKey.extensions?.prf) {
          await new Promise(done => setTimeout(done, 200))
          throw new DOMException('', 'NotAllowedError')
        }
        globalThis.__touches++
        const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId)))
        const authenticatorData = new Uint8Array(37)
        authenticatorData.set(rpHash)
        // User present; with `verifies`, verified too, as a face or fingerprint is.
        authenticatorData[32] = verifies ? 0x05 : 0x01
        authenticatorData[36] = globalThis.__touches & 0xff
        const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: b64url(options.publicKey.challenge), origin, crossOrigin: false }))
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataJSON))
        const signed = new Uint8Array([...authenticatorData, ...hash])
        const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await privateKey(), signed))
        return {
          rawId: new Uint8Array(id).buffer,
          response: { authenticatorData: authenticatorData.buffer, clientDataJSON: clientDataJSON.buffer, signature: der(raw).buffer },
        }
      },
    },
  })
}

/// Remove a walk's scratch directory. An engine may still be writing its
/// profile as it exits, and a leftover in the temporary directory is not a
/// failed walk.
export function removeScratch(path) {
  try {
    // The home Firefox fills on macOS has the system's folders in it, each
    // with an access rule against deleting it.
    if (process.platform === 'darwin') spawnSync('/bin/chmod', ['-RN', path])
    rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  } catch (e) {
    console.warn(`left ${path} behind: ${e.code ?? e.message}`)
  }
}
