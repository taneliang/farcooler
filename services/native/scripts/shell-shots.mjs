#!/usr/bin/env node
// The app's frame (ov-2025) in its own React Native tree, through
// react-native-web (`npx expo export --platform web`), in headless Chromium,
// on the stand-in runner (src/fixture.ts):
//
// - at 390, 744, 1024 and 1280 px, light and dark, with a screenshot of each:
//   where the navigation and the orchestrator are, and how wide;
// - a phone's orchestrator is full screen, from its tab, and a page's tab
//   takes it away again; a ticket opened beside a docked one leaves it there;
// - turning the window keeps the conversation: the same list, what is typed,
//   and the line at the top of the view, docked, full screen and hidden;
// - the Board has a phone's rows where the page is that narrow, and its groups'
//   heads stick; turning the window keeps its tab and its list.
//
//   npx expo export --platform web --output-dir DIR
//   node scripts/shell-shots.mjs DIR --out SHOTS
//
// Not a device: the layout is react-native-web's flexbox and the text is
// Chromium's. On a Simulator: scripts/ios-shell-shots.sh.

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

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.ttf': 'font/ttf' }
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
const failures = []

async function open(width, height, colorScheme = 'light', at = 'needs') {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${origin}/${at}`)
  await page.getByTestId('nav-Needs').waitFor({ timeout: 60_000 })
  await page.waitForTimeout(500)
  return { context, page, errors }
}
async function test(name, run) {
  try { await run(); console.log(`ok   ${name}`) } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.message).split('\n').slice(0, 6).join(' ')}`)
  }
}
const pane = page => page.getByTestId('pane-box')
const boxOf = async locator => { const b = await locator.boundingBox(); return b && Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v)])) }
/// Where the frame's two boxes are, null for one that is hidden.
const frame = page => page.evaluate(() => {
  const at = node => { const r = node.getBoundingClientRect(); return r.width ? { left: Math.round(r.left), width: Math.round(r.width) } : null }
  const pane = document.querySelector('[data-testid="g-pane"]')
  return { page: at(document.querySelector('[data-testid="g-page"]')), pane: pane && at(pane), sideways: document.documentElement.scrollWidth > innerWidth }
})

/// Whether any of the navigation's words are cut off.
const cut = page => page.evaluate(() => [...document.querySelectorAll('[data-testid^="nav-"] *')].some(n => n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight + 1))
/// Where the orchestrator's head ends, and whether the page's ends there too.
const heads = page => page.evaluate(() => {
  // The nearest line under the title: its own box's, or (the page's header) that of a background beside it.
  const end = (box, title) => {
    const words = [...document.querySelectorAll(`[data-testid="${box}"] [role="heading"], [data-testid="${box}"] h1`)].find(n => n.textContent === title)
    for (let n = words; n; n = n.parentElement) {
      const lined = [n, ...n.querySelectorAll('*')].find(m => parseFloat(getComputedStyle(m).borderBottomWidth) > 0)
      if (lined) return Math.round(lined.getBoundingClientRect().bottom)
    }
    return null
  }
  const bottom = end('g-pane', 'Orchestrator')
  return { bottom, level: bottom !== null && end('g-page', 'Needs you') === bottom }
})

