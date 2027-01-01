#!/usr/bin/env node
// How the chat moves over the work (ov-2271), in headless Chromium: a test build's web export on the stand-in runner, at an
// open iPhone Duo's size. The chat is opened and closed by tap and by drag, on a long conversation at rest and while the
// orchestrator writes, and each move says what it was like (src/test-setup/slides.ts).
//
//   FC_TEST_BUILD=1 npx expo export --platform web --output-dir DIR
//   node scripts/slide-walk.mjs DIR [--times 3] [--slow 4] [--report]
//
// What is held to is what a browser can say of the app's own code: no row of the conversation is drawn while it moves,
// nothing in it changes or is laid out from the first frame of opening, and nothing is drawn in it while it is down. The
// strip under it doesn't change as it moves either (ov-2301). Its
// frames are said too, with the processor slowed by `--slow`, and judge nothing: here a finger is followed by JavaScript,
// and on a phone by native code (modules/fc-device), which scripts/ios-frame and parts-walk.mjs time.
// `--report` says it all and fails for nothing: for a build from before.

import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')
const said = (name, or) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : or
const dir = resolve(process.argv[2]), times = Number(said('--times', 3)), slow = Number(said('--slow', 4)), report = process.argv.includes('--report')

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ttf': 'font/ttf' }
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
const SIZE = { width: 669, height: 951 }

const failures = []
const middle = list => [...list].sort((a, b) => a - b)[list.length >> 1]

async function walk(writing) {
  const context = await browser.newContext({ viewport: SIZE, hasTouch: true, isMobile: true, deviceScaleFactor: 1 })
  const page = await context.newPage(), cdp = await context.newCDPSession(page)
  await page.goto(`http://127.0.0.1:${server.address().port}/slide${writing ? '-writing' : ''}`, { timeout: 60_000 })
  await page.getByTestId('pane-thread').waitFor({ state: 'attached', timeout: 60_000 })
  // With no runner the app goes on to signing in, in the work. The chat is had from there.
  await page.waitForTimeout(1500)
  await page.locator('[data-testid="strip-chat"]:visible').last().tap()
  await page.waitForTimeout(1500)
  // What changes in the conversation, and each box in it that takes another size, by when.
  await page.evaluate(() => {
    const chat = document.querySelector('[data-testid="chat-column"]'), thread = document.querySelector('[data-testid="pane-thread"]')
    window.fc = { changed: [], sized: [], strip: [], from: 0 }
    new MutationObserver(list => window.fc.strip.push(...list.filter(({ target }) => target.parentElement?.closest('[data-testid="strip-line"]')).map(() => performance.now()))).observe(document.querySelector('[data-testid="work"]'), { subtree: true, characterData: true })
    new MutationObserver(list => window.fc.changed.push(...list.map(() => performance.now()))).observe(chat, { subtree: true, childList: true, characterData: true })
    new ResizeObserver(() => window.fc.sized.push(performance.now())).observe(thread)
  })
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow })
  const last = async () => JSON.parse(await page.getByTestId('slide-said').textContent())
  const on = id => page.locator(`[data-testid="${id}"]:visible`).last()
  const drag = async (id, by) => {
    const { x, y, width, height } = await on(id).boundingBox(), at = { x: x + width / 3, y: y + height / 2 }
    const touch = (type, to) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: to === undefined ? [] : [{ x: at.x, y: at.y + to }] })
    await touch('touchStart', 0)
    for (let i = 1; i <= 20; i++) { await touch('touchMove', by * i / 20); await page.waitForTimeout(16) }
    await touch('touchEnd')
  }
  const moves = {
    'close by tap': () => on('to-work').tap(), 'open by tap': () => on('strip-chat').tap(),
    'close by drag': () => drag('chat-head', SIZE.height * 0.5), 'open by drag': () => drag('strip', -SIZE.height * 0.5),
  }
  const all = Object.fromEntries(Object.keys(moves).map(name => [name, []]))
  for (let i = 0; i < times; i++) for (const [name, move] of Object.entries(moves)) {
    const before = (await last()).n
    // From its first frame that shows, to where it was going.
    await page.evaluate(() => {
      const chat = document.querySelector('[data-testid="front"]'), { fc } = window
      Object.assign(fc, { changed: [], sized: [], strip: [], from: 0, to: 0, rests: null })
      const top = () => { const { display, visibility } = getComputedStyle(chat); return display === 'none' || visibility === 'hidden' ? null : chat.getBoundingClientRect().top }
      let was = top(), before = 0
      // By the clock: a frame's own time can be before what was done just ahead of it.
      const look = () => {
        const now = top(), at = performance.now()
        // Seen a frame late: by the one in which it is found at its end it has stopped, and the conversation catches up.
        if (now !== was) { fc.from ||= at; fc.to = before; was = now }
        before = at
        fc.looking = requestAnimationFrame(look)
      }
      fc.looking = requestAnimationFrame(look)
    })
    const down = name.startsWith('close')
    await move()
    await page.waitForFunction(n => JSON.parse(document.querySelector('[data-testid="slide-said"]').textContent).n > n, before, { timeout: 10_000 })
    const slid = await last()
    const { changed, sized, strip } = await page.evaluate(() => {
      const { fc } = window, within = list => list.filter(at => at > fc.from && at < fc.to).length
      cancelAnimationFrame(fc.looking)
      return { changed: within(fc.changed), sized: within(fc.sized), strip: within(fc.strip) }
    })
    if (slid.up === down) failures.push(`${name}: it went ${slid.up ? 'up' : 'down'}`)
    let resting = 0
    if (down) {
      await page.evaluate(() => { window.fc.changed = [] })
      await page.waitForTimeout(600)
      resting = await page.evaluate(() => window.fc.changed.length)
    } else await page.waitForTimeout(400)
    all[name].push({ ...slid, changed, sized, strip, resting })
  }
  for (const [name, list] of Object.entries(all)) {
    const most = key => Math.max(...list.map(each => each[key]))
    const line = `${writing ? 'writing' : 'at rest'}, ${name}`
    console.log(`${line}: ${middle(list.map(e => e.frames))} frames, ${middle(list.map(e => e.missed))} missed, longest ${middle(list.map(e => e.longestMs)).toFixed(0)} ms; most ${most('drawn')} rows drawn, ${most('changed')} changes and ${most('sized')} new sizes as it moved, ${most('strip')} changes in the strip, ${most('resting')} changes in 0.6 s down`)
    for (const key of ['drawn', 'changed', 'sized', 'strip', 'resting']) if (most(key)) failures.push(`${line}: ${most(key)} ${key}`)
  }
  await context.close()
}
for (const writing of [false, true]) await walk(writing)
await browser.close()
server.close()
if (failures.length && !report) { console.error(failures.map(each => `failed: ${each}`).join('\n')); process.exit(1) }
