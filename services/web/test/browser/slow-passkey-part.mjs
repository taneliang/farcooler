// A passkey that takes longer than the runner's SSH server waits (ov-1900), in
// Chromium, WebKit and Firefox, against a real sshd whose LoginGraceTime is a
// few seconds.
//
//   node test/browser/walk-reconnect.mjs engines --part slow-passkey --fake-daemon BINARY
//        [--dist dist] [--engines chromium,webkit,firefox]
//
// The passkey signs data of the SSH login it is for, so an answer that comes
// after sshd hung up is worth nothing. The page must dial again and ask again,
// rather than say it never got the passkey. Two ways there:
//
//   late       the person unlocks their passkey manager, and it answers late
//   dismissed  the prompt is closed late, and Use Passkey is clicked after it
//
// And one that fails every prompt asking for PRF (ov-1903): the page shows the
// browser's own error, and Use Passkey asks without it.
//
// The prompt is `softPasskey` with `needsClick`, the strictest rule a WebKit
// has had: no prompt without a click in the last 5 s.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'

import { build } from 'esbuild'

import { fileFlag, finish, flag } from './journey.mjs'
import { startRtc } from './rtc-stub.mjs'
import { alone, enroll, launch, passkeyParts, removeScratch, router, scratchSshd, softPasskey, statusSays } from './walk-parts.mjs'

/// sshd adds up to 4 s of its own to this.
const GRACE_S = 2
const LATE_MS = 9_000

const dist = resolve(flag('--dist') ?? 'dist')
const fakeDaemon = fileFlag('--fake-daemon')
const engines = (flag('--engines') ?? 'chromium,webkit,firefox').split(',').filter(e => e && e !== 'none')
const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
const origin = `https://${HOST}`

const scratch = mkdtempSync(join(tmpdir(), 'fc-slow-'))
const bundled = join(scratch, 'shell-server.mjs')
await build({ entryPoints: ['test/browser/shell-server.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'error' })
const { shellHandler } = await import(pathToFileURL(bundled).href)
const handle = shellHandler(path => (existsSync(join(dist, path)) ? readFileSync(join(dist, path)) : null), { csp: [] })
const me = execFileSync('/usr/bin/id', ['-un']).toString().trim()
const sshd = await scratchSshd(scratch, fakeDaemon, [`LoginGraceTime ${GRACE_S}`])
// Firefox refuses the stand-in's own port for this.
const rtc = await startRtc({ ice: { browser: () => ['stun:127.0.0.1:3478'], runner: () => [] } })
await rtc.runner('studio', sshd.port)

const failures = []
const said = page => page.evaluate(() => `${document.getElementById('status')?.hidden ? document.querySelector('.page')?.dataset.screen : document.getElementById('status')?.innerText}`.replace(/\s+/g, ' ').trim())
const working = page => page.waitForSelector('.page[data-screen="work"]', { timeout: 30_000 })

async function connectSlowly(context, name, hold, then) {
  const page = await context.newPage()
  page.on('pageerror', e => failures.push(`${name}: page error: ${e.message}`))
  await page.goto(origin)
  await statusSays(page, 'Connect to')
  await page.evaluate(hold => hold ? (globalThis.__holds = [hold]) : (globalThis.__tripsOnPrf = true), hold)
  await page.click('#status-action')
  try {
    await then(page)
    await working(page)
    const touches = await page.evaluate(() => globalThis.__touches)
    console.log(`${name}: connected; the passkey answered ${touches} times`)
  } catch {
    failures.push(`${name}: the page never connected; it says "${await said(page)}"`)
    console.error(failures.at(-1))
  }
  await page.close()
}

try {
  for (const engine of engines) {
    const browser = await launch(engine, scratch)
    try {
      const context = await browser.newContext()
      // Each case is a slow prompt after the Connect click, so each page starts with no last place: with one it
      // would reopen studio and ask with no click (ov-1930), which tabs-part.mjs walks.
      await context.addInitScript(() => localStorage.removeItem('fc-last-place'))
      await context.route(`${origin}/**`, router(request => rtc.fetch(request, handle), brotliDecompressSync))
      await context.addInitScript(softPasskey, { ...(await passkeyParts()), origin, rpId: HOST, needsClick: engine === 'webkit' })
      const page = await context.newPage()
      await page.goto(origin)
      await enroll(page, { sshd, rtc, me })

      await page.close()

      // WebKit's click is too old by then for a prompt by itself.
      await connectSlowly(context, `${engine} late`, { ms: LATE_MS }, engine === 'webkit' ? useWhenAsked : () => {})
      // Its login can outlive the page (ov-1898), and a page that joined it would ask nothing: the next
      // signs in alone. Chromium's always does, and Firefox's did once on a loaded host (ov-1984).
      await context.addInitScript(() => void (window.name = 'alone'))
      await context.addInitScript(alone)
      await connectSlowly(context, `${engine} dismissed`, { ms: LATE_MS, dismiss: true }, useWhenAsked)
      // What the last one left out of its prompt is kept for a week.
      const clear = await context.newPage()
      await clear.goto(origin)
      await clear.evaluate(() => localStorage.removeItem('fc-passkey-ask'))
      await clear.close()
      await connectSlowly(context, `${engine} trips on PRF`, null, async page => {
        await statusSays(page, 'Select Use Passkey')
        const details = await page.locator('#status .passkey-details').innerText()
        console.log(`${engine} trips on PRF: ${details.replace(/\s+/g, ' ')}`)
        if (!/NotAllowedError: \(no message\) \[.*PRF/.test(details)) failures.push(`${engine}: Details says "${details}"`)
        await page.click('#status-action')
      })
    } finally {
      await browser.close()
    }
  }
} finally {
  sshd.stop()
  await rtc.close()
  removeScratch(scratch)
}
finish(failures)

/// Use Passkey, when the page asks for a click.
async function useWhenAsked(page) {
  await statusSays(page, 'Select Use Passkey')
  await page.click('#status-action')
}