// Width, height, the navigation's width, the docked orchestrator's.
const SIZES = [[390, 844, 0, null], [744, 1133, 72, 340], [1024, 1366, 72, 360], [1280, 800, 232, 456]]
const sizes = async colorScheme => {
  for (const [width, height, side, dock] of SIZES) {
    await test(`${width} x ${height}, ${colorScheme}`, async () => {
      const { context, page, errors } = await open(width, height, colorScheme)
      const nav = await boxOf(page.getByTestId('nav-Needs'))
      assert.ok(nav.height >= 44 && nav.width >= 44, `a tab is ${nav.width} x ${nav.height}`)
      assert.match(await page.getByTestId('nav-Needs').textContent(), /^Needs you\d+$/, 'Needs you says how many wait')
      const now = await frame(page)
      assert.equal(now.sideways, false)
      if (dock === null) {
        assert.deepEqual(now, { page: { left: 0, width }, pane: null, sideways: false })
        assert.ok(nav.y > height - 80, `the tabs are at the foot: ${JSON.stringify(nav)}`)
        await page.screenshot({ path: join(out, `native-${width}-needs-${colorScheme}.png`) })
        await page.getByTestId('nav-orchestrator').tap()
        await pane(page).waitFor()
        assert.deepEqual(await frame(page), { page: null, pane: { left: 0, width }, sideways: false })
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(out, `native-${width}-orchestrator-${colorScheme}.png`) })
        await page.getByTestId('nav-Board').tap()
        await page.waitForTimeout(300)
        assert.deepEqual((await frame(page)).pane, null, 'a page is not left covered')
        await page.screenshot({ path: join(out, `native-${width}-board-${colorScheme}.png`) })
      } else {
        assert.deepEqual([now.page, now.pane], [{ left: side, width: width - side - dock }, { left: width - dock, width: dock }])
        assert.equal(await page.getByTestId('nav-orchestrator').count(), 0)
        // From 1280 px each item is a row as wide as the sidebar; on the rail, a square with its words whole.
        assert.ok(side === 232 ? nav.width > 200 && nav.height === 44 : nav.width < 72, `Needs you's item: ${JSON.stringify(nav)}`)
        assert.equal(await cut(page), false, "the navigation's words are cut off")
        assert.deepEqual(await heads(page), { bottom: 64, level: true }, "the page's head and the orchestrator's end at one line")
        await page.screenshot({ path: join(out, `native-${width}-needs-${colorScheme}.png`) })
        await page.getByTestId('nav-Board').tap()
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(out, `native-${width}-board-${colorScheme}.png`) })
        await page.getByText('Native app: the session key in the Keystore').first().tap()
        await page.getByText("a ticket's page is not in the spike").waitFor()
        assert.equal((await frame(page)).pane.width, dock, 'the pane stays beside the ticket')
      }
      assert.deepEqual(errors, [])
      await context.close()
    })
  }
}

const onItsSide = () => test('a phone on its side has the rail, with the orchestrator in it', async () => {
  const { context, page } = await open(594, 368)
  const nav = await boxOf(page.getByTestId('nav-Needs'))
  assert.ok(nav.x < 72 && nav.height >= 44 && nav.y < 120)
  await page.getByTestId('nav-orchestrator').tap()
  assert.deepEqual((await frame(page)).pane, { left: 72, width: 594 - 72 })
  await context.close()
})

