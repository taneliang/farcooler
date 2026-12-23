#!/usr/bin/env node
// A synced passkey vouches for runner pins (ov-1597), in two browser profiles
// sharing one credential.
//
//   node test/browser/walk-device.mjs dist --part pins [--dist dist]
//
// Profile A makes the passkey on an authenticator with PRF and enrolls a
// runner from a sealed reply (crates/web examples/ceremony_reply.rs, `own`:
// the person's own phone). At They Match the passkey signs a statement of the
// runner's host key, which the stub relay keeps. Profile B then holds the same
// credential with the backup flags a synced passkey carries, but no PRF, as a
// provider that syncs the key and not its PRF secret (Chromium's credential
// export leaves the PRF secret out, reports/ov-1589.md §1). Checked:
//
// - B, with A's sealed copy at the relay that it can't open, gets the runner
//   and A's pin from the statement with one touch, and makes no passkey;
// - B again, in a browser that prompts only inside a click (Safari), while the
//   runner is listed but never answers: Use a Passkey From Another Device dials
//   it, and Use Passkey then brings the runner back in its own click (ov-2036).
//   At /app the first click asks at once, with no dial;
// - A, with PRF, its site storage cleared and no sealed copy at the relay,
//   gets them back from the statement too, and the copy is made again;
// - A, opened at /app from its sealed copy with no statement at the relay,
//   says the phone app lacks its runner, and one touch saves it (ov-2022);
//   for a full account it says what to do in the app, with no second touch,
//   and with no runner here it names its own address to come back to;
// - a statement whose host key the relay swapped is refused, and so is one
//   the relay signed with a key of its own under A's credential id: nothing
//   is kept, and the screen says so.
//
// That two browsers' PRF outputs agree when a provider syncs it can't be
// played in Chromium (its export drops the secret); test/pins.test.ts checks
// that path with a software passkey.
//
// Serves dist/ (build.sh's output) through shell-server.ts at the build's app
// host, routed inside the browser, as passkey-keep-part.mjs does. Needs cargo
// for the sealed reply, as app-host.mjs does.

import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'
import { finish, flag, openChromium } from './journey.mjs'
import { throughTheDoors } from './walk-parts.mjs'

const dist = resolve(flag('--dist') ?? 'dist')

const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
const origin = `https://${HOST}`

const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-pins-'))
const bundled = join(scratch, 'shell-server.mjs')
await build({ entryPoints: ['test/browser/shell-server.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'error' })
const { shellHandler } = await import(pathToFileURL(bundled).href)

const read = path => {
  try {
    return readFileSync(join(dist, path))
  } catch {
    return null
  }
}

const reports = { csp: [], vaults: new Map(), pins: [] }
/// The account's devices, as `directory/me` lists them.
let listed = []
const handle = shellHandler(read, reports, { devices: () => listed })

async function serve(route) {
  const request = route.request()
  const method = request.method()
  const body = method === 'GET' || method === 'HEAD' ? undefined : (request.postDataBuffer() ?? undefined)
  const response = await handle(new Request(request.url(), { method, headers: request.headers(), body }))
  const headers = {}
  response.headers.forEach((value, key) => (headers[key] = value))
  let bytes = Buffer.from(await response.arrayBuffer())
  if (headers['content-encoding'] === 'br') {
    bytes = brotliDecompressSync(bytes)
    delete headers['content-encoding']
    delete headers['content-length']
  }
  await route.fulfill({ status: response.status, headers, body: bytes })
}

const b64url = bytes => Buffer.from(bytes).toString('base64url')
const sha256 = bytes => createHash('sha256').update(bytes).digest()

/// The runner the reply grants: its host key, as an enrollment pins it.
const HOST_KEY = `SHA256:${randomBytes(32).toString('base64').replace(/=+$/, '')}`
const ATTACKER_KEY = `SHA256:${randomBytes(32).toString('base64').replace(/=+$/, '')}`

/// The person's own phone's sealed reply to `offer`, made by the Rust core.
/// Not execFileSync: the build can take a minute, and this process also serves
/// the pages of the part beside this one.
async function ownReply(offer) {
  const { stdout } = await promisify(execFile)('cargo', ['run', '--quiet', '--manifest-path', '../../crates/web/Cargo.toml', '--example', 'ceremony_reply', '--', JSON.stringify(offer), HOST_KEY, 'owner', 'own'])
  return JSON.parse(stdout)
}

const failures = []
const errors = []
const browser = await openChromium()

/// A fresh browser profile whose authenticator holds `held` (A's credential,
/// as a provider synced it), with PRF or without.
async function profile({ held = null, prf }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.route(`${origin}/**`, serve)
  const page = await context.newPage()
  page.on('pageerror', e => errors.push(`page error: ${e.message}`))
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: prf },
  })
  if (held) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: { ...held, backupEligibility: true, backupState: true } })
  // Never detached: that takes the virtual authenticator with it.
  const credentials = async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials
  return { context, page, cdp, credentials }
}

