#!/usr/bin/env node
// A ticket's card over a terminal, in Chromium (ov-1613): the pointer resting
// on a key, and Alt+Shift+J from inside the terminal, in a terminal this
// browser types in and one it only watches, at 320, 768 and 1280 px with long
// titles.
//
//   WEB_WASM_DIR=<built wasm directory> node test/browser/walk-ticket.mjs page --part ticket-key [--shots DIR]
//
// Chromium comes from playwright-core (CHROME_PATH overrides it).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { finish, openChromium, shots } from './journey.mjs'
import { harnessHtml, styles } from '../../scripts/styles.mjs'

const out = shots()
const wasmDir = process.env.WEB_WASM_DIR
if (!wasmDir) throw new Error('Set WEB_WASM_DIR to the built crates/web wasm directory')
const wasm = readFileSync(join(wasmDir, 'farcooler_web.wasm'))
const bundle = await build({ alias: { 'fc-web': resolve(wasmDir, 'farcooler_web.js') }, entryPoints: ['test/browser/ticket-harness.ts'], bundle: true, write: false, format: 'esm', target: 'es2022', logLevel: 'error' })
const html = harnessHtml().replaceAll('{{app.css}}', '/app.css').replaceAll('{{app.js}}', '/harness.js')
const css = styles().toString()
const origin = 'https://ticket.test'
const browser = await openChromium()
const failures = []

async function test(name, run, { width = 1280, viewer = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 700 }, colorScheme: width === 768 ? 'light' : 'dark' })
  // The page's own style policy: placing a card must not need a looser one.
  await context.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/harness.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
    if (path === '/farcooler_web.wasm') return route.fulfill({ contentType: 'application/wasm', body: wasm })
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: css })
    return route.fulfill({ contentType: 'text/html', body: html, headers: { 'content-security-policy': "style-src 'self'" } })
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(5000)
  try {
    await page.goto(origin + (viewer ? '/?viewer' : '/'))
    await page.locator('#terminal .terminal-host[data-attached] .xterm-screen').waitFor()
    await page.getByText(viewer ? 'Viewer' : 'Writer', { exact: true }).waitFor()
    await page.waitForTimeout(250)
    await run(page, `${width}-${viewer ? 'viewer' : 'writer'}`)
    assert.deepEqual(errors, [], 'the page threw')
    console.log('ok  ', name)
  } catch (e) {
    failures.push(name)
    console.error('FAIL', name, '-', e.message)
  } finally {
    await context.close()
  }
}

/// Where the terminal's cells are.
const grid = page => page.evaluate(() => {
  const screen = document.querySelector('#terminal .xterm-screen').getBoundingClientRect()
  const { columns, rows } = window.__ticket.size()
  return { left: screen.left, top: screen.top, width: screen.width / columns, height: screen.height / rows, columns }
})

/// The middle of a cell of the screen.
async function cell(page, column, row) {
  const g = await grid(page)
  return [g.left + (column + 0.5) * g.width, g.top + (row + 0.5) * g.height]
}

async function print(page, text) {
  await page.evaluate(text => window.__ticket.print(text), text)
  await page.waitForTimeout(150)
}

async function onScreen(page, locator) {
  const box = await locator.boundingBox()
  const view = page.viewportSize()
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width + 0.5 && box.y + box.height <= view.height + 0.5,
    `off screen: ${JSON.stringify(box)} in ${JSON.stringify(view)}`)
  const wide = await locator.evaluate(el => el.scrollWidth - el.clientWidth)
  assert.ok(wide <= 0, `${wide}px wider than itself`)
}

/// The pointer to the foot of the page, clear of any card.
const away = page => page.mouse.move(page.viewportSize().width - 3, page.viewportSize().height - 3)

const shot = (page, name) => out ? page.screenshot({ path: join(out, `${name}.png`) }) : null
const card = page => page.locator('.ticket-card')
const list = page => page.locator('.ticket-list')
const state = page => page.evaluate(() => window.__ticket.state)