const turning = () => test('turning the window keeps the conversation, what is typed and the line being read', async () => {
  const { context, page, errors } = await open(744, 1133)
  await pane(page).fill('half a thought')
  /// The pane's list, and the text at its top edge.
  const read = () => page.evaluate(() => {
    const list = [...document.querySelectorAll('[data-testid="g-pane"] *')].find(n => n.scrollHeight > n.clientHeight + 50 && getComputedStyle(n).overflowY !== 'visible' && n.tagName !== 'TEXTAREA')
    // Down to the element that holds the lines.
    const lines = node => { while (node.children.length === 1) node = node.firstElementChild; return [...node.children] }
    const top = list.getBoundingClientRect().top
    const rows = lines(list).map(n => ({ r: n.getBoundingClientRect(), n })).filter(({ r }) => r.height && r.bottom > top + 1).sort((a, b) => a.r.top - b.r.top)
    const same = list === (window.__list ??= list)
    const { r, n } = rows[0]
    return { from: Math.round(list.scrollTop), text: n.textContent.slice(0, 40), through: (top - r.top) / r.height, height: r.height, same }
  })
  const toHalf = async () => { const { through, height } = await read(); return (0.5 - through) * height }
  const turn = async (width, height) => { await page.setViewportSize({ width, height }); await page.waitForTimeout(900) }
  assert.equal((await read()).from, 0)
  await turn(1133, 744)
  assert.equal((await read()).from, 0, 'at the newest line it stays there')
  await turn(744, 1133)
  await page.evaluate(() => { window.__list.scrollTop = 900 })
  await page.waitForTimeout(400)
  await page.evaluate(() => { window.__list.scrollTop = 1500 })
  await page.waitForTimeout(400)
  // Halfway down a line, so a pixel's rounding can't make the next one the top.
  await page.evaluate(by => { window.__list.scrollTop += by }, await toHalf())
  await page.waitForTimeout(400)
  const was = await read()
  const same = async what => {
    const now = await read()
    assert.deepEqual([now.text, now.same], [was.text, true], `${what}: ${JSON.stringify({ was, now })}`)
    assert.ok(Math.abs(now.through - was.through) < 0.25, `${what}: ${JSON.stringify({ was, now })}`)
  }
  for (const [width, height] of [[1133, 744], [744, 1133], [1280, 800], [744, 1133]]) { await turn(width, height); await same(`${width} x ${height}`) }
  // Under 744 the page has the window; asked for, the orchestrator is where it was, and so it is docked again.
  await turn(390, 844)
  assert.equal((await frame(page)).pane, null)
  await page.getByTestId('nav-orchestrator').tap()
  await page.waitForTimeout(900)
  await same('full screen')
  await turn(744, 1133)
  await same('docked again')
  assert.equal(await pane(page).inputValue(), 'half a thought')
  assert.deepEqual(errors, [])
  await context.close()
})

const board = () => test("the Board follows the page's width, and keeps its tab and its list", async () => {
  const { context, page, errors } = await open(744, 1133, 'light', 'board')
  const list = page.getByTestId('board-list')
  const row = list.getByRole('button').first()
  await row.waitFor()
  const read = async () => ({
    row: (await boxOf(row)).height, id: await list.getByText(/^ov-\d+$/).count() > 0,
    tab: await page.locator('[role="tab"][aria-selected="true"][data-testid^="tab-"]').textContent(),
    same: await list.evaluate(node => node === (window.__board ??= node)),
  })
  const first = await read()
  await page.locator('[data-testid^="tab-"][aria-selected="false"]').first().tap()
  await row.waitFor()
  const { tab } = await read()
  assert.ok(tab && tab !== first.tab, `another tab shows: ${tab}`)
  await list.evaluate(node => { window.__board = node })
  const phone = { row: 48, id: false, tab, same: true }
  const tablet = { row: 44, id: true, tab, same: true }
  assert.deepEqual(await read(), phone, '744: beside the orchestrator the page is a phone wide')
  for (const [width, height, want] of [[1133, 744, tablet], [744, 1133, phone], [1024, 1366, tablet], [390, 844, phone]]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(500)
    assert.deepEqual(await read(), want, `${width} x ${height}`)
  }
  // Gone to another screen and back, the tab is where it was; the first tab's heads stick.
  await page.getByTestId('nav-Needs').tap()
  await page.getByTestId('nav-Board').tap()
  await row.waitFor()
  assert.equal((await read()).tab, tab)
  await page.locator('[data-testid^="tab-"]').first().tap()
  await row.waitFor()
  await list.evaluate(node => { node.scrollTop = 420 })
  await page.waitForTimeout(400)
  // The first four tickets need the person; the rows scrolled to are in progress.
  const top = await list.evaluate(node => { const r = node.getBoundingClientRect(); return document.elementFromPoint(r.left + 24, r.top + 24).textContent })
  assert.match(top, /^In progress/, 'the head of the group being read is at the top')
  await page.screenshot({ path: join(out, 'native-390-board-scrolled-light.png') })
  assert.deepEqual(errors, [])
  await context.close()
})

// Side by side: each has its own browser context.
await Promise.all([sizes('light'), sizes('dark'), onItsSide(), turning(), board()])
await browser.close()
server.close()
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1) }
console.log('shell-shots: passed')
