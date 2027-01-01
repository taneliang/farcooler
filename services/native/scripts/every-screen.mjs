#!/usr/bin/env node
// Every screen of the app (ov-2095) in its own React Native tree, through
// react-native-web (`npx expo export --platform web`), in headless Chromium, on
// the stand-in runner: at a phone's width, light and dark, with a picture of each
// from its top and from its end. With `--text largest` the words are as large as
// the phone's largest setting makes them (src/shared/text.web.tsx).
//
// It fails where a screen is wider than the page, where words are cut that
// nothing says may be, where a row of Home's that leads to a page ends in an
// ellipsis, where Changes' words aren't the size the setting asks for, its code
// doesn't scroll sideways or wraps, where a line's color stops short of the
// longest one's end (ov-2194), where a tab's name breaks inside a word, where the words of Home's or
// the Plan's rows start on more than one edge, where what is at the end of a Plan's
// row is off its title's baseline, or where something throws. What a phone's own bars do with large
// text, and its fields, only a phone can show.
//
//   node scripts/every-screen.mjs EXPORT_DIR --out DIR [--look android] [--text largest] [--only REGEX]

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

// The web client's own browser: this package has none.
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')
const said = (name, or) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : or
const dir = resolve(process.argv[2])
const out = resolve(said('--out'))
const look = said('--look', 'ios'), text = said('--text', 'usual'), only = new RegExp(said('--only', ''))
mkdirSync(out, { recursive: true })
/// `useWindowDimensions().fontScale` at that setting, which react-native-web always says is 1.
const scale = text !== 'largest' ? 1 : look === 'android' ? 2 : 3.1

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' }
let scaled = 0
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  const body = readFileSync(path)
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' })
    .end(extname(path) === '.js' ? body.toString().replace(/\bfontScale:1\b/g, () => { scaled++; return `fontScale:${scale}` }) : body)
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
const failures = []

/// A long press on the strip, by a finger.
async function holdStrip(page) {
  // Beside the chat's own column (ov-2273) there is no strip until that is hidden.
  const hide = page.getByTestId('hide-beside').filter({ visible: true })
  if (await hide.count()) { await hide.tap(); await page.waitForTimeout(600) }
  const { x, y, width, height } = await page.getByTestId('strip-chat').filter({ visible: true }).boundingBox(), cdp = await page.context().newCDPSession(page)
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  await touch('touchStart', [{ x: x + width / 3, y: y + height / 2 }])
  await page.waitForTimeout(700)
  await touch('touchEnd', [])
  await page.getByTestId('strip-menu-card').waitFor()
}
/// Workspaces' names whole, and the strip's menu over the strip, from its start.
const namesFaults = (page, names) => page.evaluate(names => {
  const shown = id => [...document.querySelectorAll(`[data-testid="${id}"]`)].find(n => n.getClientRects().length && n.checkVisibility({ visibilityProperty: true }))
  const all = [...document.querySelectorAll(`[data-testid^="${names}"]`)], found = all.length < 2 ? ['no names'] : []
  for (const n of all) if (n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1 && getComputedStyle(n).webkitLineClamp !== 'none') found.push(`a name is cut: ${n.textContent}`)
  const card = shown('strip-menu-card')
  if (card) {
    const menu = card.firstElementChild.getBoundingClientRect(), by = shown('chat-spaces')?.getBoundingClientRect(), box = shown('pane-box')?.closest('[data-testid="chat"]')?.getBoundingClientRect()
    // In the chat's own column it is under the button that opens it, as far from either side.
    if (by && box) {
      if (Math.abs(menu.left - by.left) > 1 || Math.abs(menu.left - box.left - (box.right - menu.right)) > 2 || menu.top < by.bottom) found.push(`the menu is from ${menu.left} to ${menu.right}, by a button from ${by.left} in a column from ${box.left} to ${box.right}`)
      return found
    }
    const strip = shown('strip-card').getBoundingClientRect(), gap = strip.top - menu.bottom
    if (Math.abs(menu.left - strip.left) > 1 || gap < 4 || gap > 12) found.push(`the menu is from ${menu.left} and ${gap} over a strip from ${strip.left}`)
    if (menu.top < 0 || menu.right > strip.right + 1) found.push('the menu is past the window, or the strip')
  }
  return found
}, names)

