#!/usr/bin/env node
// The Board's table (ov-2357) in the app's web export, with Chromium: at each size the columns it has with nothing opened and
// beside a ticket, and that opening one and closing it moves no row up or down. Each row, each group's head and the names of
// the columns must be as far down and as tall in both. So is the list scrolled half-way, and read on from there.
//
//   npx expo export --platform web --output-dir DIR
//   node scripts/board-table.mjs DIR [--shots OUT] [--only REGEX]
//
// Once more with the columns in the stand-in for the system's split view (test/split/app-metro.config.js). Where UIKit puts the
// rows is for the Mac's own run to say (scripts/mac-columns.mjs).

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')
const said = (name, or) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : or
const dir = resolve(process.argv[2]), shots = said('--shots', null), only = new RegExp(said('--only', ''))
if (shots) mkdirSync(shots, { recursive: true })

const ALL = ['Ticket', 'Title', 'Now', 'Agent', 'Since'], WIDE = ['Ticket', 'Title', 'Now', 'Since'], KEYED = ['Ticket', 'Title', 'Since'], TITLED = ['Title', 'Since']
/// Each with what it has with nothing opened (`table`) and beside a ticket, and how tall a row is. `under` is where a row beside
/// a ticket has a second line: its key, and what it does now.
const SIZES = {
  // With the icons here at 1280 the chat has its column, and the list 320. Under a Mac's own sidebar it is 400.
  'mac-1280': { look: 'mac', width: 1280, height: 800, row: 24, table: ALL, beside: TITLED },
  'mac-1728': { look: 'mac', width: 1728, height: 1050, row: 24, table: ALL, beside: KEYED },
  'mac-800': { look: 'mac', width: 800, height: 760, row: 24, table: WIDE, beside: TITLED },
  'mac-768': { look: 'mac', width: 768, height: 800, row: 24, table: WIDE, beside: TITLED },
  'mac-1440': { look: 'mac', width: 1440, height: 900, row: 24, table: ALL, beside: TITLED },
  'ipad-13': { look: 'ios', width: 1376, height: 1032, insets: { top: 24, bottom: 20 }, row: 44, table: ALL, beside: TITLED, under: true },
  'ipad-11': { look: 'ios', width: 1180, height: 820, insets: { top: 24, bottom: 20 }, row: 44, table: ALL, beside: TITLED, under: true },
  'ipad-1024': { look: 'ios', width: 1024, height: 768, insets: { top: 24, bottom: 20 }, row: 44, table: ALL, beside: TITLED, under: true },
  'ipad-11-upright': { look: 'ios', width: 820, height: 1180, insets: { top: 24, bottom: 20 }, row: 44, table: WIDE, beside: TITLED },
  'duo-side': { look: 'ios', width: 951, height: 669, insets: { right: 84, bottom: 21 }, row: 44, table: WIDE, beside: TITLED },
  'duo-upright': { look: 'ios', width: 669, height: 951, insets: { top: 24, bottom: 21 }, row: 44, table: KEYED, beside: TITLED },
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' }
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})

/// What the list draws: every row that is made, the names over them, and how far it is scrolled.
const drawn = page => page.evaluate(() => {
  const list = [...document.querySelectorAll('[data-testid="board-list"]')].find(node => node.getClientRects().length)
  const on = node => node.getClientRects().length > 0
  const at = node => { const { top, height } = node.getBoundingClientRect(); return `${Math.round(top * 2) / 2} ${Math.round(height * 2) / 2}` }
  const names = [...document.querySelectorAll('[data-testid="board-columns"]')].find(on)
  return {
    rows: Object.fromEntries([...list.querySelectorAll('[data-testid^="ticket:"]')].map(row => [row.dataset.testid, at(row)])),
    tall: [...list.querySelectorAll('[data-testid^="ticket:"]')].map(row => row.parentElement.getBoundingClientRect().height), names: names && at(names), columns: names ? [...names.children].map(each => each.textContent).filter(Boolean) : [],
    // Whether the rows say their tickets' keys, in a column or under the title.
    keyed: [...new Set([...list.querySelectorAll('[data-testid^="ticket:"]')].map(row => [...row.querySelectorAll('*')].some(each => !each.children.length && /^ov-\d+/.test(each.textContent))))],
    top: Math.round(list.scrollTop), wide: Math.round(list.getBoundingClientRect().width), nothing: [...document.querySelectorAll('[data-testid="nothing-opened"]')].filter(on).length,
    // Words that are cut at the side, or that stick out of their row.
    out: [...list.querySelectorAll('[data-testid^="ticket:"]')].filter(row => { const box = row.getBoundingClientRect(); return [...row.querySelectorAll('*')].some(node => { const own = node.getBoundingClientRect(); return own.height && (own.top < box.top - 1 || own.bottom > box.bottom + 1 || own.right > box.right + 1) }) }).map(row => row.dataset.testid),
  }
})
/// The same once nothing has moved for a while: the list holds its place for 600 ms.
const rest = async page => {
  let was = '', same = 0
  for (let i = 0; i < 60 && same < 8; i++) { await page.waitForTimeout(100); const now = JSON.stringify(await drawn(page)); same = now === was ? same + 1 : 0; was = now }
  return JSON.parse(was)
}
const scrollTo = to => { [...document.querySelectorAll('[data-testid="board-list"]')].find(node => node.getClientRects().length).scrollTop = to }
/// The row in the middle of the list that is on show, which a press scrolls nothing for.
const middle = () => {
  const box = [...document.querySelectorAll('[data-testid="board-list"]')].find(node => node.getClientRects().length).getBoundingClientRect()
  for (let y = box.top + box.height / 2; y > box.top; y -= 10) {
    const row = document.elementFromPoint(box.left + 120, y)?.closest('[data-testid^="ticket:"]')
    if (row) return row.dataset.testid
  }
}
const moved = (before, after) => Object.entries(before.rows).filter(([id, at]) => after.rows[id] !== undefined && after.rows[id] !== at).map(([id, at]) => `${id} ${at} to ${after.rows[id]}`)

