#!/usr/bin/env node
// Glacier's frame (ov-1742) in Chromium, under the app's strict style policy,
// over the real stylesheets (styles.mjs) and the design system's icon sprite:
//
// - the five bands (ov-2025): the sidebar 232 px from 1280, a 72 px rail from
//   744, tabs under it (the rail again on a phone's side); the pane docked at
//   340 to 456 px on every screen from 744, full screen under it;
// - turning the window keeps the conversation, its draft and the line read;
// - the pane's four modes: docked, folded by ⌘⇧J and remembered across a
//   reload, an overlay sheet by ⌘J that Esc, a press outside it or another
//   screen closes, taking over (first run, phone);
// - the keyboard: F6 through the three regions, one tab stop per region,
//   arrows inside the sidebar into the Agents list and back, G then a key,
//   ⌘K reaching every screen, ⌘[ back, ⌘J to the composer and back;
// - the Agents list is virtualized, and one agent changing touches one row;
// - the Electron window: a draggable title region, buttons inside it not
//   draggable, the traffic lights centred on the rail, and no reload on any
//   navigation;
// - at 1100, 1280, 1600 and 390 px, light and dark: no sideways scroll, no
//   console error, no CSP violation.
//
//   node test/browser/layout-check.mjs page --part frame [--shots DIR]
//
// Chromium comes from playwright-core (CHROME_PATH overrides it).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { build } from 'esbuild'
import { join } from 'node:path'
import { finish, openChromium, shots } from './journey.mjs'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const out = shots()

const bundle = await build({
  entryPoints: ['test/browser/frame-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://frame.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }\n.g-composer { flex: none; padding: var(--sp-3); } .g-composer textarea { width: 100%; box-sizing: border-box; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/frame.js; style-src 'self'; img-src data:`
const browser = await openChromium()
const failures = []

async function open({ width, height = 800, colorScheme = 'light', query = '', desktop = false, platform = 'MacIntel', storage = null, touch = false }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce', ...(touch ? { hasTouch: true, isMobile: true } : {}) })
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
  await page.addInitScript(([isDesktop, platformName]) => {
    document.addEventListener('securitypolicyviolation', e => console.error(`CSP ${e.effectiveDirective}`))
    Object.defineProperty(navigator, 'platform', { get: () => platformName })
    if (isDesktop) window.farcoolerDesktop = { platform: 'mac', setTrafficLights(position) { window.__lights = position } }
  }, [desktop, platform])
  await page.goto(`${origin}/${query}`)
  await page.waitForFunction(() => window.__frame?.ready)
  await page.waitForSelector('.g-shell')
  // The frame's effects (its key listener, the first focus) have run.
  await settled(page)
  return { context, page, problems }
}

async function test(name, run) {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`)
  }
}

/// After the next frame and its tasks: what React scheduled has run.
const settled = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0)))))
/// A key, and then what React does about it.
const key = async (page, combo) => {
  await page.keyboard.press(combo)
  await settled(page)
}
const resize = async (page, width, height = 800) => {
  await page.setViewportSize({ width, height })
  await settled(page)
}
const box = (page, selector) => page.locator(selector).first().evaluate(node => {
  const r = node.getBoundingClientRect()
  return { x: r.x, y: r.y, w: r.width, h: r.height }
})
const where = page => page.evaluate(() => {
  const node = document.activeElement
  return { region: node?.closest('[data-region]')?.getAttribute('data-region') ?? null, tag: node?.tagName, label: node?.getAttribute('aria-label') ?? node?.textContent?.trim().slice(0, 30) ?? '' }
})
const mod = 'Meta'
const route = page => page.evaluate(() => Object.fromEntries(new URL(location.href).searchParams))
const withPage = async (options, run) => {
  const { context, page, problems } = await open(options)
  try {
    await run(page)
    assert.deepEqual(problems, [], 'no console error or CSP violation')
  } finally {
    await context.close()
  }
}

await test('1280: sidebar 232, page 584, pane 456; heads and traffic space line up', () => withPage({ width: 1280 }, async page => {
  assert.equal((await box(page, '.g-sidebar')).w, 232)
  assert.equal((await box(page, '.g-page')).w, 584)
  assert.equal((await box(page, '.g-pane')).w, 456)
  assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'docked')
  // The panel's heads and the sidebar's top strip share a height.
  assert.equal((await box(page, '.g-sb-top')).h, 48, 'sidebar top strip')
  assert.equal((await box(page, '.g-page .g-head')).h, 48, 'page head')
  assert.equal((await box(page, '.g-pane-head')).h, 48, 'pane head')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
}))

await test('744 to 1279: a 72 px rail and the orchestrator docked at 340, 360 or 400 px, on every screen', () => withPage({ width: 744, height: 1133 }, async page => {
  const shell = page.locator('.g-shell')
  for (const view of ['needs', 'board', 'plan', 'landings']) {
    await page.evaluate(screen => window.__frame.nav.go({ workspace: 'w', screen, ticket: null, tab: null }), view)
    for (const [width, height, band, pane] of [[744, 1133, 'b', 340], [951, 585, 'c', 340], [1023, 800, 'c', 360], [1024, 1366, 'd', 360], [1133, 744, 'd', 400], [1279, 800, 'd', 400]]) {
      await resize(page, width, height)
      assert.deepEqual([await shell.getAttribute('data-band'), await shell.getAttribute('data-pane')], [band, 'docked'], `${view} at ${width}`)
      assert.deepEqual([(await box(page, '.g-sidebar')).w, (await box(page, '.g-pane')).w, (await box(page, '.g-page')).w], [72, pane, width - 72 - 8 - pane], `${view} at ${width}`)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${view} scrolls sideways at ${width}`)
    }
  }
  // The rail keeps the Needs you count and the agents' glyphs, and drops the words.
  assert.equal(await page.locator('.g-sidebar').getAttribute('data-mode'), 'rail')
  assert.equal(await page.locator('.g-rail-count').innerText(), '5')
  assert.equal(await page.locator('.g-agent .ui-sidebar-label').count(), 0)
  assert.ok(await page.locator('.g-agent .ui-status').count() >= 5)
  await resize(page, 1280)
  assert.equal((await box(page, '.g-sidebar')).w, 232)
}))