/// The workspace's name over a list starts where the page's title does (ov-2246), where both are at the start of a line.
const nameFaults = page => page.evaluate(() => {
  const seen = selector => [...document.querySelectorAll(selector)].filter(n => n.getClientRects().length && n.checkVisibility({ visibilityProperty: true }))
  const left = n => { const range = document.createRange(); range.selectNodeContents(n); return range.getBoundingClientRect().left }
  return seen('[data-testid$="-workspace"]').flatMap(name => {
    const from = left(name), title = seen('[role="heading"]').find(n => n.getBoundingClientRect().bottom <= name.getBoundingClientRect().top + 1 && Math.abs(left(n) - from) < 40)
    return title && Math.abs(left(title) - from) > 1 ? [`the workspace's name starts at ${from}, under a title at ${left(title)}`] : []
  })
})

/// The name is as far under the title in every list, and what is first under it as far under the name: tabs, a card, or a
/// group's words. In the usual text, whose lines are as tall as they say.
const overFaults = (page, at) => page.evaluate(at => {
  const seen = selector => [...document.querySelectorAll(selector)].filter(n => n.getClientRects().length && n.checkVisibility({ visibilityProperty: true })).map(n => n.getBoundingClientRect())
  const [name] = seen(`[data-testid="${at}-workspace"] [dir="auto"]`)
  if (!name) return ['no workspace\'s name over the list']
  const column = seen('[data-testid="column-list"]')[0] ?? { left: 0, right: innerWidth, top: 0 }
  const title = seen('[role="heading"]').filter(r => r.bottom <= name.top + 1 && r.left >= column.left - 1 && r.left < column.right).at(-1)
  // Each is the first thing with words or a fill of its own under it.
  const filled = [...document.querySelectorAll('[dir="auto"], [role="tablist"], [role="radiogroup"]')].filter(n => n.getClientRects().length && n.checkVisibility({ visibilityProperty: true })).map(n => {
    let up = n, box = n.getBoundingClientRect()
    for (; up && up !== document.body; up = up.parentElement) { const its = getComputedStyle(up); if (parseFloat(its.borderTopLeftRadius) >= 8 && !/, 0\)$|transparent/.test(its.backgroundColor)) box = up.getBoundingClientRect() }
    return box
  }).filter(r => r.top >= name.bottom - 1 && r.left >= column.left - 1 && r.left < column.right)
  const under = Math.min(...filled.map(r => r.top)) - name.bottom, found = []
  if (Math.abs(under - 12) > 1) found.push(`${under} px under the workspace's name, not 12`)
  // The title is in the middle of a bar that is 64 tall here.
  if (title && Math.abs(name.top - (title.top + title.bottom) / 2 - 36) > 1) found.push(`the workspace's name is ${name.top - (title.top + title.bottom) / 2} px under its title's middle, not 36`)
  return found
}, at)
/// The chat's name is whole, whatever its buttons leave (ov-2246).
const headFaults = page => page.evaluate(() => [...document.querySelectorAll('[data-testid="chat-whom"] [dir="auto"]')].filter(n => n.checkVisibility({ visibilityProperty: true }) && (n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight + 2)).map(n => `the chat's name is cut: ${n.textContent}`))

