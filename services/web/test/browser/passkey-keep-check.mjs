#!/usr/bin/env node
// Make Passkey never replaces a passkey the browser already holds for the
// account without saying so and asking first (ov-1596).
//
//   node test/browser/passkey-keep-check.mjs [--dist dist]
//
// A passkey made under the same RP ID and user handle as one the
// authenticator holds replaces it (CTAP2). With a synced passkey that breaks
// every other browser using it, and every runner line enrolled for it. Here a
// virtual authenticator holds such a passkey, as a second browser holds a
// synced copy whose PRF secret didn't sync (reports/ov-1589.md §2):
//
// - with a sealed copy the passkey can't open: Make a New Passkey names the
//   copy's credential in excludeCredentials, the browser refuses, and the page
//   offers the existing passkey. The old credential is still held, which is
//   the check that fails without the fix. Replacing it takes Replace Passkey,
//   then Replace Passkey again on a screen that says what it breaks;
// - with no copy, but a passkey device on the account: the screen says a new
//   passkey replaces it before the person chooses one;
// - a new account's first browser sees no such warning.
//
// Serves dist/ (build.sh's output) through shell-server.ts at the build's app
// host, routed inside the browser, as csp-check.mjs does.

import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const args = process.argv.slice(2)
const at = args.indexOf('--dist')
const dist = resolve(at >= 0 ? args[at + 1] : 'dist')

const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
const origin = `https://${HOST}`

const scratch = mkdtempSync(join(tmpdir(), 'fc-passkey-keep-'))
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

/// The stub relay's state for the scenario running.
let devices = []
const reports = { csp: [], vaults: new Map() }
const handle = shellHandler(read, { TURN_HOSTS: '' }, reports, { devices: () => devices })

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

/// The page's user handle for the stub's account (device.ts `userHandle`).
const handleBytes = createHash('sha256').update('farcooler-web passkey acct-test').digest().subarray(0, 32)

/// A passkey for this account, as another browser made it and the provider
/// synced it here: a resident ES256 key under the account's user handle.
function syncedPasskey() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return {
    credentialId: randomBytes(16).toString('base64'),
    isResidentCredential: true,
    rpId: HOST,
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    userHandle: handleBytes.toString('base64'),
    signCount: 1,
  }
}

const b64url = base64 => base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/// The other browser's directory row: a certified web passkey.
const passkeyDevice = { id: 'dev-other', label: 'Chrome on Mac', keyA: 'sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNh other', keyAFingerprint: 'SHA256:other', state: 'certified' }

const failures = []
const errors = []
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

/// A fresh browser whose authenticator (no PRF, as a provider that syncs the
/// key but not its PRF secret) holds `held`.
async function browserHolding(held) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.route(`${origin}/**`, serve)
  const page = await context.newPage()
  page.on('pageerror', e => errors.push(`page error: ${e.message}`))
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
  if (held) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: held })
  // Never detached: that takes the virtual authenticator with it.
  const credentials = async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials
  return { context, page, credentials }
}

const statusSays = (page, text, timeout = 60_000) =>
  page.waitForFunction(text => !document.getElementById('status')?.hidden && document.getElementById('status')?.textContent?.includes(text), text, { timeout })
const titleIsNot = (page, text, timeout = 60_000) =>
  page.waitForFunction(text => { const t = document.getElementById('status-title')?.textContent; return !!t && t !== text }, text, { timeout })
const label = (page, id) => page.locator(`#${id}`).textContent()

async function step(name, run) {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (e) {
    failures.push(`${name}: ${e.message.split('\n')[0]}`)
    console.log(`FAIL ${name}`)
  }
}