// The widths side by side, each test in a browser context of its own (ov-1878): nearly all of a test is
// waiting for the pointer to rest, and one after another they took 54 s.
await Promise.all([320, 768, 1280].map(async width => {
  for (const viewer of [false, true]) {
    const as = viewer ? 'watching' : 'typing'
    await test(`${width}px ${as}: resting on a key shows its ticket`, async (page, tag) => {
      await print(page, 'plain output, utf-8\r\nLanded ov-1613 today\r\nbil2-30 too\r\n')
      await page.mouse.move(...await cell(page, 1, 0))
      await page.waitForTimeout(500)
      assert.equal(await card(page).count(), 0)
      assert.equal((await state(page)).reads, 0, 'ordinary output read the boards')

      await page.mouse.move(...await cell(page, 9, 1))
      await card(page).waitFor()
      assert.equal(await card(page).locator('.ticket-meta').textContent(), 'ov-1613 · In Progress')
      assert.match(await card(page).locator('.ticket-title').textContent(), /^Web: hovering a ticket key/)
      const link = card(page).getByRole('link', { name: 'Open Ticket' })
      assert.equal(await link.getAttribute('href'), '/?workspace=delivery&view=board&ticket=task-1')
      await onScreen(page, card(page))
      await shot(page, `card-${tag}`)

      // The pointer travels to the card and it stays; the link opens it.
      await link.hover()
      await page.waitForTimeout(500)
      assert.equal(await card(page).count(), 1)
      await link.click()
      assert.deepEqual((await state(page)).opened, ['task-1'])
      assert.equal(await card(page).count(), 0)

      // Another prefix; then away, and it goes.
      await page.mouse.move(...await cell(page, 2, 2))
      await card(page).getByText('bil2-30 · Done').waitFor()
      await away(page)
      await card(page).waitFor({ state: 'detached' })
    }, { width, viewer })

    await test(`${width}px ${as}: Alt+Shift+J lists the keys on screen`, async (page, tag) => {
      await print(page, 'see ov-1613 and t-4, then ov-1613 again\r\n')
      await page.locator('#terminal .xterm-helper-textarea').focus()
      const before = (await state(page)).sent
      await page.keyboard.press('Alt+Shift+J')
      await list(page).locator('a').first().waitFor()
      assert.deepEqual(await list(page).locator('.ticket-meta').allTextContents(), ['ov-1613 · In Progress', 't-4 · To Do'])
      const focused = () => page.evaluate(() => document.activeElement?.getAttribute('href'))
      assert.match(await focused(), /ticket=task-1$/)
      await page.keyboard.press('ArrowDown')
      assert.match(await focused(), /ticket=task-3$/)
      await page.keyboard.press('ArrowDown')
      assert.match(await focused(), /ticket=task-1$/)
      await onScreen(page, list(page))
      await shot(page, `list-${tag}`)
      await page.keyboard.press('Escape')
      await list(page).waitFor({ state: 'detached' })
      assert.ok(await page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea')), 'focus returns to the terminal')
      assert.equal((await state(page)).sent, before, 'the runner was sent keys meant for the page')

      await page.keyboard.press('Alt+Shift+J')
      await list(page).locator('a').first().waitFor()
      await page.keyboard.press('Enter')
      assert.deepEqual((await state(page)).opened, ['task-1'])
      assert.equal(await list(page).count(), 0)
    }, { width, viewer })
  }

  await test(`${width}px: a long list of long titles stays on screen and scrolls`, async (page, tag) => {
    await print(page, Array.from({ length: 12 }, (_, i) => `zz-${i + 1}`).join('\r\n'))
    await page.evaluate(() => window.__ticket.run('tickets'))
    await list(page).locator('a').nth(11).waitFor()
    await onScreen(page, list(page))
    await page.keyboard.press('ArrowUp')
    await onScreen(page, page.locator('.ticket-list a:focus'))
    // The list's name and Close stay while it scrolls, and hide no focused row.
    const clear = () => page.evaluate(() => document.activeElement.getBoundingClientRect().top >=
      document.querySelector('.ticket-head').getBoundingClientRect().bottom - 0.5)
    await onScreen(page, list(page).getByRole('button', { name: 'Close' }))
    assert.ok(await clear(), 'the last row is under the header')
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp')
    assert.ok(await clear(), 'a focused row is under the header')
    await shot(page, `long-${tag}`)
  }, { width })

  await test(`${width}px: a key that wrapped shows its card from either row`, async page => {
    const { columns } = await grid(page)
    await print(page, `${'.'.repeat(columns - 4)} ov-1613\r\n`)
    for (const [column, row] of [[columns - 2, 0], [1, 1]]) {
      await page.mouse.move(...await cell(page, column, row))
      await card(page).waitFor()
      await onScreen(page, card(page))
      await away(page)
      await card(page).waitFor({ state: 'detached' })
    }
  }, { width })
}))

await test('output that moves the key takes its card with it, and Escape still reaches the program', async page => {
  await print(page, 'ov-1613')
  await page.locator('#terminal .xterm-helper-textarea').focus()
  await page.mouse.move(...await cell(page, 2, 0))
  await card(page).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await card(page).count(), 0)
  assert.equal((await state(page)).sent, '\x1b')
  await away(page)
  await page.mouse.move(...await cell(page, 2, 0))
  await card(page).waitFor()
  await print(page, '\r\x1b[2Kgone')
  await card(page).waitFor({ state: 'detached' })
})

await test('a card goes while the pointer wanders plain text, on a key nobody filed, and on a click elsewhere', async page => {
  await print(page, 'ov-1613 then utf-8\r\nplain words here')
  const onKey = async () => {
    await away(page)
    await page.mouse.move(...await cell(page, 2, 0))
    await card(page).waitFor()
  }
  await onKey()
  for (let i = 0; i < 12; i++) {
    await page.mouse.move(...await cell(page, 40 + i, 14))
    await page.waitForTimeout(100)
  }
  assert.equal(await card(page).count(), 0, 'a moving pointer kept the card')
  await onKey()
  await page.mouse.move(...await cell(page, 15, 0))
  await card(page).waitFor({ state: 'detached', timeout: 1500 })
  await page.evaluate(() => window.__ticket.run('tickets'))
  await list(page).locator('a').first().waitFor()
  await page.mouse.click(3, 3)
  await list(page).waitFor({ state: 'detached', timeout: 1500 })
})

await test('a terminal closed as soon as it opened throws nothing', async page => {
  await page.evaluate(async () => {
    // At a different point in the frame each time, and from nested timers, whose own timers the browser holds for 4 ms.
    for (let i = 0; i < 40; i++) {
      window.__ticket.flash()
      await new Promise(done => setTimeout(done, 25 + i % 17))
    }
  })
})

await test('with no tickets on screen, and with tickets that can’t be read, the list says so', async page => {
  await print(page, 'nothing to see')
  await page.evaluate(() => window.__ticket.run('tickets'))
  await list(page).getByText('No tickets on screen.').waitFor()
  await page.keyboard.press('Escape')
  await page.evaluate(() => { window.__ticket.state.fails = true })
  await print(page, ' ov-1613')
  await page.evaluate(() => window.__ticket.run('tickets'))
  await list(page).getByText('Couldn’t read the runner’s tickets. Try again.').waitFor()
})

await browser.close()
finish(failures)