/// The words of each that say it is drawn, and what to press first.
const SCREENS = {
  home: { at: 'home', has: 'home-list' }, plan: { at: 'plan', has: 'plan-list' }, needs: { at: 'needs' }, board: { at: 'board', has: 'board-list' }, landings: { at: 'landings', has: 'landings-list' },
  'landings-opened': { at: 'landings', has: 'landings-list', press: page => page.getByRole('button', { name: /^Failed · ov-1958/ }).tap() },
  ...Object.fromEntries(['activity', 'terminal', 'brief', 'changes'].map(tab => [`ticket-${tab}`, { at: 'ticket/t-1951', has: `ticket-tab-${tab}`, press: page => page.getByTestId(`ticket-tab-${tab}`).tap() }])),
  'ticket-file': { at: 'ticket/t-1951', has: 'ticket-tab-changes', press: async page => { await page.getByTestId('ticket-tab-changes').tap(); await page.getByRole('button', { name: 'Files', exact: true }).tap(); await page.getByRole('button', { name: 'README.md' }).tap() } },
  'ticket-start': { at: 'ticket/t-1949', has: 'ticket-tab-activity' },
  'ticket-menu': { at: 'ticket/t-1951', has: 'ticket-tab-activity', press: page => page.getByRole('button', { name: /^More/ }).first().tap({ timeout: 5000 }) },
  orchestrator: { at: 'orchestrator', has: 'pane-box' },
  // A phone on its side, and a computer's width: our own rail, and the sidebar.
  ...Object.fromEntries(['home', 'plan'].flatMap(at => [['side', [667, 375]], ['wide', [1280, 800]]].map(([name, size]) => [`${at}-${name}`, { at, has: `${at}-list`, size }]))),
  // Two columns, so a list at its narrowest (ov-2272): an open iPhone Duo on its side and upright.
  ...Object.fromEntries(['board', 'needs', 'landings'].flatMap(at => [['duo', [951, 669]], ['duo-upright', [669, 951]]].map(([name, size]) => [`${at}-${name}`, { at, has: at === 'needs' ? 'column-list' : `${at}-list`, size }]))),
  // Workspaces, and the strip's menu of them (ov-2246), which is by the strip wherever the window has that.
  workspaces: { at: 'orchestrator', has: 'pane-box', press: page => page.getByTestId('to-workspaces').tap(), names: 'name-' },
  ...Object.fromEntries([['', undefined], ['-rail', [768, 1024]], ['-wide', [1280, 800]]].map(([name, size]) => [`strip-menu${name}`, { at: 'board', has: 'board-list', size, press: holdStrip, names: 'menu-name-' }])),
  // The same where the chat has its own column (ov-2273), from the button in its head, and the lists beside it.
  'menu-column': { at: 'board', has: 'chat-spaces', size: [1280, 800], press: page => page.getByTestId('chat-spaces').tap(), names: 'menu-name-' },
  ...Object.fromEntries(['needs', 'board', 'landings', 'home'].map(at => [`${at}-column`, { at, has: `${at}-workspace`, size: [1280, 800] }])),
  ...Object.fromEntries(['needs', 'board', 'landings', 'home'].flatMap(at => [['phone', [390, 844]], ['upright', [768, 1024]], ['side', [1024, 768]]].map(([name, size]) => [`${at}-name-${name}`, { at, has: `${at}-workspace`, size }]))),
  'chat-phone': { at: 'orchestrator', has: 'pane-box', size: [390, 844] }, 'chat-column': { at: 'ticket/t-1951', has: 'beside-ask', size: [1280, 800] },
  'workspaces-wide': { at: 'orchestrator', has: 'workspaces-list', size: [1024, 768], names: 'name-' },
  runner: { at: 'runner' }, account: { at: 'account' }, device: { at: 'home', has: 'home-list', press: page => page.getByTestId('home-Device').tap() },
}