try {
  // 1. A synced passkey with a sealed copy this browser can't open.
  {
    const old = syncedPasskey()
    devices = [passkeyDevice]
    reports.vaults = new Map([[b64url(old.credentialId), { credential: b64url(old.credentialId), uv: false, sealed: 'AAAA' }]])
    const { context, page, credentials } = await browserHolding(old)
    const holdsOld = async () => (await credentials()).some(c => c.credentialId === old.credentialId)
    await page.goto(origin)

    await step('a browser holding the passkey is offered it first', async () => {
      await statusSays(page, 'Reconnect with your passkey')
      if ((await label(page, 'status-cancel')) !== 'Make a New Passkey') throw new Error('no Make a New Passkey')
    })
    await step('Make Passkey keeps the passkey the browser holds', async () => {
      await page.click('#status-cancel')
      await statusSays(page, 'Make a passkey for this browser')
      await page.click('#status-action')
      await titleIsNot(page, 'Make a passkey for this browser')
      const held = await credentials()
      if (!(await holdsOld())) throw new Error(`the old passkey is gone: the authenticator holds ${held.length} other credential(s)`)
      if (held.length !== 1) throw new Error(`the authenticator holds ${held.length} credentials`)
    })
    await step('the refusal offers the existing passkey, in plain words', async () => {
      await statusSays(page, 'This browser already has your passkey')
      await statusSays(page, 'your other browsers keep working')
      if ((await label(page, 'status-action')) !== 'Use Passkey') throw new Error(`the action is ${await label(page, 'status-action')}`)
    })
    await step('replacing it asks first, and Cancel keeps it', async () => {
      if ((await label(page, 'status-cancel')) !== 'Replace Passkey') throw new Error(`the other button is ${await label(page, 'status-cancel')}`)
      await page.click('#status-cancel')
      await statusSays(page, 'Replace your passkey?')
      await statusSays(page, 'stop connecting to your runners')
      await page.click('#status-cancel')
      await statusSays(page, 'This browser already has your passkey')
      if (!(await holdsOld())) throw new Error('the old passkey is gone')
    })
    await step('Use Passkey tries the sealed copy, and nothing is replaced', async () => {
      await page.click('#status-action')
      await statusSays(page, 'can’t unlock saved runners')
      if (!(await holdsOld())) throw new Error('the old passkey is gone')
    })
    await step('a confirmed Replace Passkey replaces it', async () => {
      await page.click('#status-cancel')
      await statusSays(page, 'Make a passkey for this browser')
      await page.click('#status-action')
      await statusSays(page, 'This browser already has your passkey')
      await page.click('#status-cancel')
      await statusSays(page, 'Replace your passkey?')
      await page.click('#status-action')
      await titleIsNot(page, 'Replace your passkey?')
      const held = await credentials()
      if (await holdsOld()) throw new Error('the old passkey is still held')
      if (held.length !== 1) throw new Error(`the authenticator holds ${held.length} credentials`)
    })
    await context.close()
  }

  // 2. No sealed copy, but the account has a passkey device: the page can't
  // name the passkey, so it says what a new one replaces before it is chosen.
  {
    devices = [passkeyDevice, { ...passkeyDevice, id: 'dev-gone', state: 'revoked' }]
    reports.vaults = new Map()
    const { context, page } = await browserHolding(syncedPasskey())
    await page.goto(origin)
    await step('with no copy, the screen says a new passkey replaces the account’s', async () => {
      await statusSays(page, 'Make a passkey for this browser')
      await statusSays(page, 'Your account already has a Far Cooler passkey')
      if ((await label(page, 'status-action')) !== 'Make New Passkey') throw new Error(`the action is ${await label(page, 'status-action')}`)
    })
    await context.close()
  }

  // 3. A new account's first browser: no passkey to replace, no warning.
  {
    devices = [{ ...passkeyDevice, state: 'revoked' }, { ...passkeyDevice, id: 'dev-mac', keyA: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5 mac' }]
    reports.vaults = new Map()
    const { context, page, credentials } = await browserHolding(null)
    await page.goto(origin)
    await step('a first browser makes its passkey without a warning', async () => {
      await statusSays(page, 'Make a passkey for this browser')
      const text = await page.locator('#status-detail').textContent()
      if (text.includes('already has')) throw new Error('it warns of a passkey the account doesn’t have')
      if ((await label(page, 'status-action')) !== 'Make Passkey') throw new Error(`the action is ${await label(page, 'status-action')}`)
      await page.click('#status-action')
      await titleIsNot(page, 'Make a passkey for this browser')
      if ((await credentials()).length !== 1) throw new Error('no passkey made')
    })
    await context.close()
  }
} finally {
  await browser.close()
  rmSync(scratch, { recursive: true, force: true })
}

for (const e of errors) failures.push(e)
if (reports.csp.length) failures.push(`CSP reports: ${reports.csp.join(' ')}`)
if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n${failures.map(f => `- ${f}`).join('\n')}`)
  process.exit(1)
}
console.log('\npasskey-keep-check: every step passed')
