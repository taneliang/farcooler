// ov-1918's polish audit: every screen and state of the built client, on a real
// runner (the disposable workday core behind a real sshd, through app-host.mjs),
// at 390, 768, 1024 and 1280 px, light and dark, by mouse; then by touch
// (CDP touch emulation, a coarse pointer, mobile metrics) at 390 and 768; and
// by keyboard (Tab from the top of each screen). Each capture also measures the
// page (probes.mjs): sideways scroll, clipped text, small targets, inputs that
// zoom on iOS, and type, icon, radius, spacing and motion values off ov-1741's
// tokens. Audit only: it changes nothing in the product.
//
// Run from services/web, after building dist/ and the runner binaries:
//
//   node ../../reports/ov-1918/src/audit-part.mjs --shots OUT \
//     --workday-runner $CARGO_TARGET_DIR/debug/examples/web_workday_runner \
//     --workday-cli $CARGO_TARGET_DIR/debug/farcooler
//
// It writes OUT/<state>-<input>-<scheme>-<width>.png and OUT/probes.jsonl.

import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { appWalk, enrolling, holdAccount, me, origin, runner, session, shots, statusSays, workdayCli } from '../../../services/web/test/browser/app-host.mjs'
import { mod, runCommand } from '../../../services/web/test/browser/frame-steps.mjs'
import { assert, startAgent, wait } from '../../../services/web/test/browser/workday-steps.mjs'
import { probe } from './probes.mjs'

if (!shots) throw new Error('--shots OUT is required')
const log = join(shots, 'probes.jsonl')
writeFileSync(log, '')
const SIZES = [[390, 844], [768, 1024], [1024, 768], [1280, 800]]
const TOUCH = [[390, 844], [768, 1024]]
const settle = ms => new Promise(r => setTimeout(r, ms))
const states = []
// This walk may run under an agent's session: none of its FARCOOLER_* may reach the runner's CLI.
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FARCOOLER_') || k === 'FARCOOLER_CHANNEL'))