await test('a phone on its side: the rail stands in for the tabs, and Home is the orchestrator, full screen', () => withPage({ width: 594, height: 368, touch: true }, async page => {
  assert.equal(await page.locator('.g-tabbar').count(), 0)
  assert.equal(await page.locator('.g-phonetop').count(), 0)
  await page.getByRole('link', { name: 'Board' }).tap()
  assert.equal(await page.locator('.g-page').isVisible(), true)
  assert.equal(await page.locator('.g-pane').isVisible(), false)
  await page.getByRole('link', { name: 'Home' }).tap()
  assert.equal(await page.locator('.g-page').isVisible(), false)
  assert.equal((await box(page, '.g-pane')).w, 594 - 72 - 8)
  // The rail is taller than the window: it scrolls to its foot, there and docked on an iPhone's side.
  for (const [width, height] of [[594, 368], [844, 390]]) {
    await resize(page, width, height)
    await page.locator('.g-sb-foot .ui-icon-button').last().scrollIntoViewIfNeeded()
    const foot = await box(page, '.g-sb-foot')
    assert.ok(foot.y + foot.h <= height, `the foot ends at ${foot.y + foot.h} of ${height}`)
    assert.ok(await page.locator('.g-agent').count() >= 2, 'the Agents list still has rows')
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true)
  }
}))

await test('a folded pane opens as a sheet, and gets out of the way of whatever is opened (ov-2038)', () => withPage({ width: 834, height: 1194, touch: true, query: '?view=board' }, async page => {
  const mode = () => page.locator('.g-shell').getAttribute('data-pane')
  await page.getByRole('button', { name: 'Fold the orchestrator' }).tap()
  assert.equal(await mode(), 'collapsed')
  assert.equal((await box(page, '.g-pane')).w, 48)
  await key(page, `${mod}+j`)
  assert.equal(await mode(), 'overlay')
  assert.equal((await box(page, '.g-pane[data-sheet]')).w, 456)
  assert.notEqual(await page.locator('.g-pane[data-sheet]').evaluate(node => getComputedStyle(node).boxShadow), 'none')
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-composer')), true)
  await key(page, 'Escape')
  assert.equal(await mode(), 'collapsed')
  // Open over Needs you: Board, then a ticket. Each press lands, and the sheet is gone.
  await page.getByRole('link', { name: 'Needs you' }).tap()
  const sheet = async () => { await page.getByRole('button', { name: 'Open the orchestrator' }).tap(); assert.equal(await mode(), 'overlay') }
  await sheet()
  await page.getByRole('link', { name: 'Board' }).tap()
  assert.deepEqual([(await route(page)).view, await mode()], ['board', 'collapsed'])
  await sheet()
  await page.locator('.g-ticket').nth(3).tap({ position: { x: 60, y: 20 } })
  assert.equal(await mode(), 'collapsed')
  assert.ok((await route(page)).ticket, 'the ticket under the finger opened')
  // Opened from the keyboard, with no press on the page: the same.
  await sheet()
  await page.evaluate(() => window.__frame.nav.go({ workspace: 'w', screen: 'landings', ticket: null, tab: null }))
  await settled(page)
  assert.equal(await mode(), 'collapsed')
  // Its dock button pins it beside the page again.
  await sheet()
  await page.getByRole('button', { name: 'Dock the orchestrator' }).tap()
  assert.deepEqual([await mode(), await page.evaluate(() => window.__frame.store.read().ui.paneHome)], ['docked', 'docked'])
}))

// The owner's "not jarring" (Dec 17): turning the window keeps the conversation, what is typed, and the line being read.
await test('rotation keeps the conversation: the same thread, its draft, and the line at the top of the view', () => withPage({ width: 744, height: 1133, touch: true, query: '?view=board' }, async page => {
  await page.evaluate(() => {
    const words = 'The gate ran the browser walks again after the rebase, and every one of them passed on the second try. '
    window.__frame.runner.push({ kind: 'thread', terminal: 't-orch' }, { row: { put: Array.from({ length: 120 }, (_, i) => ({ id: `long${i}`, v: 1, thread: 't-orch', ord: 100 + i, kind: i % 4 ? 'prose' : 'turn', text: `Line ${i}. ${words.repeat(1 + i % 5)}` })) } })
  })
  await settled(page)
  const list = page.locator('[data-region="pane"] .v-list')
  const read = () => list.evaluate(node => {
    const top = node.getBoundingClientRect().top
    const row = [...node.querySelectorAll('.v-row')].map(each => ({ at: each.getBoundingClientRect(), text: each.textContent.slice(0, 9) })).sort((a, b) => a.at.top - b.at.top).find(each => each.at.bottom > top + 1)
    return { line: row?.text, bottom: node.scrollHeight - node.scrollTop - node.clientHeight, same: node === (window.__list ??= node) }
  })
  await page.locator('[data-region="pane"] textarea').fill('half a thought')
  const turn = async (width, height) => { await resize(page, width, height); await page.waitForTimeout(150) }
  // At the newest line it stays there.
  assert.ok((await read()).bottom <= 2)
  for (const size of [[1133, 744], [744, 1133]]) { await turn(...size); assert.ok((await read()).bottom <= 2, `the newest line at ${size}`) }
  // Scrolled back, the line being read stays at the top, upright and landscape and on a phone.
  await list.evaluate(node => { node.scrollTop = node.scrollHeight / 2 })
  await page.waitForTimeout(150)
  const was = (await read()).line
  for (const size of [[1133, 744], [744, 1133], [1024, 1366], [1366, 1024], [744, 1133]]) {
    await turn(...size)
    const now = await read()
    assert.deepEqual([now.line, now.same], [was, true], `${size}`)
  }
  // An iPhone turned upright shows its page, the Board; turned back, the conversation is where it was, and Home shows it there too.
  await turn(844, 390)
  assert.equal((await read()).line, was, 'on its side')
  await turn(390, 844)
  assert.equal(await page.locator('.g-pane').isVisible(), false)
  await page.getByRole('link', { name: 'Home' }).tap()
  await page.waitForTimeout(150)
  assert.deepEqual([(await read()).line, (await read()).same], [was, true], 'full screen')
  await turn(844, 390)
  assert.deepEqual([(await read()).line, (await read()).same], [was, true], 'docked again')
  assert.equal(await page.locator('[data-region="pane"] textarea').inputValue(), 'half a thought')
}))

