#!/usr/bin/env node
// Glacier's Board (ov-1756) in Chromium, in the frame (frame-harness.tsx),
// over the real stylesheets and the icon sprite, under the strict style
// policy:
//
// - four groups in the order you act on them (Needs you, In progress, Up next,
//   Landed today), each head with its count; rows of a glyph, an id, a title
//   and an age; Backlog and Done as tabs; no Unread, Mark read, Refresh or
//   agent name on the page (the agent is the glyph's tooltip);
// - the list is virtualized, and the Done tab (1,500 tickets) loads a page at
//   a time as it scrolls, not when the Board opens;
// - one ticket changing redraws that row alone, and nothing is read on a
//   clock;
// - J / K and Enter open a ticket, by the URL, with no reload;
// - ⌘K finds any ticket of the board, one on a tab never opened too, by its
//   key (whole or its start) and by words of its title, and opens it
//   (ov-1897); a keystroke over a board of 6,500 is drawn in about a frame;
// - the head of the group being read stays at the list's top, and the keyboard's
//   row is never behind it (ov-2071);
// - it works at 390, 744, 1024 and 1280 px, light and dark, beside the docked
//   orchestrator (ov-2071);
// - a phone draws 48 px rows without the id; no sideways scroll at 1280 or
//   390, light or dark; no console error or CSP violation.
//
//   node test/browser/walk-ticket.mjs page --part board-glacier [--shots DIR]
//
// With a directory it also draws the Board at 1280 and at phone width, light
// and dark, each beside ov-1751's drawing of the same screen
// (.claude/agent/reports/ov-1751/board.html).

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { build } from 'esbuild'
import { finish, openChromium, shots } from './journey.mjs'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const out = shots()
const design = resolve('../../.claude/agent/reports/ov-1751/board.html')

const bundle = await build({
  entryPoints: ['test/browser/frame-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://board.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }\n.g-composer { flex: none; padding: var(--sp-3); } .g-composer textarea { width: 100%; box-sizing: border-box; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/frame.js; style-src 'self'; img-src data:`
const browser = await openChromium()
const failures = []
const BOARD = '?view=board&workspace=w'

async function open({ width, height = 800, colorScheme = 'light', query = BOARD, clock = false, platform = 'MacIntel' }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce' })
  await context.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/frame.js') return route.fulfill({ contentType: 'text/javascript', body: script })
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: css })
    return route.fulfill({ contentType: 'text/html', body: html, headers: { 'content-security-policy': csp } })
  })
  const page = await context.newPage()
  const problems = []
  page.on('pageerror', error => problems.push(error.message))
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()) })
  await page.addInitScript(name => {
    Object.defineProperty(navigator, 'platform', { get: () => name })
    document.addEventListener('securitypolicyviolation', e => console.error(`CSP ${e.effectiveDirective}`))
    window.__loads = (window.__loads ?? 0) + 1
  }, platform)
  if (clock) await page.clock.install()
  // The cold boot alone gets a long wait: on a loaded gate host it has taken
  // over 30 s (load 66 on 12 cores). What the cases check keeps the default.
  const boot = { timeout: 120_000 }
  await page.goto(`${origin}/${query}`, boot)
  await page.waitForFunction(() => window.__frame?.ready, undefined, boot)
  await page.waitForSelector('.g-board .g-ticket', boot)
  await settled(page)
  return { context, page, problems }
}

const settled = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0)))))
const route = page => page.evaluate(() => Object.fromEntries(new URL(location.href).searchParams))

