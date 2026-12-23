#!/usr/bin/env node
// Glacier's frame as the app mounts it (ov-1742), in Chromium, over index.html's
// parked pages (shell-harness.ts): the app's real boot path (`mountFrame`
// from glacier-host.tsx) with the old pages hosted in the frame.
//
// - the old pages and the account's controls sit in the frame's page slot, and
//   the sidebar is the frame's;
// - a click on Needs you, ⌘K's palette and G then P move the frame by
//   `history.pushState`, with no reload (a mark on `window` survives), and
//   each asks the old pages to follow, once, with the route's screen;
// - before a workspace is shown (the sign-in and status screens) there is
//   only the page: no sidebar, no pane, no tab bar;
// - only Glacier (ov-1778): at 390, 1100, 1280 and 1600 px no old footer, nav
//   row, Terminals list or workspace link is drawn on any page; the sidebar
//   lights the page shown (a terminal lights its row);
//   the runner's sheet, Settings and the palette hold what the footer did;
//   lost terminals are one line under Agents that opens their sheet;
// - a finished orchestrator's notification is closed once its pane shows (ov-1926);
// - news of main and of landings is closed once Landings or its ticket shows, not when the frame reads them (ov-1926);
// - Workflow Runs fills the page area at 390, 768, 1024 and 1280 px, and
//   Cancel Run is outlined in the danger colour beside a filled Approve; a
//   step that lost its receipt is resolved there;
// - at 390, 1100 and 1280 px: no sideways scroll, no page error.
//
//   node test/browser/layout-check.mjs page --part shell
//
// Chromium comes from playwright-core (CHROME_PATH overrides it).

import assert from 'node:assert/strict'

import { build } from 'esbuild'
import { join } from 'node:path'
import { finish, openChromium, shots } from './journey.mjs'

import { harnessHtml, styles } from '../../scripts/styles.mjs'

const origin = 'https://shell.test'
const html = harnessHtml().replaceAll('{{app.css}}', '/app.css').replaceAll('{{app.js}}', '/shell.js')
const css = styles().toString()
const bundle = await build({
  entryPoints: ['test/browser/shell-harness.ts'], bundle: true, write: false, format: 'esm', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const browser = await openChromium()
const failures = []
const out = shots()

async function open({ width = 1280, query = '' } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: width < 500 })
  await context.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/shell.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: css })
    return route.fulfill({ contentType: 'text/html', body: html })
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(5000)
  await page.goto(origin + '/' + query)
  await page.waitForFunction(() => window.ready)
  await page.waitForSelector('.g-shell')
  return { page, context, errors }
}

async function test(name, run, options) {
  const { page, context, errors } = await open(options)
  try {
    await run(page)
    assert.deepEqual(errors, [], 'the page threw')
    console.log('ok  ', name)
  } catch (e) {
    failures.push(name)
    console.error('FAIL', name, '-', e.message)
  } finally {
    await context.close()
  }
}

const asked = page => page.evaluate(() => window.asked)

await test('a toast that stays has no Dismiss, and a newer one waits behind it', async page => {
  await page.evaluate(() => window.shell.notices.say('link', { title: 'Reconnecting to studio…', kind: 'error', stays: true, action: { label: 'Reconnect', run: () => {} } }))
  // Not the one still fading out after Escape.
  const link = page.locator('.ui-toast[data-notice="link"]:not([data-ending-style])')
  await link.waitFor()
  await page.evaluate(() => window.shell.notices.say('update', { title: 'A newer version is ready.', sticky: true }))
  // By class: a toast is left out of the accessibility tree while it is being announced.
  await link.locator('.ui-button', { hasText: 'Reconnect' }).click()
  assert.equal(await link.locator('[aria-label="Dismiss"]').count(), 0)
  assert.equal(await page.locator('.ui-toast[data-notice="update"]').count(), 0, 'a newer toast covered it')
  // F6 reaches the toasts and Escape closes the focused one: this one comes back.
  await page.keyboard.press('F6')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Escape')
  await link.waitFor()
  await page.evaluate(() => window.shell.notices.clear('link'))
  await link.waitFor({ state: 'detached' })
  await page.locator('.ui-toast[data-notice="update"]').waitFor()
})

