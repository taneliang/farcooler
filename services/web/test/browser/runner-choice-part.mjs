#!/usr/bin/env node
// The connect screen when the remembered runner is dead (ov-1873), in the
// built page at a phone's and a laptop's width:
//
// - Cosmo, the runner the page opens on, is off the relay; `carson` answers;
//   `attic-mini` holds its socket at the relay and never answers, as a runner
//   that died without closing it does; `garage-pi` is in the account and not
//   set up in this browser;
// - the page says Cosmo can't be connected to, lists them all with whether
//   each answers, asks for no passkey, and spills nothing sideways;
// - carson's Connect goes to carson, though the address named Cosmo, and with
//   --fake-daemon it signs in there through a real sshd;
// - when Cosmo answers, the page is Connect to Cosmo, with the same list;
// - when connecting fails after all, the others are offered there too.
//
//   ./build.sh --channel canary --build dev
//   node test/browser/walk-join.mjs daemon --part runner-choice [--fake-daemon BINARY] [--shots DIR] [--before]
//
// --before only opens the page and takes its picture, for a build from before
// the list.

import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'
import { WebSocket } from 'ws'

import { fileFlag, finish, flag, has, shots as shotsDir } from './journey.mjs'
import { startRtc } from './rtc-stub.mjs'
import { device, edit, launch, passkeyParts, registerBrowser, removeScratch, router, scratchSshd, softPasskey, statusSays, throughTheDoors } from './walk-parts.mjs'

const before = has('--before')
const shots = shotsDir()
const fakeDaemon = fileFlag('--fake-daemon')

