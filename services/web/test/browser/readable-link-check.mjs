#!/usr/bin/env node
// A link a person can read (ov-1885) opens what it names, in the built page,
// signed in over a real sshd to the fake runner (crates/web/examples):
//
// - `?runner=tower&workspace=bil&view=board&ticket=bil-7` opens that ticket,
//   and so do its former prefix and former key, in any case;
// - the same link in UUIDs opens the same ticket, and the address then says it
//   the readable way; a reload and Back keep the place;
// - a key no ticket has says so, and opens nothing else;
// - two runners called studio: the page asks which, by host name, and the one
//   picked opens on the link's ticket.
//
//   ./build.sh --channel canary --build dev
//   node test/browser/readable-link-check.mjs --fake-daemon BINARY [--shots DIR]

import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'

import { startRtc } from './rtc-stub.mjs'
import { device, edit, launch, passkeyParts, registerBrowser, removeScratch, router, scratchSshd, softPasskey, statusSays } from './walk-parts.mjs'

const args = process.argv.slice(2)
const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const fakeDaemon = flag('--fake-daemon')
if (!fakeDaemon) throw new Error('readable-link-check: --fake-daemon BINARY is required')
const shots = flag('--shots') && resolve(flag('--shots'))
if (shots) mkdirSync(shots, { recursive: true })