const wrong = []
const look = async (name, size) => {
  const touch = size.look !== 'mac'
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 })
  context.setDefaultTimeout(15_000)
  const page = await context.newPage(), press = place => touch ? place.tap() : place.click()
  const shot = async what => { if (shots) await page.screenshot({ path: join(shots, `${name}-${what}.png`) }) }
  page.on('pageerror', error => wrong.push(`${name}: ${error.message}`))
  try {
    await page.addInitScript(look => localStorage.setItem('fc.look', look), size.look)
    if (size.insets) await (await context.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0, ...size.insets } })
    await page.goto(`http://127.0.0.1:${server.address().port}/board`)
    await page.getByTestId('board-columns').waitFor()
    for (const [when, scroll] of [['at rest', 0], ['half-way', 250], ['just scrolled', 180]]) {
      await page.evaluate(scrollTo, scroll)
      // A wheel, and then a press at once: it is the person's place, though no finger made it.
      if (when === 'just scrolled') await page.waitForTimeout(150)
      const before = when === 'just scrolled' ? await drawn(page) : await rest(page), id = await page.evaluate(middle), row = page.getByTestId(id).filter({ visible: true })
      await shot(`${when.replace(' ', '-')}-table`)
      assert.deepEqual(before.columns, size.table, `the columns, with nothing opened in ${before.wide}`)
      assert.equal(before.nothing, 0, 'nothing says that nothing is opened')
      assert.deepEqual([...new Set(before.tall)], [size.row], 'a row\'s height')
      assert.deepEqual(before.out, [], 'words out of their rows')
      assert.ok(Object.keys(before.rows).length > 10, `${Object.keys(before.rows).length} rows`)
      if (scroll) assert.ok(Math.abs(before.top - scroll) < 2, `scrolled to ${before.top}`)
      await press(row)
      await page.getByTestId('ticket-box').filter({ visible: true }).waitFor()
      if (when === 'just scrolled') {
        // A wheel, a fifth of a second after the ticket is there.
        await page.waitForTimeout(200)
        await page.evaluate(scrollTo, scroll + 70)
        assert.equal((await rest(page)).top, scroll + 70, 'a wheel right after the ticket opened')
        await page.evaluate(scrollTo, scroll)
      }
      const beside = await rest(page)
      await shot(`${when.replace(' ', '-')}-beside`)
      assert.ok(beside.wide < before.wide - 200, `the list is ${beside.wide} wide, and was ${before.wide}`)
      assert.deepEqual(beside.columns, size.beside, `the columns beside a ticket, in ${beside.wide}`)
      assert.deepEqual(beside.keyed, [!!size.under || size.beside.includes('Ticket')], `whether rows say their keys beside a ticket, in ${beside.wide}`)
      assert.deepEqual([...new Set(beside.tall)], [size.row], 'a row\'s height beside a ticket')
      assert.deepEqual(beside.out, [], 'words out of their rows beside a ticket')
      assert.equal(beside.rows[id], before.rows[id], 'the row that was pressed')
      assert.deepEqual([moved(before, beside), beside.names, beside.top], [[], before.names, before.top], `${when}: what moved as it was opened`)
      if (when === 'half-way') {
        // The list is the person's again at once: nothing takes back a wheel's next scroll.
        await page.evaluate(scrollTo, scroll - 100)
        const on = await rest(page)
        assert.equal(on.top, scroll - 100, 'a scroll beside the ticket')
        await page.evaluate(scrollTo, scroll)
        await rest(page)
      }
      await press(page.getByTestId('close-opened').filter({ visible: true }))
      await page.getByTestId('ticket-box').filter({ visible: true }).waitFor({ state: 'detached' })
      const after = await rest(page)
      assert.deepEqual([after.columns, moved(before, after), after.names, after.top, after.wide], [size.table, [], before.names, before.top, before.wide], `${when}: what is not as it was once it was closed`)
    }
    console.log(`ok   ${name}`)
  } catch (error) { await shot('FAIL'); wrong.push(`${name}: ${error.message.split('\n').slice(0, 14).join('\n     ')}`) } finally { await context.close() }
}
const queue = Object.entries(SIZES).filter(([name]) => only.test(name))
await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await look(...queue.shift()) }))
await browser.close()
server.close()
if (wrong.length) { console.error(`FAIL ${wrong.join('\nFAIL ')}`); process.exitCode = 1 }