await test('the old pages sit in the frame\'s slots', async page => {
  assert.equal(await page.locator('.g-page #work').count(), 1)
  // The pane is the orchestrator's (ov-1743), and only its.
  assert.equal(await page.locator('.g-pane .g-orch').count(), 1)
  assert.equal(await page.locator('.g-shell [data-region="sidebar"]').count(), 1)
  assert.equal(await page.locator('.sidebar').count(), 0, 'the old sidebar is still drawn')
  // ov-1760: no Terminals page, split pane, Chat/Raw switch or Engine sheet.
  for (const gone of ['#terminal-list', '#workspace-side', '#view-conversation', '#engine', '#pane', '#link-note', '#update']) {
    assert.equal(await page.locator(gone).count(), 0, `${gone} is still in the page`)
  }
})

await test('the frame moves without a reload and the old pages follow once', async page => {
  await page.evaluate(() => { window.mark = 'kept' })
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog').waitFor()
  await page.keyboard.press('Escape')
  // G then a key is read only once the palette has closed and focus has left it.
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.waitForFunction(() => !document.activeElement?.closest('[role="dialog"]') && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? ''))
  await page.keyboard.press('g')
  await page.keyboard.press('p')
  await page.waitForFunction(() => location.search.includes('view=plan'))
  assert.equal(await page.evaluate(() => window.mark), 'kept', 'the page reloaded')
  assert.deepEqual((await asked(page)).filter(a => a[0] === 'follow'), [['follow', 'plan', null]])
  await page.keyboard.press('g')
  await page.keyboard.press('i')
  await page.waitForFunction(() => location.search.includes('view=needs'))
  assert.deepEqual((await asked(page)).filter(a => a[0] === 'follow').at(-1), ['follow', 'needs', null])
  await page.goBack()
  await page.waitForFunction(() => location.search.includes('view=plan'))
  assert.equal(await page.evaluate(() => window.mark), 'kept')
})

await test('a workspace with no orchestrator and no terminals is on its first run: the pane takes over, with no page and no current item', async page => {
  assert.equal(await page.locator('.g-pane').count(), 1)
  assert.equal(await page.locator('.g-pane').isVisible(), true)
  assert.equal(await page.locator('.g-page').isHidden(), true, 'the page is drawn beside the first-run pane')
  assert.equal(await page.locator('.g-shell [data-region="sidebar"] [aria-current]').count(), 0, 'a sidebar item is current')
  await page.setViewportSize({ width: 1600, height: 800 })
  assert.equal(await page.locator('.g-page').isHidden(), true)
}, { query: '?orchestrator=none&terminals=none&page=board' })

await test('first run, then a terminal opened (the Agents list, a link): the pane leaves the page to it, and Back is the landing again', async page => {
  assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'takeover')
  // The sidebar's Agents list opens a plain shell through the store's handler (glacier-host.tsx onShell).
  await page.evaluate(() => window.openTerminal('t1'))
  await page.waitForFunction(() => new URL(location.href).searchParams.get('terminal') === 't1')
  await page.waitForFunction(() => document.querySelector('.g-shell')?.getAttribute('data-pane') !== 'takeover')
  assert.equal(await page.locator('.g-page').isVisible(), true, 'the first-run pane hides the terminal just opened')
  await page.goBack()
  await page.waitForFunction(() => !new URL(location.href).searchParams.has('terminal'))
  await page.waitForFunction(() => document.querySelector('.g-shell')?.getAttribute('data-pane') === 'takeover')
  assert.equal(await page.locator('.g-page').isHidden(), true)
}, { query: '?orchestrator=none&terminals=none&page=board' })

await test('a workspace with terminals and no orchestrator is past its first run: its landing shows', async page => {
  assert.notEqual(await page.locator('.g-shell').getAttribute('data-pane'), 'takeover')
  assert.equal(await page.locator('.g-page').isVisible(), true, 'the pane hides a workspace\'s terminals')
}, { query: '?orchestrator=none&page=board&view=board' })

