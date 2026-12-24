#!/usr/bin/env node
// A screen that fails to draw (ov-2103, src/faults/), in the app's own React
// Native tree through react-native-web, in headless Chromium, on the stand-in
// runner (src/fixture.ts), with a screenshot of each:
//
// - the Board fails: a sentence, Try Again and a way out are where it was, the
//   navigation is still there, and Try Again draws it once it can;
// - the orchestrator fails: a phone's leads to Needs you, and a docked one
//   leaves the page beside it as it was;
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
/// What is on screen says what it should, and nothing of the error.
async function says(page, sentence) {
  await failed(page).waitFor({ timeout: 5000 })
  assert.ok((await failed(page).innerText()).includes(sentence), await failed(page).innerText())
  assert.doesNotMatch(await page.locator('body').innerText(), /SENTINEL|TypeError/)
}

try {
  for (const scheme of ['light', 'dark']) {
    const page = await open(390, 844, scheme)
    await breaks(page, 'board-list')
    await page.getByTestId('nav-Board').click()
    await says(page, 'Something went wrong, so this can’t be shown.')
    assert.ok(await page.getByTestId('nav-Needs').isVisible(), 'the navigation is still there')
    await shot(page, `board-${scheme}`)
    await page.getByTestId('screen-again').click()
    await says(page, 'Something went wrong')
    await page.getByTestId('screen-back').click()
    await failed(page).waitFor({ state: 'hidden', timeout: 5000 })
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
    assert.match(text, /The “Board” screen couldn’t be shown: TypeError\n3 times/)
    assert.match(text, /The orchestrator screen couldn’t be shown: TypeError\nOnce/)
    assert.doesNotMatch(text, /SENTINEL/)
    await faults.scrollIntoViewIfNeeded()
    await shot(page, `account-${scheme}`)
    await page.context().close()
    console.log(`ok   a phone, ${scheme}`)
  }

  const wide = await open(1280, 800)
  await breaks(wide, 'pane')
  await wide.setViewportSize({ width: 700, height: 800 })
  await wide.setViewportSize({ width: 1280, height: 800 })
  await says(wide, 'Something went wrong')
  assert.equal(await wide.getByTestId('screen-back').count(), 0, 'the page beside a docked one is the way out')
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