await test('⌘⇧J folds the pane to a 48 px rail with its urgent glyph, and the choice is remembered', async () => {
  const { context, page, problems } = await open({ width: 1280 })
  try {
    await key(page, `${mod}+Shift+J`)
    assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'collapsed')
    assert.equal((await box(page, '.g-pane')).w, 48)
    assert.equal((await box(page, '.g-page')).w, 584 + 456 - 48)
    // One glyph for the orchestrator's most urgent state, the question as its tooltip.
    assert.equal(await page.locator('.g-pane-urgent .ui-status').getAttribute('data-status'), 'ask')
    assert.match(await page.locator('.g-pane-urgent').getAttribute('title'), /run the dead-hold test 50 times/)
    const marker = await page.evaluate(() => { window.__same = 1; return localStorage.getItem('farcooler.glacier.frame') })
    assert.equal(marker, '{"paneHome":"collapsed","sidebarFolded":false}')
    await page.reload()
    await page.waitForFunction(() => window.__frame?.ready)
    assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'collapsed')
    await key(page, `${mod}+Shift+J`)
    assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'docked')
    assert.deepEqual(problems, [])
  } finally {
    await context.close()
  }
})

await test('first run: the orchestrator takes over the panel, with no head, and no screen is current', () => withPage({ width: 1280, query: '?first' }, async page => {
  assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'takeover')
  assert.equal(await page.locator('.g-page').isHidden(), true)
  assert.equal(await page.locator('.g-pane-head').count(), 0)
  assert.equal(await page.locator('.g-sidebar [aria-current]').count(), 0, 'nothing is current, and no count')
  assert.equal(await page.locator('.ui-sidebar-count').count(), 0)
  const pane = await box(page, '.g-pane')
  assert.equal(pane.w, 1280 - 232 - 8)
  // The thread keeps its measure, centred.
  assert.equal((await box(page, '.g-pane-body > *')).w, 456)
  await page.evaluate(() => window.__frame.update({ firstRun: false }))
  assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'docked')
}))

await test('a phone: a tab bar, the orchestrator as Home, no sidebar', () => withPage({ width: 390, height: 844 }, async page => {
  assert.equal(await page.locator('.g-sidebar').count(), 0)
  const tabs = await page.locator('.g-tab').allInnerTexts()
  assert.deepEqual(tabs.map(t => t.split('\n')[0]), ['Needs you', 'Board', 'Home', 'Landings', 'More'])
  assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'takeover')
  assert.equal(await page.locator('.g-tab[aria-current="page"]').innerText(), 'Home')
  assert.equal(await page.locator('.g-page').isHidden(), true)
  const bar = await box(page, '.g-tabbar')
  assert.equal(bar.y + bar.h, 844)
  await page.getByRole('link', { name: /Board/ }).click()
  assert.equal(await page.locator('.g-page').isVisible(), true)
  assert.equal(await page.locator('.g-pane').isVisible(), false)
  assert.equal((await route(page)).view, 'board')
  // Under an open ticket the tab you came from stays lit.
  await page.evaluate(() => window.__frame.nav.go({ workspace: 'w', screen: 'board', ticket: 'ov-1743', tab: null }))
  assert.equal(await page.locator('.g-tab[aria-current="page"]').innerText(), 'Board')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  assert.ok((await box(page, '.g-tab')).h >= 44, 'touch targets')
}))

// ov-1931 (ov-1918 P4, P16, P17): by touch at 390, the tab bar reaches Plan, the agents, the runner and Settings
// without Search; the count is a badge; the head and the list share a left edge; the selected tab is the 28 px pill.
await test('a phone by touch: More holds Plan, Agents, the runner and Settings; the count is a badge; one left edge; a 28 px pill', async () => {
  for (const colorScheme of ['light', 'dark']) {
    await withPage({ width: 390, height: 844, touch: true, colorScheme }, async page => {
      const count = await box(page, '.g-tab-count')
      const icon = await box(page, '.g-tab[href*="needs"] .ui-icon')
      assert.ok(count.w >= 16 && count.h >= 16 && count.x < icon.x + icon.w + 8 && count.x + count.w > icon.x + icon.w - 8, `a badge on the icon, ${JSON.stringify({ count, icon })}`)
      await page.locator('.g-tab', { hasText: 'More' }).tap()
      await page.locator('.g-more').waitFor()
      await settled(page)
      const names = await page.locator('.g-more .ui-sidebar-label').allInnerTexts()
      assert.deepEqual([names[0], names.at(-2), names.at(-1)], ['Plan', 'studio', 'Settings'])
      assert.ok(names.includes('Dead-hold test flake'), `the agents are listed, ${names}`)
      for (const row of await page.locator('.g-more .ui-sidebar-item').all()) assert.ok((await row.boundingBox()).height >= 44, 'touch rows')
      if (out) await page.screenshot({ path: `${out}/phone-more-touch-${colorScheme}-390.png` })
      await page.locator('.g-more a', { hasText: 'Plan' }).tap()
      await page.locator('.g-more').waitFor({ state: 'detached' })
      assert.equal((await route(page)).view, 'plan')
      assert.equal(await page.locator('.g-tab[aria-current="page"]').innerText(), 'More')
      if (out) await page.screenshot({ path: `${out}/phone-plan-touch-${colorScheme}-390.png` })
      await page.locator('.g-tab', { hasText: 'More' }).tap()
      await page.locator('.g-more .ui-sidebar-item', { hasText: 'Settings' }).tap()
      await page.locator('.g-more').waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => window.__frame.settingsAsked), 1)
      // An agent opens from the sheet.
      await page.locator('.g-tab', { hasText: 'More' }).tap()
      await page.locator('.g-more .g-agent', { hasText: 'Dead-hold test flake' }).tap()
      await page.locator('.g-more').waitFor({ state: 'detached' })
      // The Board: the head and the list share a left edge, and the selected tab is a 28 px pill.
      await page.locator('.g-tab', { hasText: 'Board' }).tap()
      await page.locator('.g-board [role="tab"][aria-selected="true"]').waitFor()
      const pill = await box(page, '.g-board [role="tab"][aria-selected="true"]')
      assert.equal(pill.h, 28, `the pill, ${JSON.stringify(pill)}`)
      const edge = await page.evaluate(() => {
        const left = selector => { const n = document.querySelector(selector); return n && n.getBoundingClientRect().x }
        const text = selector => { const n = document.querySelector(selector); if (!n) return null; const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().x }
        return { head: text('.g-board-head h1'), glyph: left('.g-ticket .ui-glyph, .g-ticket svg') }
      })
      assert.equal(edge.head, edge.glyph, `one left edge, ${JSON.stringify(edge)}`)
      if (out) await page.screenshot({ path: `${out}/phone-board-touch-${colorScheme}-390.png` })
    })
  }
})