await test('first run on the landing, the Board (ov-1778): the pane takes over', async page => {
  assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'takeover')
}, { query: '?orchestrator=none&terminals=none&page=board&view=board' })

// ov-1778: none of the old app's own frame is drawn, on any page, at any width.
const OLD = ['.rail-footer', '.rail-terminals', '#show-terminals', '#show-engine', '#show-workflow', '#show-commands', '#show-orchestrator',
  '#terminal-list', '#workspace-link', '#runner-picker', '#add-runner', '#show-devices', '#runner-health', '#who', '#show-account', '#sign-out-form', '.lost-terminal']
for (const width of [390, 1100, 1280, 1600]) {
  for (const query of ['?page=board&view=board', '?page=needs&view=needs', '?page=terminal&terminal=t1', '?page=terminal']) {
    await test(`only Glacier at ${width}, ${query}`, async page => {
      for (const selector of OLD) {
        assert.equal(await page.locator(selector).locator('visible=true').count(), 0, `${selector} is drawn`)
      }
    }, { width, query: query + '&lost=15' })
  }
}

/// The sidebar items lit, by their words.
const lit = page => page.locator('.g-shell [data-region="sidebar"] [aria-current="page"]').allInnerTexts()

await test('the sidebar lights the page shown, for every route', async page => {
  assert.deepEqual(await lit(page), ['Board'])
  await page.getByRole('link', { name: /^Needs you/ }).click()
  await page.waitForFunction(() => location.search.includes('view=needs'))
  assert.deepEqual(await lit(page), ['Needs you'])
  // A plain shell opened from the Agents list: no screen is lit, the shell's row is.
  await page.locator('.g-agent[data-terminal="t1"]').click()
  await page.waitForFunction(() => new URL(location.href).searchParams.get('terminal') === 't1')
  await page.waitForFunction(() => document.querySelector('.g-agent[data-terminal="t1"]')?.getAttribute('aria-current') === 'page')
  assert.deepEqual((await lit(page)).map(text => text.trim()), ['Shell · main'])
  await page.goBack()
  await page.waitForFunction(() => location.search.includes('view=needs'))
  assert.deepEqual(await lit(page), ['Needs you'])
}, { query: '?page=board&view=board' })

for (const [query, expected] of [['?page=terminal&terminal=t1', ['Shell · main']], ['?page=terminal', []], ['?page=plan&view=plan', ['Plan']]]) {
  await test(`an old link, ${query}, lights ${JSON.stringify(expected)}`, async page => {
    if (expected.length) await page.waitForFunction(() => document.querySelector('.g-shell [aria-current="page"]'))
    assert.deepEqual((await lit(page)).map(text => text.trim()), expected)
  }, { query })
}

await test('the runner in the sidebar opens its sheet: health, switch runner, Add a New Runner, Devices', async page => {
  await page.locator('.g-sb-foot [data-stop="runner"]').click()
  const sheet = page.locator('#runner-sheet')
  await sheet.waitFor()
  assert.equal(await sheet.locator('#runner-health').innerText(), 'Connected')
  assert.equal(await sheet.locator('#runner-picker').isVisible(), true)
  // Its options are drawn in the sheet: outside a modal dialog they could not be picked.
  await sheet.getByRole('combobox', { name: 'Switch Runner' }).click()
  await sheet.getByRole('option', { name: 'mini', exact: true }).click({ timeout: 5_000 })
  assert.deepEqual((await asked(page)).at(-1), ['runner', 'mini'])
  await sheet.locator('#show-devices').click()
  assert.equal(await sheet.isVisible(), false, 'the sheet stays over Devices')
  assert.deepEqual((await asked(page)).at(-1), ['devices'])
})

await test('Settings (and ⌘,) opens the account\'s sheet: who, Account, Saved Copies, Sign Out', async page => {
  await page.locator('.g-sb-foot [data-stop="settings"]').click()
  const sheet = page.locator('#settings')
  await sheet.waitFor()
  assert.equal(await sheet.locator('#who').innerText(), 'owner.with.a.long.address@example.com')
  for (const id of ['#show-account', '#show-saved-copies', '#sign-out-form button']) assert.equal(await sheet.locator(id).isVisible(), true, `${id} is not in Settings`)
  await sheet.getByRole('button', { name: 'Close' }).click()
  await sheet.waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+,')
  await sheet.waitFor()
})

