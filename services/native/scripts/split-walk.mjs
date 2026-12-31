#!/usr/bin/env node
// The trial of the system's split view (ov-2274, src/test-setup/Split.tsx) in headless Chrome, on a stand-in for
// Split.Host (test/split/split-host.tsx): that the trial's own JavaScript follows the model. What UIKit does is
// native.yml's `split` run to show.
//
//   npm run core
//   FC_TEST_BUILD=1 EXPO_OVERRIDE_METRO_CONFIG=test/split/metro.config.js npx expo export --platform web --output-dir DIR
//   node scripts/split-walk.mjs DIR --out SHOTS

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

import { ROW } from './split-mac.mjs'

const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')
const dir = resolve(process.argv[2]), out = resolve(process.argv[process.argv.indexOf('--out') + 1])
mkdirSync(out, { recursive: true })
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf' }
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
const page = await (await browser.newContext({ viewport: { width: 1870, height: 1000 } })).newPage()
page.setDefaultTimeout(15_000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
await page.addInitScript(() => localStorage.setItem('fc.split', 'one'))

const said = async () => { await page.waitForTimeout(500); return JSON.parse(await page.getByTestId('split-said').textContent()) }
const shot = name => page.screenshot({ path: join(out, `${name}.png`) })
const seen = async name => (await page.getByTestId(name).filter({ visible: true }).count()) > 0
/// Every column's content was made once, whatever the window has done.
const once = ({ columns }) => assert.deepEqual(Object.values(columns).map(column => column.made), [1, 1, 1, 1], 'made again')
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.getByTestId('split-go-board').waitFor({ timeout: 60_000 })
  await page.getByTestId('split-go-board').click()
  await page.getByTestId(ROW).click() // the row that the Mac's and iOS's walks open
  await page.getByTestId('ticket-tab-activity').filter({ visible: true }).waitFor()
  await page.getByTestId('pane-box').fill('half a thought')
  await page.getByTestId('board-list').evaluate(list => { list.scrollTop = 300 })
  let now = await said()
  assert.deepEqual([now.place, now.item?.id, now.chat, now.folded], ['board', 't-1960', true, false])
  await shot('four')

  // The chat open beside a ticket stays open as the window narrows, as a 13-inch iPad turned upright and then a folded
  // phone, with what was typed, and is beside the ticket again after.
  for (const [width, height, folded] of [[1032, 1376, false], [466, 678, true], [1870, 1000, false]]) {
    await page.setViewportSize({ width, height })
    now = await said()
    assert.deepEqual([now.item?.id, now.chat, now.folded], ['t-1960', true, folded], `the chat or the ticket went at ${width} wide`)
    assert.ok(await seen('split-chat'), `the chat isn't what shows at ${width} wide`)
    assert.equal(await page.getByTestId('pane-box').inputValue(), 'half a thought')
    if (width === 1032) await shot('chat-kept')
  }
  assert.ok(!now.heard.includes('the inspector was hidden') && !now.heard.includes('chat disappeared'), 'the chat was put away on the way')

  // Put away in its column, and asked for again by the strip under the list.
  await page.getByTestId('split-chat-away').click()
  assert.equal((await said()).chat, false)
  await page.getByTestId('strip-chat').filter({ visible: true }).click()
  assert.equal((await said()).chat, true, 'the strip didn\'t bring the chat\'s column back')
  await page.getByTestId('split-chat-away').click()

  // Folded on an item with no chat: the item. The system's Back: its list, where it was. The model has closed the item.
  await page.setViewportSize({ width: 466, height: 678 })
  now = await said()
  assert.deepEqual([now.open, now.folded, now.two], [true, true, false])
  assert.ok(await seen('column-open') && !await seen('column-list'), 'the item isn\'t what shows')
  await shot('folded-item')
  await page.getByTestId('system-back').click()
  now = await said()
  assert.equal(now.open, false, 'the model wasn\'t told of the system\'s Back')
  assert.ok(await seen('column-list') && !await seen('column-open'), 'the list isn\'t what shows')
  assert.equal(await page.getByTestId('board-list').evaluate(list => list.scrollTop), 300, 'the list lost its place')
  await shot('folded-list')

  // A row, by the app's own way, and its own Back.
  await page.getByTestId('board-list').getByText('Composer: keep pasted files on a reload').first().click()
  await said()
  assert.ok(await seen('column-open') && !await seen('column-list'), 'a row didn\'t show its page')
  await page.getByTestId('split-back').filter({ visible: true }).click()
  assert.equal((await said()).open, false)
  assert.ok(await seen('column-list'))

  // The chat over the list, put away by the system.
  await page.getByTestId('strip-chat').filter({ visible: true }).click()
  assert.equal((await said()).chat, true)
  assert.equal(await page.getByTestId('pane-box').inputValue(), 'half a thought')
  await shot('folded-chat')
  await page.getByTestId('system-dismiss').click()
  assert.equal((await said()).chat, false, 'the model wasn\'t told that the chat went')

  // Over the list again as the window opens: in its column.
  await page.getByTestId('strip-chat').filter({ visible: true }).click()
  await page.setViewportSize({ width: 1870, height: 1000 })
  now = await said()
  assert.deepEqual([now.folded, now.two, now.chat], [false, true, true])
  for (const id of ['needs', 'landings', 'home', 'board']) { await page.getByTestId(`split-go-${id}`).click(); assert.equal((await said()).place, id) }
  assert.equal(await page.getByTestId('pane-box').inputValue(), 'half a thought')
  await shot('four-again')
  once(await said())
  assert.deepEqual(errors, [])
  console.log('ok: the trial follows the model, folded and open, and every column was made once')
} catch (error) {
  await shot('failed')
  console.log(`FAILED: ${error.message}\n${JSON.stringify(await said().catch(() => null))}\n${errors.join('\n')}`)
  process.exitCode = 1
} finally {
  await browser.close()
  server.close()
}
