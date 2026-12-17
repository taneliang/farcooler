// Today's screens for (a), (b) and (c), from the first page to a working
// terminal (ov-1901), with the passkey touches and what the terminal printed.
// The built client, the real CLI, a real runner and a real sshd, behind the
// browser walks' stub relay (services/web/test/browser/app-host.mjs). The
// walks' runner is named `studio`; it stands for the owner's Carson.
//
//   cd services/web && node ../../reports/ov-1901/src/capture-today.mjs \
//     --dist DIST --workday-runner BIN --workday-cli FARCOOLER --out DIR
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const web = file => import(pathToFileURL(resolve(file)).href)
const { chromium } = await web('node_modules/playwright-core/index.mjs')
const launched = chromium.launchPersistentContext.bind(chromium)
chromium.launchPersistentContext = (dir, options) => launched(dir, { ...options, deviceScaleFactor: 2, colorScheme: 'light' })
// `host.session`, `host.runner` and `host.touches` change as it runs: read them there.
const host = await web('test/browser/app-host.mjs')
const { appWalk, device, freshBrowser, launch, me, origin, statusSays, workdayCli } = host
const { connectIfAsked } = await web('test/browser/walk-parts.mjs')
const { runCommand, terminalRows } = await web('test/browser/frame-steps.mjs')

const out = resolve(process.argv[process.argv.indexOf('--out') + 1])
mkdirSync(out, { recursive: true })
const notes = []
const note = text => (notes.push(text), console.log(text))
const wait = { timeout: 60_000 }

/// `name` at 1280 x 800 and 390 x 844, as the window shows it, and, with
/// `whole`, as tall as the page is.
async function shot(page, name, { whole = false, focus } = {}) {
  for (const [label, width, height] of [['1280', 1280, 800], ['phone', 390, 844]]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(350)
    if (focus) await page.locator(focus).evaluate(e => e.scrollIntoView({ block: 'center' }))
    await page.screenshot({ path: join(out, `${name}-${label}.png`) })
    if (whole) {
      const tall = await page.evaluate(() => Math.max(innerHeight, ...[...document.querySelectorAll('.page-body, .page, .page-body > section:not([hidden])')].map(e => e.scrollHeight + 60)))
      note(`${name} at ${label}: ${tall} px tall in a ${height} px window`)
      await page.setViewportSize({ width, height: tall })
      await page.waitForTimeout(350)
      await page.screenshot({ path: join(out, `${name}-whole-${label}.png`) })
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 })
}

/// What each path costs: passkey prompts (a passkey made, then each time one signs).
let made = 0
let from = 0
const begin = () => ((made = 0), (from = host.touches))
const cost = what => note(`${what}: ${made + host.touches - from} passkey prompts (${made} to make one, ${host.touches - from} to sign)`)

const primary = page => page.click('#status-action')
async function newPasskey(page, path) {
  await statusSays(page, 'Make a passkey')
  await shot(page, `${path}-passkey`)
  made++
  await primary(page)
  await statusSays(page, 'Select Register This Browser')
  await shot(page, `${path}-register`)
  await primary(page)
  await page.waitForSelector('#runner-add:not([hidden])', wait)
  await page.locator('#join-command').filter({ hasText: / join / }).waitFor(wait)
}

/// Run the page's join command at the runner, then They Match and Connect.
async function joinAndOpen(page, stub, path) {
  const command = (await page.textContent('#join-command')).trim()
  note(`${path}: the join command is ${command.length} characters`)
  const env = { ...process.env, FARCOOLER_HOME: host.runner.runtime, USER: me }
  const run = spawn(workdayCli, ['join', command.split(' ')[2], '--relay', stub.relay, '--host-key', join(host.runner.dir, 'host.pub'), '--label', 'studio', '--user', me], { env, stdio: 'pipe' })
  let said = ''
  run.stdout.on('data', d => (said += d))
  run.stderr.on('data', d => (said += d))
  const exited = once(run, 'exit')
  run.stdin.end('yes\n')
  await page.waitForSelector('#compare:not([hidden])', wait)
  await shot(page, `${path}-compare`)
  await page.click('#compare-yes')
  const [status] = await exited
  note(`${path}: farcooler join, exit ${status}:\n${said}`)
  await statusSays(page, 'Connect')
  await shot(page, `${path}-added`)
  await open(page, path)
}