await test('F6 cycles sidebar, page and pane, and Tab has one stop in the sidebar', () => withPage({ width: 1280 }, async page => {
  // Focus starts in the page, on its list.
  assert.deepEqual((await where(page)).region, 'page')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'listbox')
  await key(page, 'F6')
  assert.equal((await where(page)).region, 'pane')
  await key(page, 'F6')
  assert.equal((await where(page)).region, 'sidebar')
  await key(page, 'F6')
  assert.equal((await where(page)).region, 'page')
  await key(page, 'Shift+F6')
  assert.equal((await where(page)).region, 'sidebar')
  // One stop: Tab leaves the sidebar at once, for the page head's control.
  await key(page, 'Tab')
  assert.deepEqual(await where(page).then(w => `${w.region}:${w.tag}`), 'page:BUTTON')
  // The page's stops: its head's control, then its list; then the pane's fold button, its thread, its composer.
  const order = []
  for (let i = 0; i < 4; i++) {
    await key(page, 'Tab')
    const w = await where(page)
    order.push(`${w.region}:${w.tag}`)
  }
  assert.deepEqual(order, ['page:DIV', 'pane:BUTTON', 'pane:DIV', 'pane:TEXTAREA'])
}))

await test('the arrow keys walk the sidebar: items, then the Agents list, then the foot, and back', () => withPage({ width: 1280 }, async page => {
  await key(page, 'F6')
  await key(page, 'F6')
  assert.equal((await where(page)).region, 'sidebar')
  const here = () => page.evaluate(() => {
    const node = document.activeElement
    return (node?.getAttribute('aria-label') ?? node?.textContent?.trim().split('\n')[0] ?? '').replace(/\d+$/, '')
  })
  // F6 lands on the current screen's item: the sidebar's one tab stop.
  assert.equal(await here(), 'Board')
  await key(page, 'ArrowUp')
  assert.equal(await here(), 'Needs you')
  await key(page, 'ArrowUp')
  assert.equal(await here(), 'Search')
  for (const next of ['Needs you', 'Board', 'Plan', 'Landings']) {
    await key(page, 'ArrowDown')
    assert.equal(await here(), next)
  }
  await key(page, 'ArrowDown')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'listbox', await here())
  assert.equal(await here(), 'Agents')
  // Inside the list the arrows move the row; past its last row they go on to the foot.
  const rows = await page.evaluate(() => window.__frame.store.read().server.agent.byId.size)
  // The list's first row is active on entering, so `rows` presses is the last row's step and one past it.
  for (let i = 0; i < rows; i++) await key(page, 'ArrowDown')
  assert.equal((await where(page)).region, 'sidebar')
  assert.notEqual(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'listbox')
  await key(page, 'ArrowUp')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'listbox')
  // Enter on an agent opens its ticket; no reload.
  await page.evaluate(() => { window.__same = 1 })
  await key(page, 'Home')
  await key(page, 'ArrowDown')
  await key(page, 'Enter')
  assert.equal((await route(page)).ticket, 'ov-1744')
  assert.equal(await page.evaluate(() => window.__same), 1)
  // While a ticket is open the sidebar marks its agent, not Board.
  assert.equal(await page.locator('.g-agent[aria-current="page"]').innerText(), 'Lander · ov-1744')
  assert.equal(await page.locator('.g-sb-group [aria-current="page"]').count(), 0)
  // The cursor sitting on the open agent, focus in the page: the open agent stays lit.
  const lit = await page.evaluate(() => {
    const agent = document.querySelector('.g-agent[aria-current="page"]')
    agent.setAttribute('data-active', 'true')
    document.activeElement instanceof HTMLElement && document.activeElement.blur()
    const inList = !!agent.closest('.v-list:not(:focus-within)')
    return { inList, fill: getComputedStyle(agent).backgroundColor }
  })
  assert.ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(lit.fill), `the open agent keeps its fill with focus elsewhere: ${lit.fill}`)
}))