// Report pictures only: Settings at each width, light and dark.
if (out) for (const width of [1280, 390]) await test(`Settings pictured at ${width}px`, async page => {
  if (width < 500) {
    await page.locator('.g-tab', { hasText: 'More' }).click()
    await page.locator('.g-more .ui-sidebar-item', { hasText: 'Settings' }).click()
  } else await page.locator('.g-sb-foot [data-stop="settings"]').click()
  await page.locator('#settings').waitFor()
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.screenshot({ path: join(out, `settings-${scheme}-${width}.png`) })
  }
}, { width })

await test('the palette runs what the old footer and head did: Workflow Runs, Keyboard Shortcuts, New Terminal, Add a New Runner', async page => {
  for (const [name, wanted] of [['Workflow Runs', ['tool', 'workflow']], ['Keyboard Shortcuts', ['tool', 'shortcuts']], ['Start Work', ['start work']], ['Add a New Runner', ['add runner']]]) {
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    await page.keyboard.type(name)
    await dialog.getByRole('option', { name: new RegExp(`^${name}`) }).first().click()
    await dialog.waitFor({ state: 'detached' })
    assert.deepEqual((await asked(page)).at(-1), wanted, name)
  }
})

// Workflow Runs is a page: its dialog is opened in place, so a sheet's width and margin must not reach it (ov-1760).
for (const width of [390, 768, 1024, 1280]) await test(`Workflow Runs fills the page at ${width}, and Cancel Run is outlined, not filled like Approve`, async page => {
  const cancel = page.locator('#workflow-runs').getByRole('button', { name: 'Cancel Run', exact: true })
  await cancel.waitFor()
  const { sheet, area } = await page.evaluate(() => {
    const at = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }
    return { sheet: at('#workflow-runs'), area: at('.g-page > .page') }
  })
  assert.deepEqual(sheet, area, 'Workflow Runs does not fill the page area')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page scrolls sideways')
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    const drawn = await page.evaluate(() => {
      const probe = document.createElement('p')
      probe.style.color = 'var(--danger-text)'
      document.body.append(probe)
      const danger = getComputedStyle(probe).color
      probe.remove()
      const of = kind => { const s = getComputedStyle(document.querySelector(`.workflow-action-${kind}`)); return { fill: s.backgroundColor, color: s.color, ring: s.boxShadow } }
      return { danger, approve: of('primary'), cancel: of('destructive') }
    })
    assert.equal(drawn.cancel.color, drawn.danger, `${scheme}: Cancel Run is not in the danger colour`)
    assert.equal(drawn.cancel.fill, 'rgba(0, 0, 0, 0)', `${scheme}: Cancel Run is filled`)
    assert.ok(drawn.cancel.ring.includes('inset'), `${scheme}: Cancel Run has no outline`)
    assert.notEqual(drawn.approve.fill, drawn.cancel.fill, `${scheme}: Approve is not filled`)
    if (out) await page.screenshot({ path: join(out, `workflow-approval-${scheme}-${width}.png`) })
  }
}, { width, query: '?page=workflow' })