async function test(name, run) {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`)
  }
}

async function withPage(options, run) {
  const { context, page, problems } = await open(options)
  try {
    await run(page)
    assert.deepEqual(problems, [], 'no console error or CSP violation')
  } finally {
    await context.close()
  }
}

await test('the first tab: four groups in order, each row a glyph, an id, a title and an age', () => withPage({ width: 1280 }, async page => {
  const heads = await page.locator('.g-board .g-group').evaluateAll(nodes => nodes.map(n => n.innerText.replace(/\s+/g, ' ').trim()))
  assert.deepEqual(heads, ['Needs you 3', 'In progress 3', 'Up next 3', 'Landed today 4'])
  const tabs = await page.locator('.g-board-head [role="tab"]').allInnerTexts()
  assert.deepEqual(tabs, ['Active', 'Backlog', 'Done'])
  const row = page.locator('.g-ticket[data-ticket="ov-1747"]')
  assert.deepEqual(await row.evaluate(n => [...n.children].map(c => c.className.baseVal ?? c.className)), ['ui-status', 'ui-row-id', 'ui-row-title', 'ui-row-age'])
  assert.equal(await row.locator('.ui-status').getAttribute('data-status'), 'ask')
  assert.equal(await row.locator('.ui-row-age').innerText(), '6m')
  // The agent is in the tooltip, never on the row.
  assert.equal(await row.getAttribute('title'), 'Needs you · Claude')
  assert.ok(!(await row.innerText()).includes('Claude'))
  const text = await page.locator('.g-page').innerText()
  for (const gone of ['Unread', 'Mark', 'Refresh', 'Claude', 'Codex']) assert.ok(!text.includes(gone), `“${gone}” is not on the page`)
  assert.equal((await row.boundingBox()).height, 40)
}))

await test('the Done tab loads in pages as it scrolls, with about a screen of rows in the DOM', () => withPage({ width: 1280 }, async page => {
  const done = () => page.evaluate(() => [...window.__frame.store.read().server.ticket.byId.values()].filter(t => t.group === 'done' || t.group === 'cancelled').length)
  assert.equal(await done(), 0, 'nothing of Done is read until its tab opens')
  await page.getByRole('tab', { name: 'Done' }).click()
  await page.waitForSelector('.g-ticket[data-ticket="ov-1700"]')
  assert.equal((await route(page)).tab, 'done')
  assert.equal(await done(), 100)
  const heads = await page.locator('.g-board .g-group').allInnerTexts()
  assert.match(heads[0], /^Done/)
  for (let i = 0; i < 6; i++) {
    await page.locator('.g-board .v-list').evaluate(n => { n.scrollTop = n.scrollHeight })
    await settled(page)
  }
  const after = await done()
  assert.ok(after > 100 && after <= 1500, `${after} done tickets after scrolling`)
  const rows = await page.locator('.g-board .v-row').count()
  assert.ok(rows < 120, `${rows} rows in the DOM`)
  assert.equal(await page.evaluate(() => window.__loads), 1, 'no reload')
}))

const doneHeads = page => page.locator('.g-board .g-group').evaluateAll(nodes => nodes.map(n => n.innerText.replace(/\s+/g, ' ').trim()))
/// Open the Done tab, noting whether it ever said it was empty.
async function openDone(page) {
  await page.evaluate(() => {
    window.__empty = false
    new MutationObserver(() => { window.__empty ||= !!document.querySelector('.g-board .ui-empty') })
      .observe(document.querySelector('.g-board'), { subtree: true, childList: true })
  })
  await page.getByRole('tab', { name: 'Done' }).click()
}

await test('a short Done tab, which never scrolls, still loads its canceled tickets', () => withPage({ width: 1280, query: `${BOARD}&done=short` }, async page => {
  await openDone(page)
  await page.waitForSelector('.g-ticket[data-ticket="ov-1600"]', { timeout: 10_000 })
  await settled(page)
  assert.deepEqual(await doneHeads(page), ['Done 12', 'Canceled 18'])
  assert.equal(await page.evaluate(() => window.__frame.store.read().topics['board:w:done'].more), null)
}))

await test('a Done tab with only canceled tickets loads them, past a page that adds no row, and never says it is empty', () => withPage({ width: 1280, query: `${BOARD}&done=canceled` }, async page => {
  await openDone(page)
  await page.waitForSelector('.g-ticket[data-ticket="ov-1600"]', { timeout: 10_000 })
  await settled(page)
  assert.deepEqual(await doneHeads(page), ['Canceled 18'])
  assert.equal(await page.evaluate(() => window.__empty), false, 'no empty note while there was more to load')
}))

await test('row ages move on while the Board stays open, redrawing the ages alone, with no read', () => withPage({ width: 1280, clock: true }, async page => {
  const age = key => page.locator(`.g-ticket[data-ticket="${key}"] .ui-row-age`).innerText()
  assert.equal(await age('ov-1747'), '6m')
  const before = await page.evaluate(() => {
    window.__seen = new Set()
    new MutationObserver(records => {
      for (const r of records) window.__seen.add((r.target.nodeType === 3 ? r.target.parentElement : r.target).className)
    }).observe(document.querySelector('.g-board .v-space'), { subtree: true, childList: true, characterData: true, attributes: true })
    return window.__frame.runner.bytesIn
  })
  await page.clock.fastForward('03:00:00')
  await settled(page)
  assert.equal(await age('ov-1747'), '3h')
  assert.equal(await age('ov-1743'), '3h')
  assert.deepEqual(await page.evaluate(() => [...window.__seen]), ['ui-row-age'])
  assert.equal(await page.evaluate(() => window.__frame.runner.bytesIn), before, 'nothing was read')
}))

await test('switching workspace shows that workspace\'s tickets alone, while the last one\'s are still held', () => withPage({ width: 1280 }, async page => {
  const shown = () => page.locator('.g-board .g-ticket').evaluateAll(nodes => nodes.map(n => n.dataset.ticket))
  await page.evaluate(() => window.__frame.nav.go({ workspace: 'x', screen: 'board', ticket: null, tab: null }))
  await page.waitForSelector('.g-ticket[data-ticket="ov-12"]')
  await settled(page)
  assert.deepEqual(await shown(), ['ov-12'])
  assert.deepEqual(await page.locator('.g-board .g-group').evaluateAll(nodes => nodes.map(n => n.innerText.replace(/\s+/g, ' ').trim())), ['Up next 1'])
  assert.equal(await page.evaluate(() => window.__frame.store.read().server.ticket.byId.has('ov-1747')), true, 'the other board is still held')
}))

await test('one ticket changing redraws that row alone; nothing is read on a clock', () => withPage({ width: 1280 }, async page => {
  await page.evaluate(() => {
    window.__muts = 0
    window.__seen = new Set()
    new MutationObserver(records => {
      for (const r of records) {
        window.__muts++
        window.__seen.add(r.target.parentElement?.closest('[data-ticket]')?.dataset.ticket ?? r.target.closest?.('[data-ticket]')?.dataset.ticket ?? 'outside')
      }
    }).observe(document.querySelector('.g-board .v-space'), { subtree: true, childList: true, characterData: true, attributes: true })
  })
  await page.evaluate(() => window.__frame.renameTicket('ov-1743', 'Web: the orchestrator pane, renamed'))
  await settled(page)
  assert.equal(await page.locator('.g-ticket[data-ticket="ov-1743"] .ui-row-title').innerText(), 'Web: the orchestrator pane, renamed')
  assert.deepEqual(await page.evaluate(() => [...window.__seen]), ['ov-1743'])
  const before = await page.evaluate(() => window.__frame.runner.bytesIn)
  await page.waitForTimeout(6000)
  assert.equal(await page.evaluate(() => window.__frame.runner.bytesIn), before, 'no bytes while nothing changes, past the old 5 s poll')
}))

await test('the keyboard: J moves through the rows, Enter opens a ticket by the URL', () => withPage({ width: 1280 }, async page => {
  await page.locator('.g-board .v-list').focus()
  // The first J passes the group's head, onto its first ticket; K goes back up.
  await page.keyboard.press('j')
  await page.keyboard.press('j')
  await page.keyboard.press('k')
  await settled(page)
  assert.equal(await page.locator('.g-ticket[data-active]').getAttribute('data-ticket'), 'ov-1747')
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal((await route(page)).ticket, 'ov-1747')
  assert.equal(await page.evaluate(() => window.__loads), 1)
}))

/// The head at the list's top, what it says, and where the keyboard's row is under it.
const pinned = page => page.evaluate(() => {
  const list = document.querySelector('.g-board .v-list')
  const box = node => { const r = node.getBoundingClientRect(); return { top: Math.round(r.top - list.getBoundingClientRect().top), bottom: Math.round(r.bottom - list.getBoundingClientRect().top) } }
  const pin = list.querySelector('.v-pin .g-group')
  const active = list.querySelector('.v-space .g-ticket[data-active]')
  return { said: pin?.innerText.replace(/\s+/g, ' ').trim() ?? null, at: pin && box(pin), hidden: !!pin?.closest('[aria-hidden="true"]'), active: active && box(active), view: list.clientHeight }
})

await test("the head of the group being read stays at the top, and the keyboard's row is never behind it", () => withPage({ width: 1280, height: 420 }, async page => {
  assert.equal((await pinned(page)).said, null, 'at the top the head is in its own place')
  const list = page.locator('.g-board .v-list')
  const scroll = async top => { await list.evaluate((n, to) => { n.scrollTop = to }, top); await settled(page) }
  await scroll(60)
  assert.deepEqual(await pinned(page).then(p => [p.said, p.at, p.hidden]), ['Needs you 3', { top: 0, bottom: 40 }, true])
  // Four rows a group: the second head comes to the top at 160.
  // The next head pushes this one out, rather than passing under it.
  await scroll(142)
  assert.deepEqual(await pinned(page).then(p => [p.said, p.at]), ['Needs you 3', { top: -22, bottom: 18 }])
  await scroll(166)
  assert.equal((await pinned(page)).said, 'In progress 3')
  assert.equal(await list.evaluate(n => document.elementFromPoint(n.getBoundingClientRect().left + 60, n.getBoundingClientRect().top + 10).closest('.v-pin') !== null), true, 'the rows pass under it')
  // Up from the last row to the first ticket: each is whole, under the head.
  await list.focus()
  await page.keyboard.press('End')
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('k')
    await settled(page)
    const { at, active, view } = await pinned(page)
    if (active) assert.ok(active.top >= (at?.bottom ?? 0) && active.bottom <= view, JSON.stringify({ i, at, active, view }))
  }
  await page.keyboard.press('Home')
  await settled(page)
  assert.equal((await pinned(page)).said, null)
}))

await test('a long title has two lines, whole or cut at the second, inside its row; a pointer over a row fills it', () => withPage({ width: 1024 }, async page => {
  const row = page.locator('.g-ticket[data-ticket="ov-1747"]')
  const title = row.locator('.ui-row-title')
  const read = words => title.evaluate((n, words) => {
    n.textContent = words
    const [box, line] = [n.getBoundingClientRect(), n.parentElement.getBoundingClientRect()]
    return { lines: Math.round(box.height / parseFloat(getComputedStyle(n).lineHeight)), cut: n.scrollHeight > n.clientHeight + 1, inside: box.top >= line.top && box.bottom <= line.bottom, row: line.height }
  }, words)
  const long = 'Lists, rows, buttons and controls on Needs you and the Board, drawn as each platform draws its own'
  assert.deepEqual(await read(long), { lines: 2, cut: false, inside: true, row: 40 })
  assert.deepEqual(await read(`${long}. ${long}. ${long}`), { lines: 2, cut: true, inside: true, row: 40 })
  const fill = () => row.evaluate(n => getComputedStyle(n).backgroundColor)
  await page.mouse.move(0, 0)
  const rest = await fill()
  await row.hover()
  await page.waitForTimeout(200)
  assert.notEqual(await fill(), rest)
}))

for (const colorScheme of ['light', 'dark']) {
  for (const [width, height, row, dock] of [[390, 844, 48, null], [744, 1133, 48, 340], [1024, 1366, 40, 360], [1280, 800, 40, 456]]) {
    await test(`${width} px, ${colorScheme}: ${row} px rows with nothing cut off, ${dock ? `beside the orchestrator's ${dock}` : 'the page alone'}`, () => withPage({ width, height, colorScheme }, async page => {
      const now = await page.evaluate(() => {
        const box = node => { const r = node?.getBoundingClientRect(); return r?.width ? { left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height) } : null }
        const page = document.querySelector('.g-page')
        const ticket = document.querySelector('.g-ticket[data-ticket="ov-1747"]')
        const inside = [...document.querySelectorAll('.g-board [role="tab"], .g-board .ui-row-age, .g-board .ui-status')].every(n => n.getBoundingClientRect().right <= page.getBoundingClientRect().right && n.scrollWidth <= n.clientWidth + 1)
        return { page: box(page), pane: box(document.querySelector('.g-pane[data-mode="docked"]')), row: box(ticket).height, id: !!box(ticket.querySelector('.ui-row-id')), inside,
          back: getComputedStyle(document.querySelector('.g-board')).backgroundColor, sideways: document.documentElement.scrollWidth > innerWidth }
      })
      assert.equal(now.row, row)
      assert.equal(now.id, row !== 48, 'a page a phone wide leaves the id out')
      assert.ok(now.inside, 'a tab, a glyph or an age is cut off')
      assert.equal(now.sideways, false)
      assert.equal(now.back, colorScheme === 'dark' ? 'rgb(22, 24, 27)' : 'rgb(255, 255, 255)')
      if (dock) assert.deepEqual([now.pane.right - now.pane.left, now.pane.left >= now.page.right], [dock, true])
      else assert.equal(now.pane, null)
    }))
  }
}

const searchFor = async (page, query) => {
  await page.locator('.g-board .v-list').focus()
  await page.keyboard.press('Control+k')
  await page.locator('.ui-palette-input').fill(query)
  await settled(page)
}
/// The tickets the palette lists, in order, by the id each row shows.
const listed = page => page.locator('.ui-palette-item:has(.ui-row-id) .ui-row-id').allInnerTexts()
const chosen = page => page.locator('.ui-palette-item[aria-selected="true"]').innerText().then(text => text.replace(/\s+/g, ' '))
// Not a Mac, so Ctrl+K is the palette's key.
const PALETTE = { width: 1280, platform: 'Linux x86_64' }

await test('⌘K finds a ticket on a tab never opened by its whole key, and Enter opens it', () => withPage(PALETTE, async page => {
  await searchFor(page, 'OV-900')
  assert.equal((await listed(page))[0], 'ov-900')
  assert.match(await chosen(page), /^ov-900 /)
  assert.equal(await page.locator('.ui-palette-group').first().innerText(), 'Tickets')
  await page.keyboard.press('Enter')
  await page.locator('.ui-palette').waitFor({ state: 'detached' })
  await settled(page)
  assert.equal((await route(page)).ticket, 'ov-900')
  assert.equal(await page.evaluate(() => window.__loads), 1, 'no reload')
  assert.equal(await page.evaluate(() => [...window.__frame.store.read().server.ticket.byId.values()].filter(t => t.group === 'done').length), 0, 'the Board got no Done ticket')
}))

await test('⌘K lists a key\'s start in number order, and title words in any order', () => withPage(PALETTE, async page => {
  await searchFor(page, 'ov-174')
  assert.deepEqual(await listed(page), ['ov-1741', 'ov-1742', 'ov-1743', 'ov-1744', 'ov-1745', 'ov-1747', 'ov-1748'])
  await page.locator('.ui-palette-input').fill('loaded DEAD-HOLD')
  await settled(page)
  assert.deepEqual(await listed(page), ['ov-1747'])
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal((await route(page)).ticket, 'ov-1747')
}))

await test('⌘K lists no ticket until something is typed, and ⌘O none at all', () => withPage(PALETTE, async page => {
  await searchFor(page, '')
  assert.deepEqual(await listed(page), [])
  await page.locator('.ui-palette-input').fill('board')
  await settled(page)
  assert.match(await chosen(page), /^Board/, 'a command that says the word stays first')
  await page.keyboard.press('Escape')
  await page.locator('.ui-palette').waitFor({ state: 'detached' })
  await page.keyboard.press('Control+o')
  await page.locator('.ui-palette-input').fill('ov-1747')
  await settled(page)
  assert.deepEqual(await listed(page), [])
}))

await test('a keystroke over a board of 6,500 tickets answers at once', () => withPage({ ...PALETTE, query: `${BOARD}&large=5000` }, async page => {
  await searchFor(page, '')
  const times = await page.evaluate(async () => {
    const input = document.querySelector('.ui-palette-input')
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    const out = []
    for (const query of ['o', 'ov', 'ov-1', 'ov-12', 'ov-120', 'ov-1204', 'l', 'lo', 'long board', 'round 4999', 'zzzz']) {
      const from = performance.now()
      set.call(input, query)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      // Drawn: the frame after the one the change is in.
      await new Promise(done => requestAnimationFrame(() => setTimeout(done, 0)))
      out.push({ query, ms: performance.now() - from, rows: document.querySelectorAll('.ui-palette-item').length })
    }
    return out
  })
  const sorted = times.map(t => t.ms).sort((a, b) => a - b)
  console.log(`     search over 6,500 tickets: median ${sorted[5].toFixed(1)} ms, worst ${sorted.at(-1).toFixed(1)} ms a keystroke`)
  // A keystroke takes a frame here (17 ms). Loose enough for a loaded host, and drawing every match fails both.
  assert.ok(sorted[5] < 50 && sorted.at(-1) < 300, JSON.stringify(times))
  assert.ok(times.find(t => t.query === 'ov-1204').rows >= 1 && times.find(t => t.query === 'round 4999').rows >= 1, JSON.stringify(times))
  assert.ok(times.every(t => t.rows <= 60), JSON.stringify(times))
}))

await test('a phone: 48 px rows without the id, the tabs at the top, no sideways scroll', () => withPage({ width: 390, height: 844 }, async page => {
  const row = page.locator('.g-ticket[data-ticket="ov-1747"]')
  assert.equal((await row.boundingBox()).height, 48)
  assert.equal(await row.locator('.ui-row-id').isVisible(), false)
  assert.ok(await page.getByRole('tab', { name: 'Done' }).isVisible())
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
}))

for (const colorScheme of ['light', 'dark']) {
  await test(`no sideways scroll at 1280, ${colorScheme}`, () => withPage({ width: 1280, colorScheme }, async page => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }))
}

// Screenshots: the Board beside ov-1751's drawing of it, at each width and theme.
if (out) {
  const shots = []
  for (const colorScheme of ['light', 'dark']) {
    for (const [name, width, height] of [['1280', 1280, 800], ['1024', 1024, 1366], ['744', 744, 1133], ['phone', 390, 844]]) {
      const { context, page } = await open({ width, height, colorScheme })
      const ours = `${out}/board-${name}-${colorScheme}.png`
      // The drawing shows no focus; the frame puts it on the list at start.
      await page.evaluate(() => document.activeElement?.blur())
      await settled(page)
      await page.screenshot({ path: ours })
      if (name === '1280' && colorScheme === 'light') {
        await page.getByRole('tab', { name: 'Done' }).click()
        await page.waitForSelector('.g-ticket[data-ticket="ov-1700"]')
        await page.screenshot({ path: `${out}/board-1280-done-light.png` })
      }
      await page.setViewportSize({ width, height: 420 })
      await page.locator('.g-board .v-list').evaluate(n => { n.scrollTop = 130 })
      await settled(page)
      await page.screenshot({ path: `${out}/board-${name}-scrolled-${colorScheme}.png` })
      await context.close()
      if (name === '1280' || name === 'phone') shots.push({ name, colorScheme, ours, width, height })
    }
  }
  if (existsSync(design)) {
    for (const shot of shots) {
      const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, colorScheme: shot.colorScheme })
      const page = await context.newPage()
      await page.goto(`file://${design}`)
      await page.evaluate(theme => document.documentElement.setAttribute('data-theme', theme), shot.colorScheme)
      const theirs = `${out}/ov-1751-${shot.name}-${shot.colorScheme}.png`
      await page.locator(shot.name === 'phone' ? '.win.ph' : '.win:not(.ph)').first().screenshot({ path: theirs })
      // Side by side: ov-1751's drawing on the left, the built Board on the right.
      const pair = (file, label) => `<figure><figcaption>${label}</figcaption><img src="data:image/png;base64,${readFileSync(file).toString('base64')}"></figure>`
      await page.setViewportSize({ width: shot.name === 'phone' ? 900 : 2640, height: 1000 })
      await page.setContent(`<!doctype html><style>body{margin:0;padding:16px;display:flex;gap:24px;align-items:flex-start;background:${shot.colorScheme === 'dark' ? '#0E1012' : '#EDEFF2'};color:${shot.colorScheme === 'dark' ? '#E5E7EA' : '#15181C'};font:13px system-ui}figure{margin:0}figcaption{margin-bottom:8px}img{display:block;border-radius:12px}</style>${pair(theirs, 'ov-1751 (design)')}${pair(shot.ours, 'ov-1756 (built)')}`)
      await page.screenshot({ path: `${out}/compare-${shot.name}-${shot.colorScheme}.png`, fullPage: true })
      await context.close()
    }
  }
}

await browser.close()
finish(failures)