/// Words cut off where nothing says they may be (`numberOfLines` draws an ellipsis), and what is past the page's side.
const faults = page => page.evaluate(() => {
  const wide = innerWidth
  const shown = [...document.querySelectorAll('body *')].filter(n => !n.closest('.xterm, svg') && n.checkVisibility({ visibilityProperty: true }))
  const name = n => `${n.dataset.testid ?? n.tagName.toLowerCase()} "${n.textContent.slice(0, 40)}"`
  // On the words, or on those they are in.
  const ellipsis = n => { for (let up = n; up && getComputedStyle(up).display !== 'flex'; up = up.parentElement) if (getComputedStyle(up).textOverflow === 'ellipsis' || getComputedStyle(up).webkitLineClamp !== 'none') return true; return false }
  // Something in a box that scrolls sideways, as a line of code, may be past its side.
  const scrolls = n => { for (let up = n.parentElement; up; up = up.parentElement) if (/auto|scroll/.test(getComputedStyle(up).overflowX) && up.scrollWidth > up.clientWidth) return true; return false }
  const past = shown.filter(n => { const r = n.getBoundingClientRect(); return r.width && (r.right > wide + 1 || r.left < -1) && !scrolls(n) && !(n.parentElement && getComputedStyle(n).display === 'inline' && ellipsis(n.parentElement)) }).map(n => `past the side: ${name(n)}`)
  const cut = shown.filter(n => {
    if (n.childElementCount || !n.textContent.trim() || n.closest('[aria-hidden="true"]')) return false
    if (ellipsis(n)) return false
    // In a box that hides what is past it: its words must end inside.
    // A space where a line breaks hangs past the side, and isn't seen.
    const range = document.createRange()
    const words = [...n.childNodes].flatMap(text => [...text.textContent.matchAll(/\S+/g)].map(word => { range.setStart(text, word.index); range.setEnd(text, word.index + word[0].length); return range.getBoundingClientRect() }))
      .reduce((all, r) => ({ right: Math.max(all.right, r.right), bottom: Math.max(all.bottom, r.bottom), height: Math.max(all.height, r.height) }), { right: -Infinity, bottom: -Infinity, height: 0 })
    for (let up = n; up && up !== document.body; up = up.parentElement) {
      const its = getComputedStyle(up)
      if (/auto|scroll/.test(its.overflowY + its.overflowX)) return false
      const box = up.getBoundingClientRect()
      if (/hidden|clip/.test(its.overflowX) && (words.right > box.right + 2 || words.bottom > box.bottom + words.height / 4 + 2)) return true
    }
    return false
  }).map(n => `cut: ${name(n)}`)
  // What Home says of each way on is short, so an ellipsis there is a fault too.
  const short = shown.filter(n => !n.childElementCount && n.closest('[data-testid^="home-"]:not([data-testid="home-list"], [data-testid^="home-agent-"])') && (n.scrollHeight > n.clientHeight + 2 || n.scrollWidth > n.clientWidth + 2) && ellipsis(n)).map(n => `cut short: ${name(n)}`)
  const range = document.createRange()
  const broken = shown.filter(n => !n.childElementCount && n.closest('[data-testid^="nav-"]')).flatMap(n => [...n.textContent.matchAll(/\S+/g)].filter(word => {
    range.setStart(n.firstChild, word.index); range.setEnd(n.firstChild, word.index + word[0].length)
    return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size > 1 || n.scrollWidth > n.clientWidth
  }).map(word => `a name that doesn't fit: ${word[0]}`))
  // Each row's title is its first words, and what is at its end is on the title's first line, past it.
  const rows = shown.filter(n => /^(home-|plan-row-)/.test(n.dataset.testid ?? '') && !['home-list', 'home-workspace'].includes(n.dataset.testid))
    .map(row => ({ row, words: [...row.querySelectorAll('[dir="auto"]:not([aria-hidden="true"])')].filter(n => !n.parentElement.closest('[dir="auto"]')) }))
  // By the column they are in: Home's list may have Plan beside it.
  const uneven = ['column-list', 'column-open'].flatMap(id => {
    const edges = new Set(rows.filter(({ row }) => row.closest('[data-testid^="column-"]')?.dataset.testid === id).map(({ words }) => Math.round(words[0].getBoundingClientRect().left)))
    return edges.size > 1 ? [`rows' words start at ${[...edges].join(' and ')}`] : []
  })
  const baseline = n => { const mark = document.createElement('span'); mark.style.cssText = 'display:inline-block;width:0;height:0'; n.prepend(mark); const { bottom } = mark.getBoundingClientRect(); mark.remove(); return bottom }
  const off = rows.filter(({ row }) => row.dataset.testid.startsWith('plan-row-')).flatMap(({ row, words }) => {
    const end = words.find(n => n.getBoundingClientRect().left >= words[0].getBoundingClientRect().right)
    const by = end ? baseline(end) - baseline(words[0]) : 0
    return Math.abs(by) > 0.6 ? [`${by.toFixed(1)} px off its title's baseline: ${name(row)}`] : []
  })
  return [...new Set([...past, ...cut, ...short, ...broken, ...uneven, ...off])].slice(0, 8)
})
/// Changes' own page (ov-2194): the size of its words and code, and that code keeps its lines and scrolls sideways.
const changesFaults = page => page.evaluate(([words, code]) => {
  const found = []
  const changes = document.querySelector('.g-changes')
  const sized = (selector, size) => [...changes.querySelectorAll(selector)].forEach(n => { const is = parseFloat(getComputedStyle(n).fontSize); if (Math.abs(is - size) > 0.1) found.push(`${selector} is ${is} px, not ${size}: "${n.textContent.slice(0, 40)}"`) })
  sized('button:not(.review-number)', 13 * words)
  sized('.review-line code, .review-preview', 13 * code)
  if (!changes.querySelector('button')) found.push('Changes drew nothing')
  if (changes.scrollWidth > changes.clientWidth) found.push('the whole of Changes scrolls sideways')
  for (const n of changes.querySelectorAll('button')) if (n.scrollWidth > n.clientWidth + 1) found.push(`cut: button "${n.textContent.slice(0, 40)}"`)
  for (const n of changes.querySelectorAll('.review-diff, .review-preview')) if (n.scrollWidth <= n.clientWidth || !/auto|scroll/.test(getComputedStyle(n).overflowX)) found.push('code doesn\'t scroll sideways')
  // Scrolled to the far side, a line still has its color, and what isn't a line is still in sight.
  for (const diff of changes.querySelectorAll('.review-diff')) {
    const short = [...diff.querySelectorAll('.review-line')].find(n => n.getBoundingClientRect().width < diff.scrollWidth - 1)
    if (short) found.push(`a line's color stops at ${Math.round(short.getBoundingClientRect().width)} of ${diff.scrollWidth} px: "${short.textContent.slice(0, 40)}"`)
    const was = diff.scrollLeft
    diff.scrollLeft = diff.scrollWidth
    const box = diff.getBoundingClientRect()
    for (const n of diff.querySelectorAll(':scope > :not(.review-line)')) { const r = n.getBoundingClientRect(); if (r.left < box.left - 1 || r.right > box.right + 1) found.push(`scrolls out of sight: "${n.textContent.slice(0, 40)}"`) }
    diff.scrollLeft = was
  }
  for (const n of changes.querySelectorAll('.review-line code')) if (n.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(n).lineHeight)) found.push(`a line of code wraps: "${n.textContent.slice(0, 40)}"`)
  return found
}, [Math.min(scale, 2), Math.min(scale, 1.75)])
/// The page's own list or scroll view, to its end.
const toEnd = page => page.evaluate(() => {
  const tall = [...document.querySelectorAll('body *')].filter(n => n.checkVisibility() && /auto|scroll/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 8 && n.clientHeight > 200)
  for (const n of tall) n.scrollTop = n.scrollHeight
  return tall.length
})