// A ticket whose step lost its receipt is in no landing, so its own run is where a person ends it (ov-1760).
for (const width of [390, 768, 1024, 1280]) await test(`a lost step is resolved from its run at ${width}, with what each press does above it`, async page => {
  const runs = page.locator('#workflow-runs')
  const resolve = runs.getByRole('button', { name: 'Resolve Step', exact: true })
  const cancellation = runs.getByRole('button', { name: 'Resolve Cancellation', exact: true })
  await cancellation.waitFor()
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    if (out) await page.screenshot({ path: join(out, `workflow-lost-${scheme}-${width}.png`), fullPage: true })
  }
  const laid = await page.evaluate(() => {
    const at = n => { const r = n.getBoundingClientRect(); return { x: r.x, top: r.top, bottom: r.bottom, tag: n.tagName } }
    return { wide: document.documentElement.scrollWidth <= innerWidth, blocks: [...document.querySelectorAll('.workflow-repair')].map(b => [...b.children].map(at)) }
  })
  assert.ok(laid.wide, 'the page scrolls sideways')
  assert.deepEqual(laid.blocks.map(b => b.map(n => n.tag)), [['P', 'BUTTON'], ['P', 'LABEL', 'BUTTON']])
  const rows = laid.blocks.flat()
  for (const [i, row] of rows.entries()) {
    assert.equal(row.x, rows[0].x, 'the repairs do not share an edge')
    if (i) assert.ok(row.top >= rows[i - 1].bottom, 'a repair\u2019s sentence, box and button are not one under another')
  }
  await resolve.click()
  await runs.getByRole('status').filter({ hasText: 'resolve: ' }).waitFor()
  await runs.getByRole('textbox', { name: 'What You Checked' }).fill('Its processes have ended.')
  await cancellation.click()
  await runs.getByRole('status').filter({ hasText: 'resolve_cancellation: Its processes have ended.' }).waitFor()
}, { width, query: '?page=workflow&run=lost_cancellation' })

await test('the key map offers rebinding the app\'s own commands', async page => {
  await page.keyboard.press('Shift+?')
  await page.getByRole('dialog').getByRole('button', { name: 'Change Shortcuts…' }).click()
  assert.deepEqual((await asked(page)).at(-1), ['tool', 'shortcuts'])
})

await test('lost terminals: one line under Agents, not a row of Recover buttons; it opens their sheet', async page => {
  const line = page.locator('[data-stop="lost"]')
  assert.equal(await line.innerText(), '15 lost terminals')
  assert.equal(await page.locator('.g-page .lost-terminal').count(), 0)
  await line.click()
  await page.locator('#lost-sheet').waitFor()
}, { query: '?page=board&view=board&lost=15' })

await test('no lost terminals: no line', async page => {
  assert.equal(await page.locator('[data-stop="lost"]').count(), 0)
})

// The app's own states with no orchestrator: a card (page=ticket, no view), Engine, and Terminals named by a link
// keep the page the person opened; a chosen screen (view=) shows its page too.
for (const query of ['?orchestrator=none&terminals=none&page=ticket', '?orchestrator=none&terminals=none&page=terminal&terminal=t1', '?orchestrator=none&terminals=none&page=terminal&view=needs']) {
  await test(`first run, ${query.slice(34)}: the page the person opened stays visible`, async page => {
    assert.equal(await page.locator('.g-page').isVisible(), true, 'the pane hides the page just opened')
  }, { query })
}

await test('before a workspace there is only the page', async page => {
  assert.equal(await page.locator('.g-shell').getAttribute('data-sidebar'), 'none')
  assert.equal(await page.locator('.g-pane').count(), 0)
  assert.equal(await page.locator('.g-page #status').count(), 1)
}, { query: '?screen=status' })

// A reload on Needs you before the runner is connected (ov-1755): the status screen's Connect is the page, not
// held hidden behind Needs you.
await test('before a workspace, a URL naming Needs you still shows the status screen', async page => {
  assert.equal(await page.locator('.g-page #status').isVisible(), true, 'the status screen is hidden')
  assert.equal(await page.locator('.g-needs').count(), 0)
}, { query: '?screen=status&view=needs' })

await test('on Needs you the old page is held unshown, and Needs you has the page', async page => {
  await page.getByRole('link', { name: /^Needs you/ }).first().click()
  await page.waitForSelector('.g-page > .g-needs')
  assert.equal(await page.locator('.g-page #work').isVisible(), false, 'the old page shows behind Needs you')
  assert.equal(await page.locator('.g-page > .page #work').count(), 1, 'the old page was taken down')
  const needs = await page.locator('.g-needs').boundingBox()
  assert.ok(needs.height > 300, `Needs you is ${JSON.stringify(needs)}`)
})

