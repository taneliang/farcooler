#!/usr/bin/env node
// A screen that fails to draw (ov-2103, src/faults/), in the app's own React
// Native tree through react-native-web, in headless Chromium, on the stand-in
// runner (src/fixture.ts), with a screenshot of each:
//
// - the Board fails: a sentence, Try Again and a way out are where it was, the
//   navigation is still there, and Try Again draws it once it can;
// - the orchestrator fails: a phone's leads to Needs you, and a docked one
//   leaves the page beside it as it was;
// - docked, a failed page or pane fills no button, as a question in the other
//   may have the window's one filled one (ov-1751); a phone's Try Again is filled;
// - the app fails: a sentence and Try Again, which starts it again;
// - Account lists each once, with how often, and none of its message.
//
//   npx expo export --platform web --output-dir DIR
//   node scripts/failed-screen-shots.mjs DIR --out SHOTS
//
// The bundle is served with each `testID` asking `window.__drawn` for its
// value, which throws while that one is to be broken. Not a device: the
// stack there is the system's.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

// The web client's own browser: this package has none.
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')
const dir = resolve(process.argv[2])
const out = resolve(process.argv[process.argv.indexOf('--out') + 1])
mkdirSync(out, { recursive: true })

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' }
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  const body = readFileSync(path)
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' })
    .end(extname(path) === '.js' ? body.toString().replace(/testID:("[\w-]+"|`[^`]+`)/g, 'testID:window.__drawn($1)') : body)
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})

async function open(width, height, colorScheme = 'light') {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  const page = await context.newPage()
  await page.addInitScript(() => {
    window.__broken = null
    window.__drawn = id => { if (window.__broken && id.startsWith(window.__broken)) throw new TypeError('SENTINEL'); return id }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}/needs`)
  await page.getByTestId('nav-Needs').waitFor({ timeout: 30_000 })
  return page
}
const breaks = (page, id) => page.evaluate(broken => { window.__broken = broken }, id)
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`) })
const failed = page => page.getByTestId('screen-failed')
/// How many of the buttons that can be pressed are filled, and whether Try Again is one: filled is the accent, as a phone's Try Again is. The kit's has its fill on the box round it.
const accents = {}
async function fills(page, scheme) {
  const color = id => page.getByTestId(id).evaluate(el => getComputedStyle(el).backgroundColor)
  accents[scheme] ??= await color('screen-again')
  const filled = await page.evaluate(is => [...document.querySelectorAll('[role=button]:not([disabled])')].filter(el => el.checkVisibility() && [el, el.parentElement].some(at => getComputedStyle(at).backgroundColor === is)).length, accents[scheme])
  return { again: await color('screen-again') === accents[scheme], filled }
}
/// What is on screen says what it should, and nothing of the error.
async function says(page, sentence) {
  await failed(page).waitFor({ timeout: 5000 })
  assert.ok((await failed(page).innerText()).includes(sentence), await failed(page).innerText())
  assert.doesNotMatch(await page.locator('body').innerText(), /SENTINEL|TypeError/)
}

try {
  // Light and dark side by side: neither reads the other's page.
  await Promise.all(['light', 'dark'].map(async scheme => {
    const page = await open(390, 844, scheme)
    await breaks(page, 'board-list')
    await page.getByTestId('nav-Board').click()
    await says(page, 'Something went wrong, so this can’t be shown.')
    assert.ok(await page.getByTestId('nav-Needs').isVisible(), 'the navigation is still there')
    assert.deepEqual(await fills(page, scheme), { again: true, filled: 1 }, 'a phone\'s one filled button')
    await shot(page, `board-${scheme}`)
    await page.getByTestId('screen-again').click()
    await says(page, 'Something went wrong')
    await page.getByTestId('screen-back').click()
    await failed(page).waitFor({ state: 'hidden', timeout: 5000 })
    // Its tab is as it was left, so it isn't tried a third time by itself (ov-2091).
    await page.getByTestId('nav-Board').click()
    await says(page, 'Something went wrong')
    await breaks(page, null)
    await page.getByTestId('screen-again').click()
    await page.getByTestId('board-list').waitFor({ timeout: 5000 })

    await breaks(page, 'pane')
    await page.getByTestId('nav-orchestrator').click()
    await says(page, 'Something went wrong')
    await shot(page, `orchestrator-${scheme}`)
    await page.getByTestId('screen-back').click()
    await failed(page).waitFor({ state: 'hidden', timeout: 5000 })
    await breaks(page, null)

    await page.getByTestId('nav-Home').click()
    await page.getByText('Account', { exact: true }).last().click()
    const faults = page.getByTestId('account-faults')
    await faults.waitFor({ timeout: 5000 })
    const text = await faults.innerText()
    assert.match(text, /The “Board” screen couldn’t be shown: TypeError\n2 times/)
    assert.match(text, /The orchestrator screen couldn’t be shown: TypeError\nOnce/)
    assert.doesNotMatch(text, /SENTINEL/)
    await faults.scrollIntoViewIfNeeded()
    await shot(page, `account-${scheme}`)
    await page.context().close()
    console.log(`ok   a phone, ${scheme}`)

    for (const width of [768, 1024, 1280]) {
      const docked = await open(width, 800, scheme)
      await breaks(docked, 'board-list')
      await docked.getByTestId('nav-Board').click()
      await says(docked, 'Something went wrong')
      assert.deepEqual(await fills(docked, scheme), { again: false, filled: 1 }, `${width}: the pane's question alone is filled`)
      await shot(docked, `board-${width}-${scheme}`)
      // Turned to a phone's width the page has the window to itself.
      await docked.setViewportSize({ width: 390, height: 800 })
      await docked.waitForFunction(is => getComputedStyle(document.querySelector('[data-testid=screen-again]')).backgroundColor === is, accents[scheme], { timeout: 5000 })
      await docked.context().close()
    }
    console.log(`ok   a page beside the docked pane, ${scheme}`)
  }))

  const wide = await open(1280, 800)
  await breaks(wide, 'pane')
  await wide.setViewportSize({ width: 700, height: 800 })
  await wide.setViewportSize({ width: 1280, height: 800 })
  await says(wide, 'Something went wrong')
  assert.equal(await wide.getByTestId('screen-back').count(), 0, 'the page beside a docked one is the way out')
  assert.equal((await fills(wide, 'light')).again, false)
  await shot(wide, 'docked')
  await wide.getByTestId('nav-Board').click()
  await wide.getByTestId('board-list').waitFor({ timeout: 5000 })
  console.log('ok   a docked orchestrator')

  const app = await open(390, 844)
  await breaks(app, 'nav-')
  await app.getByTestId('nav-Board').click()
  await says(app, 'Far Cooler couldn’t be shown.')
  await shot(app, 'app')
  await breaks(app, null)
  await app.getByTestId('screen-again').click()
  await app.getByTestId('nav-Needs').waitFor({ timeout: 5000 })
  console.log('ok   the app itself')
} finally {
  await browser.close()
  server.close()
}