const statusSays = (page, text, timeout = 60_000) =>
  page.waitForFunction(text => !document.getElementById('status')?.hidden && document.getElementById('status')?.textContent?.includes(text), text, { timeout })

/// The screen's one button goes on in this browser.
async function onlyContinues(page) {
  const buttons = await page.locator('#status button:visible').allTextContents()
  if (buttons.join() !== 'Continue in This Browser') throw new Error(`the buttons are ${JSON.stringify(buttons)}`)
}

/// Pictures for a design review, with `--shots DIR`.
async function shots(page, name) {
  const dir = flag('--shots')
  if (!dir) return
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await page.screenshot({ path: join(dir, `${name}-${width}-${colorScheme}.png`) })
    }
  }
  await page.emulateMedia({ colorScheme: null })
}

const device = page =>
  page.evaluate(async () => {
    const db = await new Promise(r => {
      const open = indexedDB.open('farcooler')
      open.onupgradeneeded = e => e.target.transaction.abort()
      open.onsuccess = e => r(e.target.result)
      open.onerror = () => r(null)
    })
    if (!db) return null
    const d = await new Promise(r => (db.transaction('device').objectStore('device').get('this').onsuccess = e => r(e.target.result)))
    db.close()
    if (!d) return null
    const b = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
    return { ...d, passkey: d.passkey ? { id: b(d.passkey.id), spki: b(d.passkey.spki) } : undefined }
  })

async function until(what, check, timeout = 30_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function step(name, run) {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (e) {
    failures.push(`${name}: ${e.message.split('\n')[0]}`)
    console.log(`FAIL ${name}`)
  }
}

/// A statement under A's credential id that the relay signed with its own
/// key, naming that key and the attacker's host key: shaped exactly as the
/// page makes one, assertion and all.
function relaySigned(credential) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const statement = JSON.stringify({
    v: 'farcooler-pin-v1',
    rp: HOST,
    account: 'acct-test',
    credential,
    spki: b64url(publicKey.export({ format: 'der', type: 'spki' })),
    issued: Date.now(),
    runners: [{ id: 'studio-id', label: 'studio', user: 'owner', host_key: ATTACKER_KEY, at: Date.now() }],
  })
  const auth = Buffer.concat([sha256(HOST), Buffer.from([0x01 | 0x08 | 0x10, 0, 0, 0, 9])])
  const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: b64url(sha256(statement)), origin, crossOrigin: false }))
  const signature = sign('sha256', Buffer.concat([auth, sha256(client)]), privateKey)
  return { id: b64url(sha256(statement)), credential, statement, authenticatorData: b64url(auth), clientDataJSON: b64url(client), signature: b64url(signature) }
}