async function open(page, path) {
  await connectIfAsked(page, 60_000)
  await page.waitForSelector('.g-sidebar .g-agent, .g-sidebar [data-stop="lost"]', wait).catch(async e => {
    throw new Error(`${path} never opened: ${await page.evaluate(() => document.querySelector('#status')?.innerText.replaceAll('\n', ' | '))} ${e.message.split('\n')[0]}`)
  })
  // The fixture's one terminal is lost: recover it, so there is a live one.
  if (path === 'b') {
    await page.locator('[data-stop="lost"]').click()
    await page.locator('#lost-sheet').getByRole('link', { name: 'Lost workday agent', exact: true }).click()
    await page.locator('[data-stop="lost"]').click()
    await page.locator('#lost-sheet').getByRole('button', { name: 'Recover Lost workday agent', exact: true }).click()
    await page.waitForTimeout(4000)
    await page.locator('#terminal-state').filter({ hasText: /^Running$/ }).waitFor(wait).catch(() => note('the recovered terminal never said Running'))
  }
  await page.waitForTimeout(1500)
  if (path !== 'b' && await terminalRows(page).count()) {
    await terminalRows(page).first().click()
    await page.waitForSelector('#terminal .terminal-host:not([hidden])', wait).catch(() => note(`${path}: no live terminal on this fixture`))
  }
  await page.waitForTimeout(1500)
  await shot(page, `${path}-open`)
}