await appWalk(async () => {
  const { context, page } = session
  const cdp = await context.newCDPSession(page)
  const farcooler = (...args) => {
    const r = spawnSync(workdayCli, args, { env: { ...clean, FARCOOLER_HOME: runner.runtime }, encoding: 'utf8', timeout: 30_000 })
    if (r.status !== 0) console.log(`farcooler ${args.join(' ')} failed: ${r.stdout}${r.stderr}`)
    return r.stdout
  }

  async function touch(on, width, height) {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: on, maxTouchPoints: on ? 5 : 1 })
    await cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: on, configuration: 'mobile' })
    if (on) await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    else await cdp.send('Emulation.clearDeviceMetricsOverride')
  }

  /// One state at every size and scheme by mouse, then by touch at the two narrow sizes.
  /// `before(width)` re-arranges what a resize undoes (an open menu), and `skipTouch` is for states that
  /// a resize itself would end.
  async function capture(name, { before, sizes = SIZES, touchToo = true, note = '' } = {}) {
    states.push({ name, note })
    console.log(`capture ${name}`)
    const original = page.viewportSize()
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme })
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height })
        await settle(350)
        if (before) await before(width).catch(e => console.log(`  ${name} ${width}: ${e.message.split('\n')[0]}`))
        await shot(name, 'mouse', scheme, width)
      }
    }
    if (touchToo) {
      await page.emulateMedia({ colorScheme: 'light' })
      for (const [width, height] of TOUCH) {
        await page.setViewportSize({ width, height })
        await touch(true, width, height)
        await settle(400)
        if (before) await before(width).catch(() => {})
        await shot(name, 'touch', 'light', width)
        await touch(false)
      }
    }
    await page.emulateMedia({ colorScheme: null })
    await page.setViewportSize(original)
    await settle(250)
  }

  async function shot(name, input, scheme, width) {
    const file = `${name}-${input}-${scheme}-${width}.png`
    await page.screenshot({ path: join(shots, file) }).catch(e => console.log(`  shot ${file}: ${e.message}`))
    const found = await page.evaluate(probe, { touch: input === 'touch' }).catch(e => ({ error: e.message }))
    appendFileSync(log, JSON.stringify({ state: name, input, scheme, width, file, ...found }) + '\n')
  }

  /// Tab from the page's top: where focus goes, whether it can be seen, and a picture of every fifth stop.
  async function keyboard(name, { stops = 18, width = 1280, height = 800 } = {}) {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme: 'light' })
    await settle(300)
    await page.evaluate(() => { document.activeElement instanceof HTMLElement && document.activeElement.blur(); window.scrollTo(0, 0) })
    const trail = []
    for (let i = 0; i < stops; i++) {
      await page.keyboard.press('Tab')
      await settle(120)
      const at = await page.evaluate(() => {
        const el = document.activeElement
        if (!el || el === document.body) return { what: 'body' }
        const r = el.getBoundingClientRect()
        const cs = getComputedStyle(el)
        const ring = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0
        const shadow = cs.boxShadow && cs.boxShadow !== 'none'
        const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 50)
        return {
          what: `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`,
          label,
          role: el.getAttribute('role') || '',
          visibleRing: ring || shadow,
          outline: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`,
          inView: r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth,
          box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        }
      })
      trail.push(at)
      if (i % 6 === 5) await page.screenshot({ path: join(shots, `${name}-keyboard-light-${width}-tab${i + 1}.png`) })
    }
    appendFileSync(log, JSON.stringify({ state: name, input: 'keyboard', scheme: 'light', width, trail }) + '\n')
    await page.keyboard.press('Escape').catch(() => {})
    await page.emulateMedia({ colorScheme: null })
  }

  const go = async key => {
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
    await page.keyboard.press('g')
    await page.keyboard.press(key)
    await settle(600)
  }
  const link = name => page.locator('.g-sb-group a, .g-tabbar a').filter({ hasText: new RegExp(`^${name}`) }).locator('visible=true').first()

  // --- Sign-in and enrolment: the screens a new browser sees before a runner.
  holdAccount(0)
  await page.goto(origin)
  await statusSays(page, 'Make a passkey')
  await capture('signin-make-passkey')
  await page.click('#status-action')
  await statusSays(page, 'Select Register This Browser')
  await capture('signin-register-browser')
  await page.click('#status-action')
  await page.waitForSelector('#enroll:not([hidden]), #runner-add:not([hidden])', { timeout: 120_000 })
  if (await page.locator('#runner-add:not([hidden])').count()) {
    await capture('signin-add-runner')
    await page.click('#join-from-device')
  }
  await enrolling(page)
  await capture('signin-enroll-waiting')
  if (!(await page.locator('#cli-offer').isVisible())) await page.getByText('Approve from the runner CLI', { exact: true }).click()
  await capture('signin-enroll-cli', { touchToo: true })
  const offer = await page.locator('#cli-offer').inputValue()
  const cli = spawnSync(workdayCli, ['enroll-browser', '--account', 'acct-test', '--label', 'studio', '--user', me,
    '--host-key', readFileSync(join(runner.dir, 'host.pub'), 'utf8').trim()], {
    input: `${offer}\nyes\n`, encoding: 'utf8', env: { ...clean, FARCOOLER_HOME: runner.runtime }, timeout: 30_000,
  })
  assert(cli.status === 0, `CLI enrollment failed: ${cli.stderr}`)
  await page.locator('#cli-reply').fill(cli.stdout.trim())
  await page.locator('#cli-compare').click()
  await page.locator('#compare:not([hidden])').waitFor(wait)
  await capture('signin-compare-code')
  await page.click('#compare-yes')

  // --- Connect: the screen that asks, and the moment after the press.
  const asks = await page.waitForFunction(() => {
    if (document.querySelector('.page[data-screen="work"]')) return 'work'
    const status = document.getElementById('status')
    return status && !status.hidden && !document.getElementById('status-action').hidden && status.textContent.includes('Connect to') && 'asks'
  }, null, { timeout: 120_000 })
  if ((await asks.jsonValue()) === 'asks') {
    await capture('connect-ask')
    await page.click('#status-action')
    await settle(150)
    await page.screenshot({ path: join(shots, 'connect-connecting-mouse-light-1280.png') })
  }
  await page.locator('.page[data-screen="work"]').waitFor({ timeout: 120_000, state: 'attached' })
  await page.locator('#runner-health').filter({ hasText: /^Connected directly$/ }).waitFor({ timeout: 120_000, state: 'attached' })
  await settle(1500)
  await capture('first-landing')

  // --- The runner's state: tickets in every status, long titles, notes, a question, a landing.
  const made = []
  const ticket = (title, status, notes = []) => {
    const out = farcooler('task', 'create', '--json', '--title', title)
    let key = null
    try { const j = JSON.parse(out); key = j.task?.key ?? j.key } catch {}
    if (!key) return
    if (status === 'needs_decision') farcooler('task', 'ask', key, '--body', 'Keep the pane at 456 px at 1100, or let it shrink to 400?', '--option', 'Keep 456', '--option', 'Shrink to 400')
    else if (status) farcooler('task', 'set', key, '--status', status)
    farcooler('task', 'set', key, '--intent', `Why: ${title}. The owner hit this on the iPhone and wants it gone before the next train.`,
      '--accept', 'It no longer happens at 390, 768, 1024 and 1280 px', '--accept', 'A browser walk holds it', '--constraint', 'No new tokens', '--label', 'glacier')
    for (const n of notes) farcooler('task', 'note', key, '--kind', 'progress', '--body', n)
    made.push({ key, title, status })
  }
  ticket('Glacier: the Board scrolls sideways on a phone when a ticket title is very long and has no spaces anywhere_in_it_at_all', 'todo')
  ticket('Fix flaky reconnect after sleep', 'in_progress', ['Started on the reconnect path'])
  ticket('Landings page shows the wrong step after a retry', 'in_review')
  ticket('Write the release notes for 0.42', 'backlog')
  ticket('Rename the runner sheet’s Devices to Browsers', 'backlog')
  ticket('Old spike: WebTransport instead of WebRTC', 'done')
  ticket('Cancelled: move the relay to Fly', 'cancelled')
  ticket('Decide whether the pane keeps its width at 1100 px', 'needs_decision')
  ticket('Short', 'todo')
  for (let i = 0; i < 6; i++) ticket(`Backlog item ${i + 1}: a medium-length title that wraps at a phone width`, 'backlog')
  console.log(`made ${made.length} tickets: ${made.map(m => m.key).join(' ')}`)
  await settle(6000)

  const step = async (label, fn) => {
    try { await fn() } catch (e) {
      console.log(`step failed: ${label}: ${String(e.message).split('\n')[0]}`)
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape').catch(() => {})
      await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
      await page.emulateMedia({ colorScheme: null }).catch(() => {})
      await touch(false).catch(() => {})
    }
  }

  await step('--- Home: the Board is the landing; the pane is ho', async () => {
    // --- Home: the Board is the landing; the pane is home on a phone.
    await page.goto(page.url())
    await page.waitForSelector('.g-shell', { timeout: 120_000, state: 'attached' })
    await settle(3000)
    await go('b')
    await capture('board')
    await keyboard('board')

  })
  await step("Board's tabs: Backlog and Done.", async () => {
    // Board's tabs: Backlog and Done.
    for (const tab of ['Backlog', 'Done']) {
      const t = page.getByRole('tab', { name: new RegExp(`^${tab}`) }).first()
      if (await t.count()) {
        await t.click()
        await settle(600)
        await capture(`board-${tab.toLowerCase()}`, { touchToo: false })
      }
    }
    const back = page.getByRole('tab').first()
    if (await back.count()) await back.click()

  })
  await step("Needs you, with the fixture's decision and the tic", async () => {
    // Needs you, with the fixture's decision and the ticket made to need one.
    await go('i')
    await capture('needs')
    await keyboard('needs')
    const open = page.locator('.g-needs .g-need .g-need-line').first()
    if (await open.count()) {
      await open.click()
      await settle(500)
      await capture('needs-open-item')
    }

  })
  await step('Plan and Landings, before the landing opens: Landi', async () => {
    // Plan and Landings, before the landing opens: Landings' empty state.
    await go('p')
    await capture('plan')
    await keyboard('plan')
    await go('l')
    await capture('landings-empty')
    writeFileSync(join(runner.dir, 'open-landing'), '')
    await page.locator('.g-landing-row[data-gate]').waitFor(wait).catch(() => {})
    await settle(800)
    await capture('landings-gate')
    await keyboard('landings')
    const gateRow = page.locator('.g-landing-row').first()
    if (await gateRow.count()) {
      await gateRow.click()
      await settle(500)
      await capture('landings-row-open', { touchToo: false })
    }

  })
  await step("The pane: the orchestrator's thread at its four mo", async () => {
    // The pane: the orchestrator's thread at its four modes is what the widths draw; first run on this fixture.
    await go('b')
    await page.keyboard.press(`${mod}+j`)
    await settle(600)
    await capture('pane-composer-focus')
    await page.keyboard.press('Escape')
    await page.keyboard.press(`${mod}+Shift+j`)
    await settle(500)
    await capture('pane-collapsed', { sizes: [[1024, 768], [1280, 800]], touchToo: false })
    await page.keyboard.press(`${mod}+Shift+j`)
    await settle(500)

  })
  await step('Search: the palette, empty, with a query, and with', async () => {
    // Search: the palette, empty, with a query, and with no match.
    await page.keyboard.press(`${mod}+k`)
    await page.locator('.ui-palette-input:focus').waitFor(wait)
    await capture('search-empty', { before: async () => { if (!(await page.locator('.ui-palette-input').count())) { await page.keyboard.press(`${mod}+k`) } } })
    await page.keyboard.type('reconnect')
    await settle(800)
    await capture('search-query', { before: async () => {
      if (!(await page.locator('.ui-palette-input').count())) { await page.keyboard.press(`${mod}+k`); await page.keyboard.type('reconnect') }
    } })
    await page.locator('.ui-palette-input').fill('zzzz nothing matches this')
    await settle(800)
    await capture('search-no-match', { touchToo: false, before: async () => {
      if (!(await page.locator('.ui-palette-input').count())) { await page.keyboard.press(`${mod}+k`); await page.keyboard.type('zzzz nothing matches this') }
    } })
    await page.keyboard.press('Escape')
    await settle(300)

  })
  await step("Settings, and the runner's sheet.", async () => {
    // Settings, and the runner's sheet.
    await page.keyboard.press(`${mod}+,`)
    await settle(700)
    await capture('settings', { before: async () => { if (!(await page.getByRole('dialog').count())) { await page.keyboard.press(`${mod}+,`); await settle(500) } } })
    await keyboard('settings', { stops: 12 })
    await page.keyboard.press('Escape')
    await settle(300)
    await runCommand(page, 'Runner')
    await settle(700)
    await capture('runner-sheet', { before: async () => { if (!(await page.getByRole('dialog').count())) { await runCommand(page, 'Runner'); await settle(500) } } })
    await page.keyboard.press('Escape')
    await settle(300)
    await page.keyboard.press('Shift+?')
    await settle(600)
    await capture('help-keys', { touchToo: false })
    await page.keyboard.press('Escape')

  })
  await step("A ticket's page and its tabs.", async () => {
    // A ticket's page and its tabs.
    await go('b')
    const row = page.locator('.g-board-row, .g-row, [data-ticket]').filter({ hasText: 'Fix flaky reconnect' }).first()
    if (await row.count()) await row.click()
    else await page.getByText('Fix flaky reconnect after sleep').first().click()
    await settle(1200)
    await capture('ticket-activity')
    await keyboard('ticket')
    for (const tab of ['Terminal', 'Brief', 'Changes', 'Files']) {
      const t = page.getByRole('tab', { name: new RegExp(`^${tab}`) }).first()
      if (!(await t.count())) continue
      await t.click()
      await settle(1200)
      await capture(`ticket-${tab.toLowerCase()}`)
    }
  })
  await step('A ticket with a long title, and the decision ticke', async () => {
    // A ticket with a long title, and the decision ticket.
    await go('b')
    await page.getByText(/Board scrolls sideways/).first().click().catch(() => {})
    await settle(1200)
    await capture('ticket-long-title', { touchToo: true })

  })
  await step('Terminals: a plain shell from New Terminal, then a', async () => {
    // Terminals: a plain shell from New Terminal, then an agent on the checkout.
    await runCommand(page, 'New Terminal')
    await settle(800)
    await capture('new-terminal-dialog')
    await page.keyboard.press('Escape')
    await settle(300)
    const started = await startAgent(page).catch(e => { console.log(`agent: ${e.message}`); return null })
    await settle(2500)
    if (started) {
      await capture('terminal-agent')
      await keyboard('terminal', { stops: 8 })
    }
  })
  await step('The lost agent the fixture made.', async () => {
    // The lost agent the fixture made.
    const lost = page.locator('.g-sidebar .g-agent').filter({ hasText: 'Lost' }).first()
    if (await lost.count()) {
      await lost.click()
      await settle(1500)
      await capture('terminal-lost')
    }

  })
  await step("Error: tmux's inventory goes away (Runner degraded", async () => {
    // Error: tmux's inventory goes away (Runner degraded).
    writeFileSync(join(runner.dir, 'tmux-inventory-unavailable'), '')
    await page.locator('#runtime-health').filter({ hasText: /degraded/ }).waitFor({ ...wait, state: 'attached' }).catch(() => {})
    await settle(800)
    await go('b')
    await capture('error-runner-degraded')
    spawnSync('/bin/rm', ['-f', join(runner.dir, 'tmux-inventory-unavailable')])
    await settle(4000)

  })
  await step('Reconnecting: the session drops.', async () => {
    // Reconnecting: the session drops.
    for (const s of runner.sockets ?? []) s.destroy()
    await settle(250)
    await page.screenshot({ path: join(shots, 'reconnecting-mouse-light-1280.png') })
    await page.setViewportSize({ width: 390, height: 844 })
    for (const s of runner.sockets ?? []) s.destroy()
    await settle(250)
    await page.screenshot({ path: join(shots, 'reconnecting-mouse-light-390.png') })
    await page.setViewportSize({ width: 1280, height: 800 })
    await settle(8000)

  })
  await step('Loading: the account held while the page boots.', async () => {
    // Loading: the account held while the page boots.
    holdAccount(45_000)
    await page.goto(page.url())
    await settle(1200)
    await capture('loading-boot', { touchToo: false })
    holdAccount(0)
    await page.waitForSelector('.g-shell, #status:not([hidden])', { timeout: 120_000 }).catch(() => {})
    await settle(3000)
    const asksAgain = await page.locator('#status:not([hidden]) #status-action:not([hidden])').count()
    if (asksAgain) {
      await capture('connect-ask-again', { touchToo: false })
      await page.click('#status-action')
      await page.waitForSelector('.g-shell', { timeout: 120_000, state: 'attached' }).catch(() => {})
    }

  })
  await step('Offline: the browser loses the network, and the ru', async () => {
    // Offline: the browser loses the network, and the runner's session drops with it.
    await context.setOffline(true)
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    for (const s of runner.sockets ?? []) s.destroy()
    await settle(6000)
    await capture('offline', { touchToo: false })
    await settle(20_000)
    await capture('offline-later', { touchToo: false })
    await context.setOffline(false)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await settle(8000)

  })
  await step('The runner gone: its sshd stopped, then a reload.', async () => {
    // The runner gone: its sshd stopped, then a reload.
    spawnSync('/bin/kill', [String(runner.pid)])
    for (const s of runner.sockets ?? []) s.destroy()
    await settle(10_000)
    await capture('error-runner-gone', { touchToo: false })
    await page.goto(page.url())
    await settle(15_000)
    await capture('error-runner-gone-reload', { touchToo: false })

  })
  writeFileSync(join(shots, 'states.json'), JSON.stringify(states, null, 2))
})
