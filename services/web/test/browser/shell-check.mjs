#!/usr/bin/env node
// Glacier's frame as the app mounts it (ov-1742), in Chromium, over index.html's
// parked pages (shell-harness.ts): the app's real boot path (`mountFrame`
// from glacier-host.tsx) with the old pages hosted in the frame.
//
// - the old Board, the old orchestrator pane and the account's controls sit in
//   the frame's page and pane slots, and the sidebar is the frame's;
// - a click on Needs you, ⌘K's palette and G then P move the frame by
//   `history.pushState`, with no reload (a mark on `window` survives), and
//   each asks the old pages to follow, once, with the route's screen;
// - before a workspace is shown (the sign-in and status screens) there is
//   only the page: no sidebar, no pane, no tab bar;
// - at 390, 1100 and 1280 px: no sideways scroll, no page error.
//
//   node test/browser/shell-check.mjs
//
// Chromium comes from playwright-core (CHROME_PATH overrides it).

import assert from 'node:assert/strict'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

import { harnessHtml, styles } from '../../scripts/styles.mjs'

const origin = 'https://shell.test'
const html = harnessHtml().replaceAll('{{app.css}}', '/app.css').replaceAll('{{app.js}}', '/shell.js')
const css = styles().toString()
const bundle = await build({
  entryPoints: ['test/browser/shell-harness.ts'], bundle: true, write: false, format: 'esm', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const failures = []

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

await test('the old pages sit in the frame\'s slots', async page => {
  assert.equal(await page.locator('.g-page #work').count(), 1)
  assert.equal(await page.locator('.g-page #board').count(), 1)
  assert.equal(await page.locator('.g-page #bar-count').count(), 1)
  assert.equal(await page.locator('.g-pane #workspace-side').count(), 1)
  assert.equal(await page.locator('.g-shell [data-region="sidebar"]').count(), 1)
  assert.equal(await page.locator('.sidebar').count(), 0, 'the old sidebar is still drawn')
  assert.equal(await page.locator('#page-title').innerText(), 'Board')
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
}, { query: '?orchestrator=none&terminals=none&page=terminals' })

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
}, { query: '?orchestrator=none&terminals=none&page=terminals' })

await test('a workspace with terminals and no orchestrator is past its first run: its landing shows, with the runner and its Commands', async page => {
  assert.notEqual(await page.locator('.g-shell').getAttribute('data-pane'), 'takeover')
  assert.equal(await page.locator('.g-page').isVisible(), true, 'the pane hides a workspace\'s terminals')
  assert.equal(await page.locator('.g-page #show-commands').isVisible(), true)
}, { query: '?orchestrator=none&page=terminals' })

// The app's own states with no orchestrator: a card (page=ticket, no view), Engine, and Terminals named by a link
// keep the page the person opened; a chosen screen (view=) shows its page too.
for (const query of ['?orchestrator=none&terminals=none&page=ticket', '?orchestrator=none&terminals=none&page=engine', '?orchestrator=none&terminals=none&page=terminals&terminal=t1', '?orchestrator=none&terminals=none&page=terminals&view=needs']) {
  await test(`first run, ${query.slice(34)}: the page the person opened stays visible`, async page => {
    assert.equal(await page.locator('.g-page').isVisible(), true, 'the pane hides the page just opened')
  }, { query })
}

await test('before a workspace there is only the page', async page => {
  assert.equal(await page.locator('.g-shell').getAttribute('data-sidebar'), 'none')
  assert.equal(await page.locator('.g-pane').count(), 0)
  assert.equal(await page.locator('.g-page #status').count(), 1)
}, { query: '?screen=status' })

await test('a page the frame has no screen for (Terminals) shows on a phone, and Home still reaches the orchestrator', async page => {
  assert.equal(await page.locator('.g-page').isVisible(), true, 'the old page is hidden behind the orchestrator')
  assert.equal(await page.locator('.g-pane').count(), 0)
  await page.getByRole('link', { name: /Home/ }).click()
  await page.waitForFunction(() => location.search.includes('view=home'))
  assert.equal(await page.locator('.g-page').isHidden(), true)
  assert.equal(await page.locator('.g-pane').count(), 1)
}, { width: 390, query: '?page=terminals' })

for (const width of [390, 1100, 1280]) {
  await test(`no sideways scroll at ${width}`, async page => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page scrolls sideways')
  }, { width })
}

await browser.close()
if (failures.length) {
  console.error(`${failures.length} failed: ${failures.join('; ')}`)
  process.exit(1)
}