await test('G then I, B, P, L goes to that screen without a reload; ⌘[ goes back', () => withPage({ width: 1280 }, async page => {
  await page.evaluate(() => { window.__same = 1 })
  for (const [second, view] of [['i', 'needs'], ['p', 'plan'], ['l', 'landings'], ['b', 'board']]) {
    await key(page, 'g')
    await key(page, second)
    assert.equal((await route(page)).view, view, `G ${second}`)
    assert.equal(await page.locator(`.g-sb-group a[aria-current="page"]`).innerText().then(t => t.split('\n')[0]), { needs: 'Needs you', plan: 'Plan', landings: 'Landings', board: 'Board' }[view])
  }
  await key(page, `${mod}+[`)
  assert.equal((await route(page)).view, 'landings')
  await key(page, `${mod}+[`)
  assert.equal((await route(page)).view, 'plan')
  assert.equal(await page.evaluate(() => window.__same), 1, 'no reload')
  // G in the composer is a letter.
  await key(page, `${mod}+j`)
  await page.keyboard.type('gi')
  assert.equal(await page.locator('[data-composer]').inputValue(), 'gi')
  assert.equal((await route(page)).view, 'plan')
}))

for (const [width, touch] of [[1280, false], [768, true], [390, true]]) {
  await test(`${width}: after G then B no ring wraps a region; the ring and fill sit on the current row while the list has the keyboard`, () => withPage({ width, height: width === 390 ? 844 : 800, touch }, async page => {
    const look = () => page.evaluate(() => {
      const ring = el => !!el && getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) > 0
      const list = document.querySelector('.g-page .v-list')
      const row = list?.querySelector('.v-row[aria-selected="true"] [data-active]:not([data-active="false"])')
      return { list: ring(list), regions: [...document.querySelectorAll('[data-region]')].some(ring), row: ring(row), focused: document.activeElement === list }
    })
    await key(page, 'g')
    await key(page, 'b')
    const after = await look()
    assert.equal(after.regions, false, 'no region has a ring')
    assert.equal(after.list, false, 'the list has no ring')
    // Put the list in keyboard focus with a real cursor. A phone has no G-then-B focus hand-off (a touch tap focuses nothing), so tap a row first.
    await page.locator('.g-page .v-row').first().click()
    await key(page, 'j')
    const on = await look()
    assert.equal(on.focused, true, 'the list has keyboard focus after a click and J')
    assert.equal(on.row, true, 'the current row has the ring while the list has the keyboard')
    assert.equal(on.regions || on.list, false, 'no region or list ring while focused')
    const fillOf = () => page.evaluate(() => {
      const mark = document.querySelector('.g-page .v-list .v-row[aria-selected="true"] [data-active]:not([data-active="false"])')
      return mark ? getComputedStyle(mark).backgroundColor : null
    })
    const clear = /^(rgba\(0, 0, 0, 0\)|transparent)$/
    const lit = await fillOf()
    assert.ok(lit !== null && !clear.test(lit), `the cursor fill shows while the list has focus: ${lit}`)
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
    const away = await look()
    assert.deepEqual([away.regions, away.list, away.row], [false, false, false], 'with focus elsewhere nothing is ringed')
    const gone = await fillOf()
    assert.ok(gone !== null && clear.test(gone), `no cursor fill with focus elsewhere: ${gone}`)
  }))
}

for (const [width, touch] of [[1280, false], [768, true], [390, true]]) {
  await test(`${width}: clicking a row leaves no ring round a region or the list; the current row has its own ring`, () => withPage({ width, height: width === 390 ? 844 : 800, touch }, async page => {
    const rings = () => page.evaluate(() => {
      const ring = el => !!el && getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) > 0
      const list = document.querySelector('.g-page .v-list')
      return { list: ring(list), regions: [...document.querySelectorAll('[data-region]')].some(ring) }
    })
    await key(page, 'g')
    await key(page, 'b')
    await page.locator('.g-page .v-row').first().click()
    const clicked = await rings()
    assert.deepEqual([clicked.regions, clicked.list], [false, false], 'a click on a row leaves no ring round a region or the list')
    await key(page, 'j')
    const row = await page.evaluate(() => {
      const list = document.querySelector('.g-page .v-list')
      const sel = list?.querySelector('.v-row[aria-selected="true"] [data-active]:not([data-active="false"])')
      const r = sel?.getBoundingClientRect()
      const slot = sel?.closest('.v-row')?.getBoundingClientRect()
      return { focused: document.activeElement === list, ring: !!sel && getComputedStyle(sel).outlineStyle !== 'none', radius: sel ? getComputedStyle(sel).borderTopLeftRadius : '', fill: sel ? getComputedStyle(sel).backgroundColor : '', h: r?.height ?? 0, slotH: slot?.height ?? 0 }
    })
    assert.equal(row.focused, true, 'the list has keyboard focus after J')
    assert.equal(row.ring, true, 'the current row has the ring while the list has the keyboard')
    assert.ok(row.h >= row.slotH, `the ring and the fill share the row's own box (${row.h} px), not a shorter slot (${row.slotH} px)`)
    assert.equal(row.radius, '6px', 'the ring follows the row corners (--r-md), not a square box')
  }))
}

await test('⌘K reaches every screen, every agent and every workspace; ⌘J goes to the composer and back', () => withPage({ width: 1280 }, async page => {
  await page.evaluate(() => { window.__same = 1 })
  for (const [name, view] of [['Needs you', 'needs'], ['Plan', 'plan'], ['Landings', 'landings'], ['Board', 'board']]) {
    await key(page, `${mod}+k`)
    await page.getByRole('combobox', { name: 'Search commands' }).fill(name)
    await key(page, 'Enter')
    assert.equal((await route(page)).view, view, name)
  }
  await key(page, `${mod}+k`)
  await page.getByRole('combobox').fill('glacier')
  await key(page, 'Enter')
  // An asking agent opens its ask on Needs you, not its ticket (ov-1894).
  assert.equal((await route(page)).view, 'needs')
  await key(page, `${mod}+o`)
  assert.deepEqual(await page.getByRole('option').allInnerTexts(), ['Far Cooler', 'Side project'])
  await page.getByRole('option', { name: 'Side project' }).click()
  assert.equal(await page.evaluate(() => window.__frame.workspaceAsked), 'x')
  await key(page, `${mod}+,`)
  assert.equal(await page.evaluate(() => window.__frame.settingsAsked), 1)
  assert.equal(await page.evaluate(() => window.__same), 1, 'no reload')
  // ⌘J to the composer; again, back to where it was.
  await page.locator('.g-page .v-list').focus()
  await key(page, `${mod}+j`)
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-composer')), true)
  await key(page, `${mod}+j`)
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'listbox')
  assert.equal((await where(page)).region, 'page')
  // ? shows the map, and the palette lists the same keys.
  await page.locator('.g-page .v-list').focus()
  await key(page, 'Shift+?')
  assert.ok(await page.getByText('Keyboard map').first().isVisible())
  await key(page, 'Escape')
}))