// The app's own wiring of the pane to the page beside it (glacier-host.tsx, ov-1755): pane-part.mjs's harness wires its own.
await test('a question is the pane\'s card beside the Board, and one line while Needs you lists it', async page => {
  const card = '.g-shell [data-region="pane"] .g-question'
  const line = '.g-shell [data-region="pane"] .g-question-line'
  await page.waitForSelector(card)
  assert.equal(await page.locator(line).count(), 0)
  await page.locator('.g-shell [data-region="sidebar"]').getByText('Needs you').click()
  await page.waitForSelector(line)
  assert.equal(await page.locator(card).count(), 0)
  assert.equal(await page.locator('.g-needs .g-need').count(), 1)
  // Answered on Needs you: both clear.
  await page.locator('.g-needs').getByRole('button', { name: 'Yes' }).click()
  await page.waitForFunction(() => !document.querySelector('.g-question-line, .g-question, .g-needs .g-need'))
}, { query: '?asks=1' })

await test('a page the frame has no screen for (a terminal) shows on a phone, and Home still reaches the orchestrator', async page => {
  assert.equal(await page.locator('.g-page').isVisible(), true, 'the old page is hidden behind the orchestrator')
  assert.equal(await page.locator('.g-pane').count(), 0)
  await page.getByRole('link', { name: /Home/ }).click()
  await page.waitForFunction(() => location.search.includes('view=home'))
  assert.equal(await page.locator('.g-page').isHidden(), true)
  assert.equal(await page.locator('.g-pane').count(), 1)
}, { width: 390, query: '?page=terminal&terminal=t1' })

// A finished orchestrator's notification (ov-1926) comes down once its pane is on screen, not when the frame reads its
// thread behind another tab.
await test('a phone: a finished turn\'s notification stays while the Board shows, and goes once its pane does', async page => {
  await page.evaluate(() => {
    window.takenDown = []
    window.up = [['studio', 'seat'], ['studio', 't1'], ['mini', 'seat']]
    const getNotifications = async () => window.up.map(([runner, terminal]) => ({
      data: { pane: { runner, terminal } },
      close() { window.takenDown.push(`${runner} ${terminal}`); window.up = window.up.filter(([r, t]) => r !== runner || t !== terminal) },
    }))
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => ({ getNotifications }) } })
  })
  const closed = () => page.evaluate(() => window.takenDown)
  const again = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await again()
  await page.waitForTimeout(300)
  assert.deepEqual(await closed(), [], 'taken down with no pane on show')
  // A terminal's own page shows a pane too, but one whose connection is down shows nothing new.
  await page.evaluate(() => { window.shell.set({ linkLost: true }); window.openTerminal('t1') })
  await page.waitForTimeout(300)
  assert.deepEqual(await closed(), [], 'taken down with the connection down')
  await page.evaluate(() => window.shell.set({ linkLost: false }))
  await page.waitForFunction(() => window.takenDown.length > 0)
  assert.deepEqual(await closed(), ['studio t1'])
  await page.getByRole('link', { name: /Home/ }).click()
  await page.waitForFunction(() => window.takenDown.length > 1)
  assert.deepEqual(await closed(), ['studio t1', 'studio seat'])
  // One that comes while it is on show goes as the page is left; another runner's stays.
  await page.evaluate(() => { window.up.push(['studio', 'seat']) })
  await again()
  await page.waitForFunction(() => window.takenDown.length > 2)
  assert.deepEqual(await page.evaluate(() => window.up), [['mini', 'seat']])
  // Home seen once, then the Board: the pane is kept, unseen, so a turn finished since stays until Home shows again (ov-2025).
  await page.getByRole('link', { name: /Board/ }).click()
  await page.locator('.g-pane').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.g-pane').count(), 1, 'the Board no longer holds the pane: this checks nothing')
  await page.waitForTimeout(300)
  await page.evaluate(() => { window.takenDown = []; window.up.push(['studio', 'seat']) })
  await again()
  await page.waitForTimeout(300)
  assert.deepEqual(await closed(), [], 'taken down behind the Board')
  await page.getByRole('link', { name: /Home/ }).click()
  await page.waitForFunction(() => window.takenDown.length > 0)
  assert.deepEqual(await closed(), ['studio seat'])
}, { width: 390, query: '?page=board&view=board' })