try {
  let held = null
  let credential = null
  let enrolled = null
  /// A's public key, as its offer named it.
  let keyLine = null

  // 1. Profile A: a passkey with PRF, and an enrollment whose codes match.
  const A = await profile({ prf: true })
  await step('A makes its passkey and enrolls a runner, and the passkey vouches for its host key', async () => {
    await A.page.goto(origin)
    await statusSays(A.page, 'Make a passkey')
    await A.page.click('#status-action')
    await statusSays(A.page, 'Select Register This Browser')
    await A.page.click('#status-action')
    await throughTheDoors(A.page, 60_000)
    await A.page.waitForFunction(() => !document.getElementById('enroll')?.hidden && document.getElementById('offer-fingerprint')?.textContent?.includes('SHA256:'), null, { timeout: 60_000 })
    const offer = JSON.parse((await device(A.page)).offer)
    keyLine = offer.key_a
    const reply = await ownReply(offer)
    reports.ceremonyReply = reply
    await A.page.waitForSelector('#compare:not([hidden])', { timeout: 60_000 })
    const code = (await A.page.textContent('#compare-code')).replace(/\s/g, '')
    if (code !== reply.code) throw new Error(`the codes differ: ${code}, ${reply.code}`)
    if (reports.pins.length) throw new Error('a statement reached the relay before the codes were compared')
    await A.page.click('#compare-yes')
    // It goes on to connect at once (ov-2036); no runner answers here.
    await statusSays(A.page, 'studio')
    await until('the statement to reach the relay', () => reports.pins.length === 1)
    enrolled = await device(A.page)
    credential = enrolled.passkey.id
    const [record] = reports.pins
    const statement = JSON.parse(record.statement)
    if (record.credential !== credential || statement.credential !== credential) throw new Error('the statement names another passkey')
    if (statement.account !== 'acct-test' || statement.rp !== HOST) throw new Error(`the statement is for ${statement.account} at ${statement.rp}`)
    if (statement.runners.length !== 1 || statement.runners[0].host_key !== HOST_KEY) throw new Error(`the statement vouches for ${JSON.stringify(statement.runners)}`)
    if (statement.runners[0].at !== enrolled.pinnedAt?.[`${statement.runners[0].id} ${HOST_KEY}`]) throw new Error('the statement’s pin time isn’t the one the browser kept')
    // A's PRF gave its sealed copy too, which B won't be able to open.
    await until('A’s sealed copy', () => reports.vaults.has(credential))
    ;[held] = await A.credentials()
  })

  // 2. Profile B: the same credential, synced, without PRF.
  await step('B, with the synced passkey and no PRF, takes the runner and A’s pin from the statement', async () => {
    if (!held) throw new Error('no passkey from A')
    const B = await profile({ held, prf: false })
    await B.page.goto(origin)
    await statusSays(B.page, 'can’t tell whether this browser already has your passkey')
    await B.page.click('#status-cancel')
    await statusSays(B.page, 'Connect to studio')
    const kept = await device(B.page)
    if (kept.passkey?.id !== credential || kept.passkey?.spki !== enrolled.passkey.spki) throw new Error('B kept another passkey')
    if (kept.runners?.length !== 1 || kept.runners[0].host_key !== HOST_KEY) throw new Error(`B kept ${JSON.stringify(kept.runners)}`)
    if (kept.prfUv !== undefined) throw new Error('B used a PRF output it doesn’t have')
    if ((await B.credentials()).length !== 1) throw new Error('B made a passkey of its own')
    await B.context.close()
  })

  // 2b. The same, where a prompt outside a click is refused and the runner died
  // with its socket still listed: the relay opens a session nobody answers.
  await step('B, prompting only inside a click, gets the runner back while that runner never answers', async () => {
    if (!held) throw new Error('no passkey from A')
    const B = await profile({ held, prf: false })
    try {
      await B.page.addInitScript(() => {
        window.prompts = { allowed: 0, refused: 0 }
        const get = navigator.credentials.get.bind(navigator.credentials)
        navigator.credentials.get = options => {
          const inside = navigator.userActivation.isActive
          window.prompts[inside ? 'allowed' : 'refused']++
          return inside ? get(options) : Promise.reject(new DOMException('Not inside a click.', 'NotAllowedError'))
        }
      })
      if (!keyLine) throw new Error('A’s offer named no key')
      const keyAFingerprint = `SHA256:${createHash('sha256').update(Buffer.from(keyLine.split(/\s+/)[1], 'base64')).digest('base64').replace(/=+$/, '')}`
      listed = [{ id: 'b-device', state: 'active', keyA: keyLine, keyAFingerprint }]
      const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
      let opens = 0
      await B.context.route(`${origin}/api/relay/directory/me`, async route => {
        const response = await handle(new Request(route.request().url(), { method: 'POST' }))
        await route.fulfill(json({ ...(await response.json()), teams: [{ id: 'team-personal', personal: true, role: 'admin' }] }))
      })
      await B.context.route(`${origin}/api/relay/directory/teams/runners`, route => route.fulfill(json({ runners: [{ id: 'studio-row', name: 'studio', access: [{ user: 'acct-test' }] }] })))
      await B.context.route(`${origin}/api/relay/rtc/*`, async route => {
        if (route.request().url().endsWith('/open')) opens++
        const polling = route.request().url().endsWith('/poll')
        if (polling) await new Promise(r => setTimeout(r, 1_000))
        await route.fulfill(json(route.request().url().endsWith('/open') ? { session: `s${opens}`, ice_servers: { urls: ['turn:127.0.0.1:9?transport=udp'], username: 'walk', credential: 'walk' } } : polling ? { messages: [], cursor: 0 } : {})).catch(() => {})
      })
      const prompts = () => B.page.evaluate(() => window.prompts)
      await B.page.goto(origin)
      await statusSays(B.page, 'can’t tell whether this browser already has your passkey')
      await B.page.click('#status-cancel')
      await statusSays(B.page, 'couldn’t connect to your runner', 20_000).catch(async () => {
        throw new Error(`after ${opens} dials the page said “${(await B.page.textContent('#status')).replace(/\s+/g, ' ')}”, prompts ${JSON.stringify(await prompts())}`)
      })
      if (!opens) throw new Error('the runner was never dialed, so this proves nothing')
      const early = await prompts()
      if (early.allowed || early.refused) throw new Error(`the passkey was asked for with no click: ${JSON.stringify(early)}`)
      const dialed = opens
      await B.page.click('#status-action')
      await until('the runner to be kept', async () => (await device(B.page))?.runners?.length === 1, 5_000)
      const kept = await device(B.page)
      if (kept.runners[0].host_key !== HOST_KEY || kept.passkey?.id !== credential) throw new Error(`B kept ${JSON.stringify(kept.runners)}`)
      const asked = await prompts()
      if (asked.allowed !== 1 || asked.refused) throw new Error(`the second click asked ${JSON.stringify(asked)}`)
      console.log(`     dialed ${dialed}, then one prompt inside the second click`)
      // The same browser at /app, where the runners are saved before any is
      // opened (ov-2022): the first click asks, with no runner dialed.
      const cdp = await B.context.newCDPSession(B.page)
      await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
      await B.page.goto(`${origin}/app`)
      await statusSays(B.page, 'can’t tell whether this browser already has your passkey')
      const before = opens
      await B.page.click('#status-cancel')
      await statusSays(B.page, 'Your runners are ready for the app', 5_000)
      if (opens !== before) throw new Error(`/app dialed ${opens - before} times before it saved the runners`)
      const atApp = await prompts()
      if (atApp.allowed !== 1 || atApp.refused) throw new Error(`/app asked ${JSON.stringify(atApp)}`)
    } finally {
      listed = []
      await B.context.close()
    }
  })

  // 3. Profile A again, with PRF, after its storage was cleared and with no
  // sealed copy at the relay.
  await step('A, with PRF and no sealed copy, takes them from the statement and makes the copy again', async () => {
    reports.vaults.clear()
    const cdp = await A.context.newCDPSession(A.page)
    await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
    await A.page.reload()
    await statusSays(A.page, 'can’t tell whether this browser already has your passkey')
    await A.page.click('#status-cancel')
    await statusSays(A.page, 'Connect to studio')
    const kept = await device(A.page)
    if (kept.runners?.[0]?.host_key !== HOST_KEY) throw new Error(`A kept ${JSON.stringify(kept.runners)}`)
    await until('a sealed copy made again', () => reports.vaults.has(credential))
  })

  // Still 3. A browser whose runners come from the sealed copy, with no
  // statement for the phone app to read (src/client/for-app.ts, ov-2022).
  await step('A, at /app with a sealed copy and no statement, saves its runner for the phone app with one touch', async () => {
    reports.pins = []
    const cdp = await A.context.newCDPSession(A.page)
    await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
    await A.page.goto(`${origin}/app`)
    await statusSays(A.page, 'can’t tell whether this browser already has your passkey')
    await A.page.click('#status-cancel')
    await statusSays(A.page, 'Save your runners for the app')
    if (reports.pins.length) throw new Error('a statement was saved before its touch was asked for')
    reports.pinsFull = true
    await A.page.click('#status-action')
    await statusSays(A.page, 'Your runners weren’t saved')
    await onlyContinues(A.page)
    await shots(A.page, 'full')
    reports.pinsFull = false
    await A.page.goto(`${origin}/app`)
    await statusSays(A.page, 'Save your runners for the app')
    await A.page.click('#status-action')
    await statusSays(A.page, 'Your runners are ready for the app')
    const pins = reports.pins.flatMap(p => JSON.parse(p.statement).runners.map(r => r.host_key))
    if (pins.length !== 1 || pins[0] !== HOST_KEY) throw new Error(`the statement vouches for ${JSON.stringify(pins)}`)
    await onlyContinues(A.page)
    await shots(A.page, 'ready')
    await A.page.click('#status-action')
    // On to the runner: the click just made lets the page start connecting, so it says either "Connect to" or "Connecting to".
    await statusSays(A.page, 'to studio')
    if (new URL(A.page.url()).pathname !== '/') throw new Error(`left at ${A.page.url()}`)
  })
  await A.context.close()

  await step('/app in a browser with no passkey names its own address, and goes on in this browser', async () => {
    const { vaults, pins } = reports
    Object.assign(reports, { vaults: new Map(), pins: [] })
    const N = await profile({ prf: false })
    await N.page.goto(`${origin}/app`)
    await statusSays(N.page, `open ${HOST}/app again`)
    if (new URL(N.page.url()).pathname !== '/') throw new Error(`at ${N.page.url()}`)
    await onlyContinues(N.page)
    await shots(N.page, 'none')
    await N.page.click('#status-action')
    await statusSays(N.page, 'Make a passkey for this browser')
    await N.context.close()
    Object.assign(reports, { vaults, pins })
  })

  // 4. The relay forges a pin: the host key swapped inside A's statement.
  await step('a statement whose host key the relay swapped is refused, and nothing is kept', async () => {
    if (!held) throw new Error('no passkey from A')
    reports.vaults.clear()
    reports.pins = reports.pins.map(p => ({ ...p, statement: p.statement.replaceAll(HOST_KEY, ATTACKER_KEY) }))
    if (!reports.pins.some(p => p.statement.includes(ATTACKER_KEY))) throw new Error('nothing was swapped, so this proves nothing')
    const C = await profile({ held, prf: false })
    await C.page.goto(origin)
    await statusSays(C.page, 'can’t tell whether this browser already has your passkey')
    await C.page.click('#status-cancel')
    await statusSays(C.page, 'couldn’t confirm that your passkey saved those runners')
    const kept = await device(C.page)
    if (kept?.runners?.length || kept?.passkey) throw new Error(`a forged pin was kept: ${JSON.stringify(kept.runners)}`)
    await C.context.close()
  })

  // 5. The relay signs a statement of its own under A's credential id.
  await step('a statement the relay signed with its own key is refused, and nothing is kept', async () => {
    if (!held) throw new Error('no passkey from A')
    reports.pins = [relaySigned(credential)]
    const D = await profile({ held, prf: false })
    await D.page.goto(origin)
    await statusSays(D.page, 'can’t tell whether this browser already has your passkey')
    await D.page.click('#status-cancel')
    await statusSays(D.page, 'couldn’t confirm that your passkey saved those runners')
    const kept = await device(D.page)
    if (kept?.runners?.length || kept?.passkey) throw new Error(`a swapped pin was kept: ${JSON.stringify(kept.runners)}`)
    await D.context.close()
  })
} finally {
  await browser.close()
  rmSync(scratch, { recursive: true, force: true })
}

for (const e of errors) failures.push(e)
if (reports.csp.length) failures.push(`CSP reports: ${reports.csp.join(' ')}`)
finish(failures)