async function screens(colorScheme) {
  const phone = look === 'android' ? [360, 800] : [390, 844]
  for (const [name, { at, has, press, names, size: [width, height] = phone }] of Object.entries(SCREENS)) {
    if (!only.test(name)) continue
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
    try {
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(([look, text]) => { localStorage.setItem('fc.look', look); localStorage.setItem('fc.text', text) }, [look, text])
      await page.goto(`${origin}/${at}`)
      await page.getByTestId(has ?? 'nav-Needs').first().waitFor({ timeout: 30_000 })
      await page.waitForTimeout(400)
      if (press) { await press(page); await page.waitForTimeout(500) }
      const file = `${look}-${text}-${name}-${colorScheme}`
      await page.screenshot({ path: join(out, `${file}.png`) })
      const found = [...await faults(page), ...await nameFaults(page), ...await headFaults(page)]
      if (has === `${at}-workspace` && scale === 1) found.push(...await overFaults(page, at))
      if (names) found.push(...await namesFaults(page, names))
      if (name === 'ticket-changes' || name === 'ticket-file') found.push(...await changesFaults(page))
      if (await toEnd(page)) {
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(out, `${file}-end.png`) })
        found.push(...await faults(page))
      }
      assert.deepEqual([...new Set(found), ...errors], [])
      console.log(`ok   ${name}, ${colorScheme}`)
    } catch (error) {
      failures.push(name)
      console.log(`FAIL ${name}, ${colorScheme}: ${String(error.message).split('\n').filter(line => !/^[\s+\[\]-]*$/.test(line)).slice(0, 12).join('\n     ')}`)
    } finally { await context.close() }
  }
}
await Promise.all([screens('light'), screens('dark')])
await browser.close()
server.close()
if (!scaled) { console.error('react-native-web says its fontScale another way now'); process.exit(1) }
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1) }
console.log('every-screen: passed')