// What `up` names is on the lock screen: `window.up` holds what still is.
const notify = (page, up) => page.evaluate(up => {
  window.up = up
  const getNotifications = async () => window.up.map(n => ({ data: n.data, close() { window.up = window.up.filter(other => other !== n) } }))
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => ({ getNotifications }) } })
}, up)
const still = page => page.evaluate(() => window.up.map(n => n.name))
const landed = (...tickets) => ({ landed: tickets.map(ticket => ({ runner: 'studio', workspace: 'delivery', ticket })) })
const RED = { name: 'red', data: { red: { runner: 'studio', workspace: 'delivery' } } }

// The frame keeps the landings topic open on every screen, so only the page on screen says anyone read the news (ov-1926).
await test('a phone: Main is red and Landed stay while the frame reads the landings, and go once Landings shows', async page => {
  const theirs = { name: 'theirs', data: { red: { runner: 'mini', workspace: 'delivery' } } }
  const news = [RED, { name: 'landed', data: landed('a', 'b') }, theirs]
  await notify(page, news)
  // Read again behind the Board, as after events were missed.
  const before = await page.evaluate(() => window.reads.length)
  await page.evaluate(() => window.tell({ kind: 'events_missed' }))
  await page.waitForFunction(n => window.reads.slice(n).includes('landing.list'), before)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForTimeout(300)
  assert.deepEqual(await still(page), ['red', 'landed', 'theirs'], 'taken down behind the Board')
  await page.keyboard.press('g')
  await page.keyboard.press('l')
  await page.waitForSelector('.g-landings')
  await page.waitForFunction(() => window.up.length === 1)
  assert.deepEqual(await still(page), ['theirs'])
  // Home hides Landings without taking it down, and the way from there to the Board passes it.
  await page.getByRole('link', { name: /Home/ }).click()
  await page.locator('.g-landings').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.g-landings').count(), 1, 'Home no longer holds the page: this checks nothing')
  await notify(page, news)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.getByRole('link', { name: /Board/ }).click()
  await page.waitForSelector('.g-landings', { state: 'detached' })
  await page.waitForTimeout(300)
  assert.deepEqual(await still(page), ['red', 'landed', 'theirs'], 'taken down behind Home')
}, { width: 390, query: '?page=board&view=board&news=1' })

await test('a landing\'s notification goes once its ticket shows, not when the ticket is read in the background', async page => {
  const one = { name: 'one', data: landed('a') }
  await page.waitForSelector('.g-ticket-page')
  await notify(page, [one, { name: 'two', data: landed('a', 'b') }, RED])
  const turn = to => page.evaluate(to => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: to })
    document.dispatchEvent(new Event('visibilitychange'))
  }, to)
  await turn('visible')
  await page.waitForFunction(() => window.up.length === 2)
  assert.deepEqual(await still(page), ['two', 'red'])
  await turn('hidden')
  await notify(page, [one])
  const before = await page.evaluate(() => window.reads.length)
  await page.evaluate(() => window.tell({ kind: 'task_changed', task: 'a' }))
  await page.waitForFunction(n => window.reads.slice(n).includes('a'), before)
  await page.waitForTimeout(300)
  assert.deepEqual(await still(page), ['one'], 'taken down with the window in the background')
  await turn('visible')
  await page.waitForFunction(() => window.up.length === 0)
}, { query: '?page=board&view=board&ticket=a&news=1' })

await test('from a terminal (no view named), Board in the sidebar brings the Board back', async page => {
  assert.equal(await page.locator('.g-sb-group a[aria-current="page"]').count(), 0, 'a terminal lights a screen')
  await page.locator('.g-sb-group a', { hasText: 'Board' }).click()
  await page.waitForFunction(() => location.search.includes('view=board'))
  await page.waitForFunction(() => window.asked.some(a => a[0] === 'follow' && a[1] === 'board'), null, { timeout: 5_000 })
  assert.equal(await page.locator('.g-sb-group a[aria-current="page"]').innerText().then(t => t.split('\n')[0]), 'Board')
}, { width: 1280, query: '?page=terminal&terminal=t1' })

for (const width of [390, 1100, 1280]) {
  await test(`no sideways scroll at ${width}`, async page => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page scrolls sideways')
  }, { width })
}

await browser.close()
finish(failures)