const dist = resolve(process.env.WEB_DIST_DIR ?? 'dist')
const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
const origin = `https://${HOST}`
const scratch = mkdtempSync(join(tmpdir(), 'fc-links-'))
const bundled = join(scratch, 'shell-server.mjs')
await build({ entryPoints: ['test/browser/shell-server.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'error' })
const { shellHandler } = await import(pathToFileURL(bundled).href)

// The fake runner's Billing and its ticket.
const BILLING = '01990000-0000-7000-8000-0000000000a2'
const TICKET = '01990000-0000-7000-8000-000000000d01'
const TITLE = 'Invoice export'
// This browser's runners, as the account's directory has them: the first was
// called something else when it was added.
const RUNNERS = [
  { id: '0199aaaa-0000-7000-8000-000000000001', label: 'old-name', name: 'tower', host: 'tower.lan', installId: '1a2b3c4d' },
  { id: '0199aaaa-0000-7000-8000-000000000002', label: 'studio', name: 'studio', host: 'desk.lan', installId: '3f9a21c0' },
  { id: '0199aaaa-0000-7000-8000-000000000003', label: 'Studio', name: 'Studio', host: 'attic.lan', installId: '77aa00bb' },
]
const [TOWER, , ATTIC] = RUNNERS

const problems = []
const check = (ok, what) => {
  if (!ok) problems.push(what)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
}

const sshd = await scratchSshd(scratch, resolve(fakeDaemon))
const rtc = await startRtc()
for (const runner of RUNNERS) await rtc.runner(runner.installId, sshd.port)

const browser = await launch('chromium', scratch)
try {
  const handle = shellHandler(path => { try { return readFileSync(join(dist, path)) } catch { return null } }, { csp: [] })
  const relay = async request => {
    const answer = await rtc.fetch(request, handle)
    if (new URL(request.url).pathname !== '/api/relay/directory/teams/runners') return answer
    // The stub names each by its install ID; the account's names go on here.
    const { runners } = await answer.json()
    return Response.json({ runners: runners.map(row => {
      const { id, name, host, installId } = RUNNERS.find(r => r.installId === row.name)
      return { ...row, name, host, installId, grantKey: createHash('sha256').update(`runner-grant:${id}`).digest('hex') }
    }) })
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' })
  await context.route(`${origin}/**`, router(relay, brotliDecompressSync))
  await context.addInitScript(softPasskey, { ...(await passkeyParts()), origin, rpId: HOST })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const says = text => statusSays(page, text)
  const shot = async name => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }) }

  await page.goto(origin)
  await says('Make a passkey')
  await page.click('#status-action')
  await registerBrowser(page)
  await page.waitForSelector('#runner-add:not([hidden])', { timeout: 30_000 })
  await page.click('#join-from-device')
  await page.waitForFunction(() => !document.getElementById('enroll').hidden && document.getElementById('offer-fingerprint').textContent.includes('SHA256:'))
  const { key_a } = JSON.parse((await device(page)).offer)
  rtc.trust(key_a)
  sshd.enroll(key_a)
  const user = process.env.USER ?? 'me'
  await edit(page, { runners: RUNNERS.map(({ id, label }) => ({ id, label, user, host_key: sshd.hostKey, token: 't', why: '' })) })

  const query = () => Object.fromEntries(new URL(page.url()).searchParams)
  const ticketShown = () => page.waitForFunction(title => [...document.querySelectorAll('#board h1, #board h2, #board h3')].some(h => h.textContent.includes(title) && h.getClientRects().length), TITLE, { timeout: 30_000 })
  const saying = wanted => page.waitForFunction(wanted => {
    const params = new URL(location.href).searchParams
    return Object.entries(wanted).every(([name, value]) => params.get(name) === value)
  }, wanted, { timeout: 15_000 }).then(() => true, () => false)
  /// Open `link` from nothing and connect, as the screen asks.
  const follow = async link => {
    await page.goto('about:blank')
    await page.goto(`${origin}/${link}`)
    await says('Connect to')
    await page.click('#status-action')
    await page.waitForSelector('#work:not([hidden])', { state: 'attached', timeout: 60_000 })
  }
  const readable = { runner: 'tower', workspace: 'bil', ticket: 'bil-7' }

  for (const [what, link] of [
    ['a readable link', '?runner=tower&workspace=bil&view=board&ticket=bil-7'],
    ['a former prefix and key, in capitals, on the runner’s saved name', '?runner=OLD-NAME&workspace=PAY&view=board&ticket=PAY-7'],
    ['a UUID link', `?runner=${TOWER.id}&workspace=${BILLING}&view=board&ticket=${TICKET}`],
  ]) {
    await follow(link)
    check(await ticketShown().then(() => true, () => false), `${what} opens its ticket`)
    check(await saying(readable), `${what} is written the readable way: ${JSON.stringify(query())}`)
  }
  await shot('ticket')

  // The place is kept by ID, so a reload needs no name looked up.
  await page.reload()
  await says('Connect to')
  await page.click('#status-action')
  check(await ticketShown().then(() => true, () => false), 'a reload opens the same ticket')

  // Moving writes names, and Back returns to the ticket.
  const plan = page.locator('.g-sb-group a[href*="view=plan"]')
  const href = new URL(await plan.evaluate(a => a.href)).searchParams
  check(href.get('runner') === 'tower' && href.get('workspace') === 'bil', `the sidebar’s links are readable: ${href}`)
  await plan.click()
  check(await saying({ runner: 'tower', workspace: 'bil', view: 'plan' }), `going to the Plan is written the readable way: ${JSON.stringify(query())}`)
  await page.goBack()
  check(await saying(readable) && await ticketShown().then(() => true, () => false), 'Back returns to the ticket')

  await follow('?runner=tower&workspace=bil&view=board&ticket=bil-999')
  check(await page.waitForFunction(() => document.getElementById('board').textContent.includes('No ticket on this runner has the key in this link'), null, { timeout: 15_000 }).then(() => true, () => false), 'a key no ticket has says so')
  await shot('no-ticket')

  await page.goto('about:blank')
  await page.goto(`${origin}/?runner=nobody&workspace=bil`)
  check(await says('This runner is unavailable').then(() => true, () => false), 'a name no runner has opens none')

  // Two called studio.
  await page.goto('about:blank')
  await page.goto(`${origin}/?runner=studio&workspace=bil&view=board&ticket=bil-7`)
  await says('Which runner?')
  const offered = await page.evaluate(() => [...document.querySelectorAll('#runner-choice-list li')].map(li => li.innerText.replace(/\s+/g, ' ')))
  check(offered.length === 2 && offered[0].includes('desk.lan') && offered[1].includes('attic.lan'), `two runners with one name are listed by host: ${JSON.stringify(offered)}`)
  await shot('which-runner')
  await page.click('#runner-choice-list [aria-label="Open Studio, attic.lan"]')
  await says('Connect to')
  await page.click('#status-action')
  check(await ticketShown().then(() => true, () => false), 'the one picked opens on the link’s ticket')
  check(await saying({ ...readable, runner: `studio-${ATTIC.installId}` }), `and is written so it names only that one: ${JSON.stringify(query())}`)

  check(errors.length === 0, `no page error: ${errors.join('; ')}`)
  await context.close()
} finally {
  await browser.close()
  await rtc.close()
  sshd.stop()
  removeScratch(scratch)
}
if (problems.length) {
  console.error(`readable-link-check: ${problems.length} failed\n${problems.join('\n')}`)
  process.exit(1)
}
console.log('readable-link-check: ok')