await test('off a Mac, Ctrl chords work in the page and a terminal keeps its own', async () => {
  const { context, page, problems } = await open({ width: 1280, platform: 'Linux x86_64' })
  try {
    await key(page, 'Control+k')
    assert.ok(await page.getByRole('combobox', { name: 'Search commands' }).isVisible())
    await key(page, 'Escape')
    await page.evaluate(() => {
      const term = document.createElement('div')
      term.className = 'xterm'
      term.innerHTML = '<textarea aria-label="Terminal"></textarea>'
      document.querySelector('.g-page').append(term)
      term.querySelector('textarea').focus()
    })
    await key(page, 'Control+k')
    assert.equal(await page.getByRole('combobox', { name: 'Search commands' }).count(), 0)
    await key(page, 'Alt+Shift+K')
    assert.ok(await page.getByRole('combobox', { name: 'Search commands' }).isVisible())
    assert.deepEqual(problems, [])
  } finally {
    await context.close()
  }
})

await test('Electron: a draggable title region, clickable parts that are not, no reload', () => withPage({ width: 1280, desktop: true }, async page => {
  assert.equal(await page.locator('.g-shell').getAttribute('data-desktop'), 'mac')
  const region = selector => page.locator(selector).first().evaluate(node => getComputedStyle(node).getPropertyValue('-webkit-app-region'))
  assert.equal(await region('.g-sb-top'), 'drag')
  assert.equal(await region('.g-page .g-head'), 'drag')
  assert.equal(await region('.g-pane-head'), 'drag')
  assert.equal(await region('.g-sb-top button'), 'no-drag')
  assert.equal(await region('.g-pane-head button'), 'no-drag')
  assert.equal(await region('.g-sb-group a'), 'none')
  // The traffic lights are where the wrapper is told to put them.
  assert.deepEqual(await page.evaluate(() => window.__lights), { x: 16, y: 18 })
  await resize(page, 1200)
  await page.waitForFunction(() => window.__lights.x === 10)
  const lights = await page.evaluate(() => window.__lights)
  assert.deepEqual(lights, { x: 10, y: 18 })
  // Centred on the 72 px rail: three lights 52 px wide.
  const rail = (await box(page, '.g-sidebar')).w
  assert.equal(lights.x + 52 / 2, rail / 2)
  // The rail's top strip leaves the lights alone: no button under them.
  assert.equal(await page.locator('.g-sb-top button').count(), 0)
  // Not in a browser.
  const plain = await open({ width: 1280 })
  assert.equal(await plain.page.locator('.g-shell').getAttribute('data-desktop'), null)
  assert.equal(await plain.page.evaluate(() => getComputedStyle(document.querySelector('.g-sb-top')).getPropertyValue('-webkit-app-region')), 'none')
  await plain.context.close()
}))

await test('⌘\\ folds the sidebar at 1280 and opens it over the page below', () => withPage({ width: 1280 }, async page => {
  await key(page, `${mod}+Backslash`)
  assert.equal((await box(page, '.g-sidebar')).w, 72, 'folded')
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('farcooler.glacier.frame')).sidebarFolded), true)
  await key(page, `${mod}+Backslash`)
  assert.equal((await box(page, '.g-sidebar')).w, 232, 'unfolded')
  await resize(page, 1150)
  await key(page, `${mod}+Backslash`)
  const over = await box(page, '.g-sidebar-over')
  assert.equal(over.w, 232)
  assert.equal((await where(page)).region, 'sidebar')
  assert.equal(await page.locator('.g-sidebar-over .g-switch').isVisible(), true)
  assert.equal((await box(page, '.g-page')).w, 1150 - 72 - 8 - 400, 'the page does not move')
  await key(page, 'Escape')
  assert.equal(await page.locator('.g-sidebar-over').count(), 0)
}))

await test('the Agents list is virtualized, and one agent changing touches one row', () => withPage({ width: 1280, height: 900 }, async page => {
  await page.evaluate(() => window.__frame.addAgents(3000))
  await page.waitForFunction(() => window.__frame.store.read().server.agent.byId.size > 3000)
  const drawn = await page.locator('.g-sb-list .v-row').count()
  assert.ok(drawn < 60, `${drawn} rows in the DOM for 3,007 agents`)
  // One agent changes: one row's DOM, nothing else in the sidebar.
  await page.evaluate(() => {
    window.__muts = 0
    new MutationObserver(list => { window.__muts += list.length }).observe(document.querySelector('.g-shell'), { subtree: true, childList: true, attributes: true, characterData: true })
  })
  await page.evaluate(() => window.__frame.changeAgent('a1744', 'ask'))
  await page.waitForFunction(() => window.__frame.store.read().server.agent.byId.get('a1744').glyph === 'ask')
  await page.waitForTimeout(100)
  const changed = await page.evaluate(() => window.__muts)
  assert.ok(changed > 0 && changed <= 12, `${changed} DOM changes for one agent`)
}))

await test('idle: nothing is read on a clock', () => withPage({ width: 1280 }, async page => {
  const before = await page.evaluate(() => window.__frame.runner.bytesIn)
  await page.waitForTimeout(1500)
  assert.equal(await page.evaluate(() => window.__frame.runner.bytesIn), before)
}))