await appWalk(async stub => {
  // The relay's connect routes, which the walks' stub lacks: one live code.
  const looked = { name: 'studio', place: 'Singapore, SG', country: 'SG', createdAt: Date.now(), here: 'SG' }
  // An account with a passkey already says so (directory/me `devices`).
  let account = false
  // A new account has no runners: the walks' relay lists studio from the start.
  let fresh = true
  const answered = stub.page.bind(stub)
  stub.page = async request => {
    const answer = await answered(request.clone())
    if (!account || !new URL(request.url).pathname.endsWith('/directory/me')) return answer
    return Response.json({ ...(await answer.json()), devices: [{ id: 'd-first', keyA: 'sk-ecdsa-sha2-nistp256@openssh.com AAAA', state: 'confirmed' }] })
  }
  const answers = context => context.route(`${origin}/api/relay/**`, async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/connect/look')) return route.fulfill({ json: { ...looked, createdAt: Date.now() - 20_000 } })
    if (path.endsWith('/connect/confirm')) return route.fulfill({ json: { ok: true, name: 'studio' } })
    if (path.endsWith('/teams/runners') && fresh) return route.fulfill({ json: { runners: [] } })
    return route.fallback()
  })

  // (c) A new browser on a new account. Its Add a Runner is (b)'s.
  stub.runners.length = 0
  const a = host.session.page
  await answers(host.session.context)
  await a.goto(origin)
  begin()
  await newPasskey(a, 'c')
  await shot(a, 'b-add-runner', { whole: true })
  // Step 1, as the page says: the code, then "Add This Browser".
  await a.click('#add-connect')
  await a.waitForSelector('#connect:not([hidden])')
  await shot(a, 'b-connect-empty')
  await a.fill('#connect-code', 'WDJB-MJHT')
  await a.click('#connect-look')
  await a.waitForSelector('#connect-asking:not([hidden])')
  await shot(a, 'b-connect-asking')
  await a.click('#connect-confirm')
  await a.waitForSelector('#connect-done:not([hidden])')
  await shot(a, 'b-connect-done')
  fresh = false
  stub.runners.push({ id: 'dir-studio', name: 'studio', lastSeenAt: Date.now(), connectedFrom: 'Singapore, SG', access: [{ user: 'acct-test' }] })
  await a.click('#connect-add')
  await a.waitForSelector('#runner-add:not([hidden])')
  await a.locator('#unenrolled:not([hidden])').waitFor(wait)
  await a.locator('#join-command').filter({ hasText: / join / }).waitFor(wait)
  note(`after Add This Browser the page is headed “${await a.textContent('#runner-add h1')}”, its first button is “${await a.textContent('#add-connect')}”`)
  await shot(a, 'b-add-runner-again')
  await joinAndOpen(a, stub, 'b')
  cost('(c) new account, new browser, first runner')
  const kept = await device(a)

  // (b) from a browser already at work: where Add Runner is.
  await a.locator('[data-stop="runner"]').click()
  await shot(a, 'b-runner-sheet')
  await a.click('#runner-sheet [data-close]')

  // (a) a new browser that has the account's passkey (a synced one).
  account = true
  await host.session.passkeys.held(kept.passkey.id)
  const synced = await launch({ dir: mkdtempSync(join(tmpdir(), 'fc-synced-')) })
  await answers(synced.context)
  begin()
  await synced.page.goto(origin)
  await statusSays(synced.page, 'Reconnect with your passkey')
  await shot(synced.page, 'a-reconnect')
  await primary(synced.page)
  await statusSays(synced.page, 'Connect to studio')
  await shot(synced.page, 'a-synced-connect')
  await open(synced.page, 'a-synced')
  cost('(a) new browser, synced passkey')
  await synced.context.close()

  // (a) a new browser that doesn't have it: the owner's case.
  const second = await freshBrowser()
  await answers(second.context)
  const b = second.page
  begin()
  await b.goto(origin)
  await statusSays(b, 'Reconnect with your passkey')
  await b.click('#status-cancel')
  await newPasskey(b, 'a')
  await b.locator('#unenrolled:not([hidden])').waitFor(wait)
  note(`(a) lands on a page headed “${await b.textContent('#runner-add h1')}”: “${await b.textContent('#runner-add .lead')}”`)
  await shot(b, 'a-add-runner', { whole: true })
  await b.click('#join-from-device')
  await b.waitForFunction(() => document.getElementById('offer-fingerprint')?.textContent?.includes('SHA256:'))
  await shot(b, 'a-from-device')
  // ... and the side that approves it, on the first browser.
  const offer = await b.locator('#cli-offer').inputValue()
  await runCommand(a, 'Devices')
  await a.locator('#devices-list li').first().waitFor(wait)
  await shot(a, 'a-devices')
  await a.fill('#device-code', offer)
  await a.click('#device-check')
  await a.waitForSelector('#device-confirm:not([hidden])', wait)
  await shot(a, 'a-devices-approve', { focus: '#device-approve' })
  await a.click('#devices-close')
  await b.click('#enroll-add-runner')
  await b.locator('#join-command').filter({ hasText: / join / }).waitFor(wait)
  await joinAndOpen(b, stub, 'a')
  cost('(a) new browser, its own passkey, by the join command')

  // (a) again, approved from the first browser.
  const third = await freshBrowser()
  await answers(third.context)
  const c = third.page
  begin()
  await c.goto(origin)
  await statusSays(c, 'Reconnect with your passkey')
  await c.click('#status-cancel')
  await statusSays(c, 'Make a passkey')
  made++
  await primary(c)
  await statusSays(c, 'Select Register This Browser')
  await primary(c)
  await c.waitForSelector('#runner-add:not([hidden])', wait)
  await c.click('#join-from-device')
  await c.waitForFunction(() => document.getElementById('offer-fingerprint')?.textContent?.includes('SHA256:'))
  await runCommand(a, 'Devices')
  await a.locator('#devices-list li').first().waitFor(wait)
  await a.fill('#device-code', await c.locator('#cli-offer').inputValue())
  await a.click('#device-check')
  await a.waitForSelector('#device-confirm:not([hidden])', wait)
  await a.click('#device-approve')
  await a.waitForSelector('#device-compare:not([hidden])', wait)
  await c.waitForSelector('#compare:not([hidden])', wait)
  await c.click('#compare-yes')
  await connectIfAsked(c, 60_000)
  await c.waitForSelector('.g-sidebar', wait)
  cost('(a) new browser, its own passkey, approved from another browser (both browsers)')
}, { joining: true }).catch(e => note(`FAILED ${e.message}`))
writeFileSync(join(out, 'notes.txt'), notes.join('\n') + '\n')
process.exit(notes.some(n => n.startsWith('FAILED')) ? 1 : 0)