const dist = resolve(flag('--dist') ?? 'dist')
const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
const origin = `https://${HOST}`
const scratch = mkdtempSync(join(tmpdir(), 'fc-choice-'))
const bundled = join(scratch, 'shell-server.mjs')
await build({ entryPoints: ['test/browser/shell-server.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'error' })
const { shellHandler } = await import(pathToFileURL(bundled).href)

const problems = []
const check = (ok, what) => {
  if (!ok) problems.push(what)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
}

const sshd = await scratchSshd(scratch, fakeDaemon)
// With no sshd, a port that closes whatever connects.
const closed = createServer(socket => socket.destroy()).listen(0, '127.0.0.1')
await new Promise(done => closed.once('listening', done))
const port = sshd?.port ?? closed.address().port

const rtc = await startRtc()
await rtc.runner('Cosmo', port, { standIn: false })
await rtc.runner('carson', port)
const hung = await rtc.runner('attic-mini', port, { standIn: false })
const silent = new WebSocket(`${rtc.url.replace('http', 'ws')}/v1/rtc/runner`, { headers: { authorization: `Bearer ${hung.token}` } })
await new Promise((done, fail) => silent.once('open', done).once('error', fail))

const browser = await launch('chromium', scratch)
try {
  for (const size of [
    { name: 'phone', viewport: { width: 390, height: 844 }, phone: true },
    { name: 'laptop', viewport: { width: 1280, height: 800 }, phone: false },
  ]) {
    const handle = shellHandler(path => { try { return readFileSync(join(dist, path)) } catch { return null } }, { csp: [] })
    const me = process.env.USER ?? 'me'
    const relay = request => rtc.fetch(request, async r => {
      if (new URL(r.url).pathname !== '/api/relay/directory/teams/runners') return handle(r)
      return Response.json({ runners: [{ id: 'dir-garage-pi', name: 'garage-pi', lastSeenAt: Date.now() - 3 * 86_400_000, access: [{ user: 'acct-test' }] }] })
    })
    const context = await browser.newContext({ viewport: size.viewport, deviceScaleFactor: 2, isMobile: size.phone, hasTouch: size.phone, colorScheme: 'light' })
    await context.route(`${origin}/**`, router(relay, brotliDecompressSync))
    await context.addInitScript(softPasskey, { ...(await passkeyParts()), origin, rpId: HOST })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const says = text => statusSays(page, text)
    const shot = async name => {
      const over = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.g-shell, .page, .page-body')].map(e => e.scrollWidth - e.clientWidth))
      check(over.every(n => n <= 0), `${size.name}: ${name} fits the page (${over})`)
      if (shots) await page.screenshot({ path: join(shots, `${name}-${size.name}.png`) })
    }
    const answers = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#runner-choice-list li')].map(li => [li.querySelector('strong').textContent, li.querySelector('span').textContent])))
    const answering = (name, words) => page.waitForFunction(([name, words]) => [...document.querySelectorAll('#runner-choice-list li')].some(li => li.querySelector('strong').textContent === name && li.querySelector('span').textContent === words), [name, words], { timeout: 20_000 })

    // This browser, with three runners: the first is the one it opens on.
    await page.goto(origin)
    await says('Make a passkey')
    await page.click('#status-action')
    await registerBrowser(page)
    await throughTheDoors(page, 30_000)
    await page.waitForFunction(() => !document.getElementById('enroll').hidden && document.getElementById('offer-fingerprint').textContent.includes('SHA256:'))
    const { key_a } = JSON.parse((await device(page)).offer)
    rtc.trust(key_a)
    sshd?.enroll(key_a)
    const grant = (id, label) => ({ id, label, user: me, host_key: sshd?.hostKey ?? 'SHA256:x', token: 't', why: '' })
    await edit(page, { runners: [grant('r-cosmo', 'Cosmo'), grant('r-carson', 'carson'), grant('r-attic', 'attic-mini')] })
    const touches = () => page.evaluate(() => globalThis.__touches)

    await page.goto(`${origin}/?runner=r-cosmo&workspace=cosmo-only`)
    if (before) {
      await says('Connect to Cosmo')
      await page.waitForTimeout(1500)
      await shot('before')
      await context.close()
      continue
    }

    await says('Can’t connect to Cosmo')
    await says('Cosmo isn’t connected to your account right now')
    await answering('carson', 'Answering')
    await page.waitForSelector('#runner-choice-others:not([hidden])')
    check((await answers())['attic-mini'] === 'Checking…', `${size.name}: a runner that hasn’t answered yet is still being checked`)
    await answering('attic-mini', 'Not answering')
    check(JSON.stringify(await answers()) === JSON.stringify({ Cosmo: 'Not answering', carson: 'Answering', 'attic-mini': 'Not answering' }), `${size.name}: every runner is listed with whether it answers: ${JSON.stringify(await answers())}`)
    const others = await page.textContent('#runner-choice-others')
    check(others.includes('garage-pi') && others.includes('3 days ago') && !others.includes('carson'), `${size.name}: a runner not set up here is listed apart: ${others.trim().replace(/\s+/g, ' ')}`)
    check((await touches()) === 0, `${size.name}: looking asked for no passkey`)
    check((await page.locator('#status button.primary:visible').count()) === 1, `${size.name}: one filled button`)
    await shot('dead')

    // Set Up goes to that runner's screen, and Back goes by the runners to here.
    await page.click('#runner-choice-others-list button')
    await page.waitForSelector('#door:not([hidden])')
    check((await page.textContent('#door-title')) === 'Let This Browser Into garage-pi', `${size.name}: Set Up opens ${await page.textContent('#door-title')}`)
    await page.waitForTimeout(1500)
    check(await page.isHidden('#status'), `${size.name}: a check that ends late leaves the runner’s screen up`)
    await page.click('#join-back')
    await page.click('#runners-back')
    await answering('carson', 'Answering')

    await page.click('#runner-choice-list [aria-label="Connect to carson"]')
    if (sshd) {
      await page.waitForSelector('.page[data-screen="work"]', { state: 'attached', timeout: 60_000 })
      check((await touches()) === 1, `${size.name}: connecting to carson cost one touch`)
    } else await says('Can’t connect to carson')
    // The account's names are read beside connecting: until then the address has carson's ID.
    await page.waitForFunction(() => new URL(location.href).searchParams.get('runner') === 'carson', null, { timeout: 15_000 }).catch(() => {})
    const at = new URL(page.url()).searchParams
    check(at.get('runner') === 'carson' && at.get('workspace') !== 'cosmo-only', `${size.name}: the address names carson, and nothing of Cosmo’s: ${page.url()}`)
    if (sshd) await shot('connected-to-carson')

    // Cosmo back on: the same screen, Connect to Cosmo.
    const cosmo = await rtc.runner('Cosmo', closed.address().port)
    await page.goto(`${origin}/?runner=r-cosmo`)
    await says('Connect to Cosmo')
    await answering('Cosmo', 'Answering')
    await shot('answering')

    // It answers and then won't let this browser in: the others are there.
    await page.click('#status-action')
    await says('Can’t connect to Cosmo')
    await answering('carson', 'Answering')
    await answering('Cosmo', 'Answering')
    await shot('failed')
    cosmo.client.close()
    rtc.offline('Cosmo')
    check(errors.length === 0, `${size.name}: no page error: ${errors.join('; ')}`)
    await context.close()
  }
} finally {
  await browser.close()
  silent.terminate()
  await rtc.close()
  sshd?.stop()
  closed.close()
  removeScratch(scratch)
}
finish(problems)