// The sidebar on one grid (ov-1909): with a mouse and with a finger, whole and as a rail, open over a tablet's page.
const grid = page => page.evaluate(() => {
  const bar = [...document.querySelectorAll('.g-sidebar')].at(-1)
  const all = selector => [...bar.querySelectorAll(selector)].filter(node => node.getClientRects().length)
  const box = node => node.getBoundingClientRect()
  const round = value => Math.round(value * 2) / 2
  const inner = box(bar)
  const marks = all('.ui-sidebar-item > .ui-icon, .ui-sidebar-item > .ui-status')
  const words = all('.ui-sidebar-item > .ui-sidebar-label')
  const text = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect() }
  return {
    mode: bar.dataset.mode,
    centres: [...new Set(marks.map(node => round(box(node).x + box(node).width / 2 - inner.x)))],
    labels: [...new Set(words.map(node => round(box(node).x - inner.x)))],
    heading: round(text(bar.querySelector('.g-sb-heading span')).x - inner.x),
    switcher: bar.querySelector('.g-switch-name') && round(box(bar.querySelector('.g-switch-name')).x - inner.x),
    ends: [...new Set(all('.ui-sidebar-count, .g-switch > .ui-icon, .g-sb-top .ui-icon, .g-sb-foot > .ui-icon-button > .ui-icon').map(node => round(inner.right - box(node).right)))],
    heights: [...new Set(all('.ui-sidebar-item, .g-switch').map(node => round(box(node).height)))],
    middle: round(inner.width / 2),
    icon: all('.ui-sidebar-item > .ui-icon')[0] && round(box(all('.ui-sidebar-item > .ui-icon')[0]).x - inner.x),
  }
})

for (const [name, width, height, touch] of [['1280', 1280, 800, false], ['1100 rail', 1100, 760, false], ['tablet 834', 834, 1194, true], ['tablet 1194', 1194, 834, true], ['tablet 1366', 1366, 1024, true]]) {
  await test(`the sidebar is on one grid: ${name}`, () => withPage({ width, height, touch }, async page => {
    const check = async () => {
      const at = await grid(page)
      assert.equal(at.heights.length, 1, `one row height, got ${at.heights}`)
      assert.ok(at.heights[0] >= (touch ? 44 : 28), `rows are ${at.heights[0]} px`)
      if (at.mode === 'rail') {
        assert.deepEqual(at.centres, [at.middle], 'every glyph on the rail\'s centre line')
        return
      }
      assert.equal(at.centres.length, 1, `one icon column, got ${at.centres}`)
      assert.equal(at.labels.length, 1, `one label column, got ${at.labels}`)
      assert.equal(at.heading, at.icon, 'the section label starts where the icons do')
      assert.equal(at.switcher, at.icon, 'the workspace starts where the icons do')
      assert.equal(at.ends.length, 1, `one right edge for counts and controls, got ${at.ends}`)
    }
    await check()
    if ((await page.locator('.g-shell').getAttribute('data-sidebar')) !== 'full') {
      await key(page, `${mod}+\\`)
      assert.equal((await grid(page)).mode, 'full', 'the sidebar opened over the page')
      await check()
    }
  }))
}

// A tapped notification (ov-1926) on a phone: the link the push worker opens for one ticket is the ticket's own page on
// the Board, under its own head, not Home. The same link without `view` (the worker's before) lands on Home. The
// worker's test (web-push-worker.test.ts) shows it writes this link; this one that the worker's own check lets it through.
const pushed = await build({ entryPoints: ['src/web-push-worker.ts'], bundle: true, write: false, format: 'esm', logLevel: 'error' })
const { pushWorker } = await import(`data:text/javascript;base64,${Buffer.from(pushed.outputFiles[0].text).toString('base64')}`)
const workerOpens = new Function(`${pushWorker.match(/^const OPEN = .*;$/m)[0]} return OPEN`)()
const tapped = '?runner=run-1&workspace=3c0ffee0-0000-4000-8000-0000000000a1&view=board&ticket=6f1c0d1e-0000-4000-8000-000000001899'
await test('a phone: a tapped notification opens its ticket on the Board, not Home', async () => {
  assert.ok(workerOpens.test(`/${tapped}`), 'the worker opens it')
  await withPage({ width: 390, height: 844, touch: true, query: tapped }, async page => {
    assert.equal(await page.locator('.g-shell').getAttribute('data-screen'), 'board')
    assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'none')
    assert.equal(await page.locator('.g-tab[aria-current="page"]').innerText(), 'Board')
    // The ticket's own head stands in for the phone's top bar.
    assert.equal(await page.locator('.g-phonetop').count(), 0)
    assert.equal((await route(page)).ticket, '6f1c0d1e-0000-4000-8000-000000001899')
  })
  await withPage({ width: 390, height: 844, touch: true, query: tapped.replace('&view=board', '') }, async page => {
    assert.equal(await page.locator('.g-shell').getAttribute('data-screen'), 'home')
    assert.equal(await page.locator('.g-phonetop').count(), 1)
  })
})

// A phone (ov-1909): no field small enough for iOS to zoom to, and no text for Safari to enlarge.
await test('a phone: every field is 16 px or more, so focusing one zooms nothing', () => withPage({ width: 390, height: 844, touch: true }, async page => {
  const small = () => page.evaluate(() => [...document.querySelectorAll('input, textarea, select')]
    .filter(node => parseFloat(getComputedStyle(node).fontSize) < 16).map(node => `${node.tagName}.${node.className}`))
  await page.evaluate(() => window.__frame.nav.go({ workspace: 'w', screen: 'home', ticket: null, tab: null }))
  await page.waitForSelector('.g-composer textarea')
  // The old views' fields, by the rules that size each (app.css, chat.css): the harness draws none of them.
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', `<div id="probe"><textarea class="chat-input"></textarea>
    <div class="connect-row"><input></div><div class="start-work"><label><select></select></label></div>
    <div class="engine-confirm"><label><textarea></textarea></label></div><div class="devices"><textarea></textarea></div></div>`))
  assert.deepEqual(await small(), [])
  assert.equal(await page.locator('#probe .connect-row input').evaluate(node => getComputedStyle(node).fontSize), '20px', 'the code field stays large')
  await key(page, `${mod}+k`)
  await page.waitForSelector('.ui-palette-input')
  assert.deepEqual(await small(), [])
}))

// The orchestrator's own line, as its transcript holds it (ov-1909): a plain paragraph, which iOS Safari drew huge.
const LINE = 'The runner restarted, and three tickets are waiting to resume. Checking that they pick back up.'
await test('a lone line between tool calls is body text, and Safari may not enlarge it', () => withPage({ width: 390, height: 844, touch: true }, async page => {
  await page.evaluate(() => window.__frame.nav.go({ workspace: 'w', screen: 'home', ticket: null, tab: null }))
  await page.evaluate(text => window.__frame.runner.push({ kind: 'thread', terminal: 't-orch' }, { row: { put: [
    { id: 'lone', v: 1, thread: 't-orch', ord: 9000, kind: 'prose', text },
  ] } }), LINE)
  const row = page.locator('.g-thread-row[data-kind="prose"]', { hasText: LINE })
  await row.waitFor()
  assert.equal(await row.locator('h1, h2, h3, h4, h5, h6').count(), 0)
  assert.equal(await row.getByText(LINE).evaluate(node => getComputedStyle(node).fontSize), await page.evaluate(() => getComputedStyle(document.querySelector('.g-shell')).fontSize))
  // What stops Safari's autosizing, which Chromium doesn't do, so its size alone proves nothing.
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('text-size-adjust')), '100%')
}))

// A connection coming back by itself (ov-1909): a small spinner in the phone's top bar, or the sidebar's foot, or a
// ticket's tab bar on a phone, and no notice. It goes when the connection is back.
const comingBack = (page, busy) => page.evaluate(words => window.__frame.update({ runner: { label: 'studio', detail: '', busy: words } }), busy)
const SPINNER = 'Reconnecting to studio…'
for (const [width, touch, where] of [[390, true, '.g-phonetop'], [834, true, '.g-sb-foot'], [1280, false, '.g-sb-foot']]) {
  await test(`reconnecting at ${width}: one spinner, in ${where}`, () => withPage({ width, height: 844, touch }, async page => {
    assert.equal(await page.locator('.ui-linking').count(), 0)
    await comingBack(page, SPINNER)
    await page.locator(`${where} .ui-linking[title="${SPINNER}"]`).waitFor()
    assert.equal(await page.locator('.ui-linking').count(), 1)
    const at = await box(page, '.ui-linking')
    assert.ok(at.x >= 0 && at.x + at.w <= width && at.w <= 44, `the spinner is small and on screen, ${JSON.stringify(at)}`)
    // Its words are for a screen reader: they take no room beside it.
    const said = await box(page, '.ui-linking > .sr-only')
    assert.ok(said.w <= 1 && said.h <= 1, `the spinner's words are drawn, ${JSON.stringify(said)}`)
    if (out) await page.screenshot({ path: join(out, `reconnecting-${width}.png`) })
    await comingBack(page, '')
    await page.locator('.ui-linking').waitFor({ state: 'detached' })
  }))
}
await test('reconnecting on a phone\'s ticket, which has its own head: the spinner is in the tab bar', () => withPage({ width: 390, height: 844, touch: true }, async page => {
  await page.evaluate(() => window.__frame.nav.go({ workspace: 'w', screen: 'board', ticket: 'ov-1747', tab: null }))
  await comingBack(page, SPINNER)
  await page.locator('.g-tabbar .ui-linking').waitFor()
  assert.equal(await page.locator('.ui-linking').count(), 1)
}))

// Screenshots: each width, light and dark.
if (out) {
  for (const colorScheme of ['light', 'dark']) {
    for (const [name, width, height] of [['744', 744, 1133], ['1024', 1024, 1366], ['1100', 1100, 760], ['1280', 1280, 800], ['1600', 1600, 900], ['phone', 390, 844]]) {
      const { context, page } = await open({ width, height, colorScheme, desktop: width > 700 })
      await page.waitForTimeout(100)
      if (name === 'phone') await page.evaluate(() => window.__frame.nav.go({ workspace: 'w', screen: 'home', ticket: null, tab: null }))
      await page.screenshot({ path: `${out}/frame-${name}-${colorScheme}.png` })
      if (width === 1280 && colorScheme === 'light') {
        await key(page, `${mod}+k`)
        await page.screenshot({ path: `${out}/frame-palette-light.png` })
        await key(page, 'Escape')
        await key(page, `${mod}+Shift+J`)
        await page.screenshot({ path: `${out}/frame-1280-pane-folded-light.png` })
        await key(page, `${mod}+j`)
        await page.screenshot({ path: `${out}/frame-1280-sheet-light.png` })
      }
      await context.close()
    }
  }
  for (const colorScheme of ['light', 'dark']) {
    for (const [name, width, height] of [['tablet-834', 834, 1194], ['tablet-1194', 1194, 834]]) {
      const { context, page } = await open({ width, height, colorScheme, touch: true })
      await page.waitForTimeout(100)
      await page.screenshot({ path: `${out}/frame-${name}-${colorScheme}.png` })
      await key(page, `${mod}+\\`)
      await page.screenshot({ path: `${out}/frame-${name}-sidebar-${colorScheme}.png` })
      await context.close()
    }
  }
  for (const colorScheme of ['light', 'dark']) {
    for (const [name, width, height, touch] of [['phone', 390, 844, true], ['1280', 1280, 800, false]]) {
      const { context, page } = await open({ width, height, colorScheme, touch })
      await comingBack(page, SPINNER)
      await page.screenshot({ path: `${out}/frame-reconnecting-${name}-${colorScheme}.png` })
      await context.close()
    }
  }
  const first = await open({ width: 1280, query: '?first' })
  await first.page.screenshot({ path: `${out}/frame-1280-first-run-light.png` })
  await first.context.close()
}

await browser.close()
finish(failures)
