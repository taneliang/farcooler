#!/usr/bin/env node
// iPhone Duo's two columns (ov-2216), in the app's web export on the stand-in runner, in headless Chromium: Needs you,
// the Board and Landings as they open and with something opened, and Home, at the display's sizes, light and dark. The
// chat alone, and over the work (ov-2243). Needs you again with nothing waiting, and each list with nothing in it (ov-2228).
// What every action leads to is scripts/nav-walk.mjs's.
//
// It fails where a control or a line of words lies on the fold, or under the system's column, where the list or what was
// opened isn't on show, where the chat is wider than is comfortable to read or not in the middle, and where folding or
// opening the display loses what was opened, the place in the list, or what is typed. And where the two columns' titles differ in style or
// height, their margins aren't equal, a question's buttons don't end with its words, an empty place isn't centered in its column, or the chat's conversation doesn't run behind its head and message box, or its
// last line is under the box.
//
//   npx expo export --platform web --output-dir DIR
//   node scripts/duo-shots.mjs DIR --out SHOTS [--look android] [--only REGEX] [--before]
//
// The message box is also drawn over a stand-in keyboard (ov-2236): the conversation's, a ticket's and a reply's. And with that
// up and questions waiting, a sent message and what became of it are to be on show, with nothing scrolled by this script.
//
// `--before` only takes the pictures, of an export with no columns. The sizes are Apple's; the fold's region is made up
// here (src/screens/fold.web.tsx), as wide as the owner's own Duo has it with its margins (ov-2228): a browser has none, and the app asks UIKit.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

// The web client's own browser: this package has none.
const READING = 672 // glacier-core's select/layout.ts
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')
const said = (name, or) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : or
const dir = resolve(process.argv[2]), out = resolve(said('--out')), look = said('--look', 'ios'), only = new RegExp(said('--only', '')), before = process.argv.includes('--before')
mkdirSync(out, { recursive: true })

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' }
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
const failures = []

/// The system's column is 84 wide, on either side; the home indicator is at the foot.
const upright = { width: 669, height: 951, insets: { top: 24, bottom: 21 }, fold: { x: 0, y: 455.5, width: 669, height: 40, active: false } }
const side = { width: 951, height: 669, insets: { right: 84, bottom: 21 }, fold: { x: 455.5, y: 0, width: 40, height: 669, active: false } }
const SIZES = {
  upright, side,
  'upright-half-folded': { ...upright, fold: { ...upright.fold, active: true } },
  'side-half-folded': { ...side, fold: { ...side.fold, active: true } },
  folded: { width: 466, height: 678, insets: { left: 84, bottom: 21 } },
  split: { width: 469, height: 669, insets: { left: 84, bottom: 21 } },
  tablet: { width: 744, height: 1133, insets: { top: 24, bottom: 20 } },
}
const two = name => name !== 'folded' && name !== 'split'

async function size(cdp, page, name) {
  page.halfFolded = name.endsWith('half-folded')
  const { width, height, insets, fold } = SIZES[name]
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0, ...insets } })
  await page.evaluate(fold => { if (fold) localStorage.setItem('fc.fold', fold); else localStorage.removeItem('fc.fold') }, fold ? JSON.stringify(fold) : null)
  await page.setViewportSize({ width, height: height - 1 })
  await page.setViewportSize({ width, height })
  await page.waitForTimeout(400)
}
async function open(name, colorScheme, at, quiet, before) {
  const { width, height } = SIZES[name]
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, hasTouch: true, isMobile: true, deviceScaleFactor: 1.5 })
  context.setDefaultTimeout(8000)
  const page = await context.newPage(), cdp = await context.newCDPSession(page), errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(([look, quiet]) => { localStorage.setItem('fc.look', look); if (quiet) localStorage.setItem('fc.quiet', quiet) }, [look, quiet])
  await before?.(page)
  await page.goto(`${origin}/${at}`)
  await page.getByTestId('nav-Needs').waitFor({ state: 'attached', timeout: 60_000 })
  await size(cdp, page, name)
  return { context, page, cdp, errors }
}
async function test(name, run) {
  if (!only.test(name)) return
  try { await run(); console.log(`ok   ${name}`) } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.message).split('\n').slice(0, 14).join(' ')}`)
  }
}

/// Every control and line of words on show that lies in a box: [words, left, top, width, height].
const lyingIn = (page, box, controls = true) => page.evaluate(([box, controls]) => {
  const found = []
  const seen = node => { for (let n = node; n; n = n.parentElement) { const s = getComputedStyle(n); if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false } return true }
  // From the words' own element, which cuts a title that has one line.
  const clip = (node, r) => {
    let { left, top, right, bottom } = r
    for (let n = node; n; n = n.parentElement) if (getComputedStyle(n).overflow !== 'visible') { const c = n.getBoundingClientRect(); left = Math.max(left, c.left); top = Math.max(top, c.top); right = Math.min(right, c.right); bottom = Math.min(bottom, c.bottom) }
    return { left, top, right, bottom }
  }
  const look = (node, rects, what) => {
    for (const rect of rects) {
      const { left, top, right, bottom } = clip(node, rect)
      if (right - left < 1 || bottom - top < 1 || left >= box.x + box.width - 1 || right <= box.x + 1 || top >= box.y + box.height - 1 || bottom <= box.y + 1) continue
      // What is behind another page is on no one's screen.
      const x = Math.min(innerWidth - 1, (Math.max(left, box.x) + Math.min(right, box.x + box.width)) / 2), y = Math.min(innerHeight - 1, (Math.max(top, box.y) + Math.min(bottom, box.y + box.height)) / 2)
      const hit = document.elementFromPoint(x, y)
      if (seen(node) && hit && (node.contains(hit) || hit.contains(node))) found.push([what.slice(0, 40), ...[left, top, right - left, bottom - top].map(Math.round)])
    }
  }
  const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (words.nextNode()) {
    const text = words.currentNode
    if (!text.textContent.trim()) continue
    const range = document.createRange()
    range.selectNodeContents(text)
    look(text.parentElement, range.getClientRects(), text.textContent)
  }
  if (controls) for (const node of document.querySelectorAll('[role="button"], [role="tab"], button, input, textarea')) look(node, [node.getBoundingClientRect()], node.getAttribute('aria-label') ?? node.textContent)
  return found
}, [box, controls])
const clear = async (page, name) => {
  const { width, height, insets, fold } = SIZES[name]
  // Partly folded, the whole region is kept clear. Flat, anything may cross it (ov-2272).
  if (fold?.active) assert.deepEqual(await lyingIn(page, fold), [], 'on the fold')
  for (const [side, x] of [['left', 0], ['right', width - (insets.right ?? 0)]]) if (insets[side]) assert.deepEqual(await lyingIn(page, { x, y: 0, width: insets[side], height }), [], 'under the system\'s column')
}
const box = async locator => { const b = await locator.boundingBox(); return b && Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v)])) }
const inOpen = page => page.getByTestId('column-open').filter({ visible: true })

/// What each tab opens, the row that does, and words that say it is open.
const TABS = {
  needs: { tab: 'nav-Needs', row: page => page.getByTestId('column-list').getByRole('button', { name: /^Keep the old Plan screen/ }).first(), shows: page => page.getByTestId('need-page').filter({ visible: true }), key: 'Plan: move to Glacier', name: 'Needs you' },
  board: { tab: 'nav-Board', row: page => page.getByTestId('board-list').getByText('Native app: the session key in the Keystore').first(), shows: page => page.getByTestId('ticket-tab-activity').filter({ visible: true }), key: 'Board: keep the tab across a reload', name: 'Board',
    // One with an agent, so with a ⋯ menu, which has a question open.
    folds: page => page.getByTestId('board-list').getByText('Composer: keep pasted files on a reload').first() },
  landings: { tab: 'nav-Landings', row: page => page.getByTestId('landings-list').getByRole('button', { name: /^Failed · ov-1958/ }).first(), shows: page => page.getByTestId('landing-page').filter({ visible: true }), key: 'Plan: move to Glacier', name: 'Landings' },
}

/// The two columns' titles are in one style, on one line. One over the other, as half folded upright, only the style can be.
const stacked = page => page.viewportSize().width === upright.width && page.halfFolded
const level = async (page, what) => {
  const covered = await page.getByRole('heading').filter({ visible: true }).evaluateAll(nodes => nodes.filter(n => { const r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !hit || !n.contains(hit) && !hit.contains(n) }).map(n => n.textContent))
  assert.deepEqual(covered, [], `${what}: titles with something over them`)
  const all = await page.getByRole('heading').filter({ visible: true }).evaluateAll(nodes => nodes.map(n => { const s = getComputedStyle(n), r = n.getBoundingClientRect(); return { words: n.textContent, at: [r.top, r.height].map(Math.round), style: [s.fontSize, s.fontWeight, s.lineHeight, s.fontFamily, s.color] } })
    .filter(({ at }, _, all) => at[0] === Math.min(...all.map(each => each.at[0]).filter(top => (top < 455) === (at[0] < 455)))))
  if (stacked(page)) {
    assert.deepEqual([all.length, all[0]?.style], [2, all[1]?.style], `${what}: the titles' style: ${JSON.stringify(all)}`)
    return
  }
  const titles = all.filter(({ at }) => at[0] < 120)
  assert.equal(titles.length, 2, `${what}: two titles at one height: ${JSON.stringify(all)}`)
  assert.deepEqual([titles[0].at, titles[0].style], [titles[1].at, titles[1].style], `${what}: the titles' style and line`)
}
/// Where the Board with nothing opened is a table over both columns (ov-2357): not on a fold that is bent.
const tabled = (name, at) => at === 'board' && !SIZES[name].fold?.active
/// The list's width: the layout's own while the display is flat, up to the fold while it is partly folded (ov-2272).
const listed = async (page, name, table = false) => {
  if (!two(name)) return
  const { width, height, fold, insets } = SIZES[name]
  const at = await box(page.getByTestId('column-list').filter({ visible: true }))
  if (table) return assert.ok(Math.abs(at.x + at.width - width + (insets.right ?? 0)) <= 1 && await inOpen(page).count() === 0, `the table has the window: ${JSON.stringify(at)}`)
  if (fold?.active && fold.width > fold.height) return assert.ok(at.y >= fold.y + fold.height - 1, `the list is under the fold: ${at.y}`)
  const own = width < 744 ? 300 : width < 952 ? 320 : null
  if (fold?.active) assert.ok(Math.abs(at.x + at.width - fold.x) <= 1, `the list ends at the fold: ${at.x + at.width}`)
  else if (own) assert.ok(Math.abs(at.width - own) <= 1, `the list is ${at.width} wide, not ${own}, at ${width} x ${height}`)
}
/// How far a ticket's message box is from its column's sides.
const margins = async (page, name) => {
  const { width, insets, fold } = SIZES[name]
  if (fold?.active && fold.width > fold.height) return
  const list = await page.getByTestId('column-list').filter({ visible: true }).boundingBox(), end = width - (insets.right ?? 0)
  const start = fold?.active ? fold.x + fold.width : list.x + list.width
  const edge = look === 'android' && Math.min(width, SIZES[name].height) >= 600 ? 24 : 16
  const parts = (await Promise.all(['ticket-attach', 'ticket-field', 'ticket-send'].map(async id => { const part = page.getByTestId(id).filter({ visible: true }); return await part.count() ? part.first().boundingBox() : null }))).filter(Boolean)
  const from = Math.min(...parts.map(({ x }) => x)), to = Math.max(...parts.map(({ x, width }) => x + width))
  assert.ok(Math.abs(from - start - edge) <= 1 && Math.abs(end - to - edge) <= 1, `the message box's margins: ${from - start} and ${end - to}, not ${edge}`)
}
/// The chat has the window, and its words are as wide as is comfortable to read, in the middle of what the system and a fold leave, with its head over them.
const read = async (page, name) => {
  const { width, insets, fold } = SIZES[name], left = fold?.active && fold.height > fold.width ? fold.x + fold.width : insets.left ?? 0, room = width - left - (insets.right ?? 0), wide = Math.min(READING, room)
  const { x, y, width: is } = await box(page.getByTestId('chat-column')), title = await box(page.getByTestId('chat-title')), from = left + (room - wide) / 2
  const edge = look === 'android' && Math.min(width, SIZES[name].height) >= 600 ? 24 : 16
  assert.ok(Math.abs(is - wide) <= 1 && Math.abs(x - from) <= 1, `the chat's words: ${x}, ${is} wide, not ${from}, ${wide}`)
  assert.equal(y, 0, 'it starts at the window\'s top, where a keyboard\'s height is counted from')
  assert.ok(Math.abs(title.x - from - edge) <= 1 && Math.abs(title.width - wide + 2 * edge) <= 1, `its head: ${JSON.stringify(title)}, over ${from}, ${wide}`)
}
/// Where an empty place's symbol and words are across: on one axis, the column's middle.
const centered = async (page, box, words) => {
  const at = await box.evaluate((node, words) => {
    const text = [...node.querySelectorAll('[dir="auto"]')].find(n => n.textContent === words && n.getClientRects().length)
    const middle = r => r.left + r.width / 2, icon = document.createRange()
    icon.selectNodeContents(text.parentElement.firstElementChild)
    return [middle(node.getBoundingClientRect()), middle(text.getBoundingClientRect()), middle(icon.getBoundingClientRect())]
  }, words)
  for (const each of at) assert.ok(Math.abs(each - at[0]) <= 1, `"${words}": column, words and symbol at ${at}`)
}
/// What the head says is read over any words behind it: each part has a fill that nothing shows through, all round its words.
const plated = async page => {
  for (const id of ['chat-whom', 'chat-button']) {
    const seen = await page.getByTestId(id).filter({ visible: true }).evaluate(node => {
      const plate = node.getBoundingClientRect(), [, , , alpha = 1] = getComputedStyle(node).backgroundColor.match(/[\d.]+/g).map(Number)
      const words = [...(node.childElementCount ? node : node.parentElement).querySelectorAll('[dir="auto"]')].filter(n => !n.parentElement.closest('[aria-hidden="true"]')).map(n => n.getBoundingClientRect())
      return { alpha, words: words.length, inside: words.every(r => r.left >= plate.left && r.right <= plate.right + 1 && r.top >= plate.top && r.bottom <= plate.bottom + 1) }
    })
    assert.ok(seen.alpha === 1 && seen.words && seen.inside, `${id} has a fill of its own: ${JSON.stringify(seen)}`)
  }
}
/// The conversation runs behind the chat's head and the message box, to the window's top and to under the box (ov-2255).
/// At rest its last line ends over the box; read further up, its words pass behind it.
const behind = async page => {
  const thread = page.getByTestId('pane-thread').filter({ visible: true }), field = await page.getByTestId('pane-field').filter({ visible: true }).boundingBox()
  const at = () => thread.evaluate(node => ({ top: node.getBoundingClientRect().top, foot: node.getBoundingClientRect().bottom, last: Math.max(...[...node.querySelectorAll('[dir="auto"]')].map(n => n.getBoundingClientRect().bottom)) }))
  const rest = await at()
  assert.ok(rest.top <= 1 && rest.foot >= field.y + field.height, `the conversation runs to the window's top and under the box: ${JSON.stringify({ rest, field })}`)
  assert.ok(rest.last <= field.y, `at rest its last line is over the box: ${rest.last}, ${field.y}`)
  await plated(page)
}
/// What of the conversation is read: between its bars in the chat, and inside its fades on a ticket.
const readable = async (page, list, thread) => {
  const box = await thread.boundingBox()
  if (list !== 'pane-thread') {
    const fade = Math.min(20, Math.floor(box.height / 10))
    return [box.y + fade - 1, box.y + box.height - fade + 1]
  }
  const [head, field] = await Promise.all(['chat-head', 'pane-field'].map(id => page.getByTestId(id).filter({ visible: true }).boundingBox()))
  return [head.y + head.height - 1, field.y + 1]
}

/// A question's answers end where its card's words do: at its age (ov-2233). On show beside the list.
const answered = async page => {
  const ends = await page.getByRole('button', { name: 'Deny' }).filter({ visible: true }).evaluateAll(all => all.map(node => {
    let card = node
    while (card && ![...card.querySelectorAll('[dir="auto"]')].some(n => /^\d+[mhd]$/.test(n.textContent))) card = card.parentElement
    const age = [...card.querySelectorAll('[dir="auto"]')].find(n => /^\d+[mhd]$/.test(n.textContent))
    return [node.getBoundingClientRect().right, age.getBoundingClientRect().right].map(Math.round)
  }))
  assert.ok(ends.length, 'a question to answer')
  for (const [button, age] of ends) assert.ok(Math.abs(button - age) <= 1, `Deny ends at ${button}, and its card's words at ${age}`)
}
/// A list's cards are as far from their column's end as from its start (ov-2233).
const wide = async page => {
  const [box, card] = await page.getByTestId('column-list').filter({ visible: true }).evaluate(node => {
    const inner = node.querySelector('[data-testid="needs-list"]') ?? node, at = [...node.querySelectorAll('[role="button"]')].map(n => n.parentElement.getBoundingClientRect()).sort((a, b) => b.width - a.width)[0]
    return [inner.getBoundingClientRect(), at].map(({ left, right }) => ({ left, right }))
  })
  assert.ok(Math.abs((card.left - box.left) - (box.right - card.right)) <= 1, `the list's margins: ${card.left - box.left} and ${box.right - card.right}`)
}

/// The message box with the keyboard up (ov-2236), which a browser has none of: a gray box as tall as the display's own there,
/// said to the app as its fold is, and given up by the pages as React Native's KeyboardAvoidingView does on a phone.
const KEYBOARD = { side: 285, upright: 330, folded: 290 }
const keyboard = async (cdp, page, name) => {
  const tall = KEYBOARD[name]
  await page.evaluate(tall => localStorage.setItem('fc.keyboard', String(tall)), tall)
  await size(cdp, page, name)
  await page.evaluate(tall => {
    for (const page of document.querySelectorAll('[data-testid="above-keyboard"]')) {
      page.style.paddingBottom = '0px'
      page.style.paddingBottom = `${Math.max(0, tall - (innerHeight - page.getBoundingClientRect().bottom))}px`
    }
    document.body.insertAdjacentHTML('beforeend', `<div id="keyboard" style="position:fixed;left:0;right:0;bottom:0;height:${tall}px;background:#9aa0a8"></div>`)
  }, tall)
  await page.waitForTimeout(500)
}
/// The conversation's, a ticket's and a reply's: the same box, all of it over the keyboard, with even padding at one line and
/// when it scrolls, and with some of what it is about over it.
const typing = (name, scheme) => test(`${name}, ${scheme}: the message box over the keyboard`, async () => {
  const measured = {}
  for (const [at, to, id] of [
    ['pane', async () => {}, 'pane'],
    ['ticket', async page => { await page.getByTestId('nav-Board').tap(); await TABS.board.folds(page).tap() }, 'ticket'],
    ['reply', async page => { await TABS.needs.row(page).tap(); await page.getByRole('button', { name: /^Reply/ }).filter({ visible: true }).last().tap() }, 'reply'],
  ]) {
    const { context, page, cdp, errors } = await open(name, scheme, id === 'pane' ? 'orchestrator' : 'needs')
    await to(page)
    const [words, field] = ['box', 'field'].map(part => page.getByTestId(`${id}-${part}`).filter({ visible: true }))
    await field.waitFor()
    await keyboard(cdp, page, name)
    if (id === 'pane') await plated(page)
    const pads = async () => {
      await page.waitForTimeout(300)
      const [text, round] = [await words.boundingBox(), await field.boundingBox()]
      return { tall: Math.round(round.height), top: Math.round(text.y - round.y), foot: Math.round(round.y + round.height - text.y - text.height), y: round.y, ends: round.y + round.height }
    }
    await words.fill('One line')
    const one = await pads()
    await page.screenshot({ path: join(out, `${name}-typing-${at}-one-${scheme}.png`) })
    await words.fill('The words go on, and on, for as long as the person has something more to say about it. '.repeat(12))
    const many = await pads()
    await page.screenshot({ path: join(out, `${name}-typing-${at}-many-${scheme}.png`) })
    const over = SIZES[name].height - KEYBOARD[name]
    assert.deepEqual([one.top, one.foot], [many.top, many.foot], `${at}: the same padding, scrolling: ${JSON.stringify({ one, many })}`)
    assert.ok(Math.abs(one.top - one.foot) <= 1, `${at}: as much over the words as under: ${JSON.stringify(one)}`)
    assert.ok(many.tall > one.tall && many.tall <= over * 0.4, `${at}: ${many.tall} of ${over}`)
    for (const { ends } of [one, many]) assert.ok(ends <= over, `${at}: over the keyboard: ${ends} of ${over}`)
    if (id === 'reply') {
      // On its ticket's page, whose message box is under it: the whole box is in what shows of that.
      const top = await page.getByTestId('ticket-activity').filter({ visible: true }).boundingBox()
      for (const { y, ends } of [one, many]) assert.ok(y >= top.y && ends <= top.y + top.height, `${at}: ${y} to ${ends}, in ${top.y} to ${top.y + top.height}`)
    } else {
      const thread = await page.getByTestId(id === 'pane' ? 'pane-thread' : 'ticket-activity').filter({ visible: true }).boundingBox()
      // Two lines are the least the box has, under a ticket's title and tabs on the open display's side.
      assert.ok(thread.height >= 36, `${at}: ${thread.height} of the conversation is left`)
    }
    measured[at] = [one.tall, one.top, one.foot]
    assert.deepEqual(errors, [])
    await context.close()
  }
  assert.deepEqual([measured.ticket, measured.reply], [measured.pane, measured.pane], 'one box, wherever it is')
})

/// A message sent with the keyboard up and questions waiting (ov-2236): all of its bubble and what became of it are in the
/// conversation, clear of what is over it, and nothing here scrolls it there. A tall refusal has at least its foot there, where that is said.
const sending = (name, scheme) => test(`${name}, ${scheme}: a sent message over the keyboard`, async () => {
  for (const [at, to, id, list] of [
    ['pane', async () => {}, 'pane', 'pane-thread'],
    ['ticket', async page => { await page.getByTestId('nav-Board').tap(); await TABS.board.folds(page).tap() }, 'ticket', 'ticket-activity'],
  ]) {
    const { context, page, cdp, errors } = await open(name, scheme, id === 'pane' ? 'orchestrator' : 'needs', undefined, page => page.route(/\.js(\?|$)/, async route => {
      const response = await route.fetch()
      await route.fulfill({ response, body: (await response.text()).replace(/async write\((\w+)\)\{/g, (head, write) => `${head}if(${write}.action==='say'){await window.__held;if(window.__fails)throw window.__fails.startsWith('refused ')?Object.assign(new Error('refused'),{code:'resource-conflict',what:window.__fails.slice(8)}):new Error(window.__fails)}`) })
    }))
    await to(page)
    const thread = page.getByTestId(list).filter({ visible: true }), sent = thread.getByTestId('outgoing')
    await page.getByTestId(`${id}-field`).filter({ visible: true }).waitFor()
    await keyboard(cdp, page, name)
    const hold = fails => page.evaluate(fails => { window.__fails = fails; window.__held = new Promise(done => { window.__go = done }) }, fails)
    const shows = async (said, nth) => {
      await sent.nth(nth).getByText(said).waitFor()
      await page.waitForTimeout(300)
      const [box, bubble, state] = [await thread.boundingBox(), await sent.nth(nth).boundingBox(), await sent.nth(nth).getByText(said).boundingBox()]
      await page.screenshot({ path: join(out, `${name}-sent-${at}-${String(said).replace(/\W+/g, '').toLowerCase()}-${scheme}.png`) })
      const [top, foot] = await readable(page, list, thread)
      assert.ok(state.y >= top && state.y + state.height <= foot, `${at}, ${said}: what became of it at ${state.y} to ${state.y + state.height}, in ${top} to ${foot}`)
      assert.ok(bubble.y + bubble.height <= foot && (bubble.y >= top || bubble.height > foot - top), `${at}, ${said}: the message at ${bubble.y} to ${bubble.y + bubble.height}, in ${top} to ${foot}`)
      // In the chat a ticket's question is a line that opens it.
      assert.ok(await thread.getByRole('button', { name: at === 'pane' ? /asks: / : /^(Allow|Approve)$/ }).count(), `${at}: a question waits`)
    }
    const send = async words => { await page.getByTestId(`${id}-box`).filter({ visible: true }).fill(words); await page.getByTestId(`${id}-send`).filter({ visible: true }).tap() }
    // Inverted: the list draws the newest first.
    await hold(null)
    await send('Read the address first')
    await shows('Sending', 0)
    await page.evaluate(() => window.__go())
    await shows('Delivered', 0)
    // One that fails as the conversation is read further up, with another sent after it.
    await hold('refused not_an_agent')
    await send('And the tests')
    await shows('Sending', 0)
    await send('Then push it')
    await thread.evaluate(node => { node.scrollTop = -node.scrollHeight; node.scrollTop = node.scrollTop || node.scrollHeight })
    await page.waitForTimeout(300)
    await page.evaluate(() => window.__go())
    await sent.filter({ hasText: 'Then push it' }).getByText(/^Not Delivered/).waitFor()
    await shows(/^Not Delivered/, 0)
    // Why is there, whole, and names who it was sent to: the shortest of the core's sentences and the longest.
    const why = async (says, nth) => {
      const line = sent.nth(nth).getByText(says)
      const [[top, foot], { y, height }] = [await readable(page, list, thread), await line.boundingBox()]
      assert.ok(y >= top && y + height <= foot, `${at}: why at ${y} to ${y + height}, in ${top} to ${foot}`)
    }
    const who = at === 'pane' ? 'orchestrator' : 'agent'
    await why(`The ${who} isn’t running in this pane.`, 0)
    await hold('refused unproven')
    await send('Once more')
    await page.evaluate(() => window.__go())
    await sent.first().getByText(/^Not Delivered/).waitFor()
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(out, `${name}-sent-${at}-longest-${scheme}.png`) })
    await why(new RegExp(`whether the ${who} takes a paste`), 0)
    assert.deepEqual(errors, [])
    await context.close()
  }
})

const NOTHING = 'Nothing is waiting on you.'
/// Nothing waits on the owner: the list says so in its middle, and with two columns nothing is opened.
const quiet = (name, scheme) => test(`${name}, ${scheme}: nothing is waiting`, async () => {
  const { context, page, errors } = await open(name, scheme, 'needs', 'needs')
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(out, `${name}-quiet-${scheme}.png`) })
  if (before) return void await context.close()
  await centered(page, page.getByTestId('column-list').filter({ visible: true }), NOTHING)
  assert.equal(await page.getByTestId('nothing-opened').filter({ visible: true }).isVisible(), two(name))
  await clear(page, name)
  assert.deepEqual(errors, [])
  await context.close()
})
/// The chat as the app opens, and over the work from the strip.
const chat = (name, scheme) => test(`${name}, ${scheme}: the chat`, async () => {
  const { context, page, errors } = await open(name, scheme, 'orchestrator')
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(out, `${name}-chat-${scheme}.png`) })
  if (before) return void await context.close()
  await clear(page, name, false)
  // Where there is room it opens beside Workspaces (ov-2246), and is read here on the full screen.
  const full = page.getByTestId('chat-full').filter({ visible: true })
  if (await full.count()) {
    assert.ok(await page.getByTestId('workspaces-list').isVisible(), 'Workspaces is beside the chat')
    await behind(page)
    await full.tap()
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(out, `${name}-chat-full-${scheme}.png`) })
    await clear(page, name, false)
  }
  await read(page, name)
  await behind(page)
  await page.getByTestId('to-work').tap()
  await page.waitForTimeout(600)
  await page.getByTestId('strip-chat').filter({ visible: true }).tap()
  await page.getByTestId('chat-grabber').waitFor()
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(out, `${name}-chat-over-${scheme}.png`) })
  await clear(page, name, false)
  await read(page, name)
  assert.deepEqual(errors, [])
  await context.close()
})
/// Each list with nothing in it: what it says is in the middle of its own column.
const nothing = name => test(`${name}: empty lists`, async () => {
  const { context, page, errors } = await open(name, 'light', 'needs', 'all')
  for (const tab of ['board', 'landings']) {
    await page.getByTestId(TABS[tab].tab).tap()
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(out, `${name}-${tab}-empty.png`) })
    if (before) continue
    const list = page.getByTestId('column-list').filter({ visible: true })
    const words = await list.locator('[dir="auto"]').evaluateAll(all => all.filter(n => !n.closest('[data-testid="strip"]')).map(n => n.textContent).filter(text => /^(No|Nothing)\b.*\.$/.test(text)))
    assert.equal(words.length, 1, `${tab} says it is empty: ${words}`)
    await centered(page, list, words[0])
    assert.equal(await page.getByTestId('nothing-opened').filter({ visible: true }).isVisible(), two(name) && (tab !== 'board' || !!SIZES[name].fold?.active), tab)
  }
  assert.deepEqual(errors, [])
  await context.close()
})
const home = (name, scheme) => test(`${name}, ${scheme}: Home`, async () => {
  const { context, page, errors } = await open(name, scheme, 'home')
  await page.getByTestId('home-list').waitFor()
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(out, `${name}-home-${scheme}.png`) })
  if (!before) await clear(page, name)
  if (!before) assert.equal(await page.getByTestId('nothing-opened').filter({ visible: true }).isVisible(), two(name))
  assert.deepEqual(errors, [])
  await context.close()
})

const pictures = (name, scheme) => test(`${name}, ${scheme}`, async () => {
  const { context, page, errors } = await open(name, scheme, 'needs')
  for (const [at, { tab, row, shows }] of Object.entries(TABS)) {
    await page.getByTestId(tab).tap()
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(out, `${name}-${at}-${scheme}.png`) })
    if (!before) await clear(page, name)
    if (!before && at === 'needs') { if (two(name)) await answered(page); await wide(page) }
    // Needs you has its first question beside it, unasked.
    if (!before && two(name)) {
      assert.equal(await page.getByTestId('nothing-opened').filter({ visible: true }).isVisible(), at !== 'needs' && !tabled(name, at), at)
      await listed(page, name, tabled(name, at))
      if (at === 'needs') { await level(page, at); await margins(page, name) }
    }
    await row(page).tap()
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(out, `${name}-${at}-open-${scheme}.png`) })
    if (before) continue
    await clear(page, name)
    if (!two(name)) { assert.equal(await inOpen(page).count(), 0); assert.ok(await shows(page).isVisible()); await page.locator('[aria-label$="back" i]').filter({ visible: true }).tap(); continue }
    await level(page, `${at}, opened`)
    assert.ok(await shows(page).isVisible(), `${at}: what was opened`)
    assert.ok(await row(page).isVisible(), `${at}: its list`)
    await margins(page, name)
  }
  assert.deepEqual(errors, [])
  await context.close()
})

const folding = (at, from) => test(`${at}: bending, flattening and folding from ${from} keep it all`, async () => {
  const { tab, shows, key, name } = TABS[at], row = TABS[at].folds ?? TABS[at].row
  const { context, page, cdp, errors } = await open(from, 'light', 'home')
  await page.getByTestId(tab).tap()
  await row(page).tap()
  await shows(page).waitFor()
  // The list has its width, which the Board's table gives up as a ticket opens (ov-2357).
  await page.waitForTimeout(200)
  // The list is moved, and words are typed, before anything folds.
  const list = page.getByTestId('column-list').filter({ visible: true })
  const scrolled = () => list.evaluate(node => Math.max(0, ...[...node.querySelectorAll('*')].map(n => n.scrollTop)))
  await list.evaluate(node => { for (const n of node.querySelectorAll('*')) if (n.scrollHeight > n.clientHeight + 40 && getComputedStyle(n).overflowY !== 'visible') n.scrollTop = 40 })
  // No finger made it, and the tap may have scrolled the row into view first: within a second of a fold the list takes such a
  // scroll for the system's, and undoes it (left-at.ts's STOOD_MS).
  await page.waitForTimeout(1100)
  const place = await scrolled()
  // Each header on show, in the order of the columns: the item's own key (a ticket's is its name), with its list's name beside it alone.
  const heads = () => page.getByRole('heading').filter({ visible: true }).evaluateAll(all => all.map(each => [each.getBoundingClientRect().left, each.textContent]).sort((a, b) => a[0] - b[0]).map(([, words]) => words))
  const titled = async (to, columns) => {
    const now = await heads()
    assert.ok(now.includes(key), `${to}: ${key} in the header, not ${now}`)
    assert.equal(now.includes(name), columns, `${to}: the list's name, once: ${now}`)
    if (at === 'board') assert.equal(await page.getByTestId('ticket-more').filter({ visible: true }).count(), 1, `${to}: the ticket's menu`)
  }
  await titled(from, true)
  let field = null
  if (at === 'board') field = page.getByTestId('ticket-box')
  if (at === 'needs') { await page.getByTestId('need-page').getByRole('button', { name: /^Reply/ }).tap(); field = page.getByTestId('need-page').getByTestId('reply-box') }
  if (field) await field.fill('Keep these words')
  for (const [to, columns] of [[`${from}-half-folded`, true], [from, true], ['folded', false], [from, true], ['folded', false]]) {
    await size(cdp, page, to)
    assert.ok(await shows(page).isVisible(), `${to}: what was opened`)
    await titled(to, columns)
    if (field) assert.equal(await field.inputValue(), 'Keep these words', `${to}: what is typed`)
    assert.equal(await row(page).isVisible() && await inOpen(page).count() > 0, columns, `${to}: the list`)
    // Bent, the list is wider and rows over its top edge wrap less, so the same line is there at a few points less. Flat, exactly.
    if (columns) assert.ok(Math.abs(await scrolled() - place) <= (to.endsWith('half-folded') ? 8 : 0), `${to}: the place in the list: ${await scrolled()}, not ${place}`)
    await clear(page, to)
    if (columns) await listed(page, to)
    if (to.endsWith('half-folded')) await page.screenshot({ path: join(out, `bent-from-${from}-${at}.png`) })
    if (to === 'folded') await page.screenshot({ path: join(out, `folded-from-${from}-${at}.png`) })
  }
  // Folded, Back leads to the list.
  await page.locator('[aria-label$="back" i]').filter({ visible: true }).tap()
  await page.waitForTimeout(500)
  assert.ok(await row(page).isVisible(), 'Back leads to the list')
  assert.deepEqual(errors, [])
  await context.close()
})

/// What a folded display had open over its list is beside it once the display opens.
const opening = at => test(`${at}: opened over the list while folded, it goes on beside it`, async () => {
  const { tab, row, shows } = TABS[at]
  const { context, page, cdp, errors } = await open('folded', 'light', 'home')
  await page.getByTestId(tab).tap()
  await row(page).tap()
  await shows(page).waitFor()
  await size(cdp, page, 'side')
  assert.ok(await shows(page).isVisible() && await row(page).isVisible(), 'both')
  await clear(page, 'side')
  assert.deepEqual(errors, [])
  await context.close()
})
/// Answered beside the list, the next question takes its place, and it leaves the list.
const answering = () => test('an answer beside the list opens the next question', async () => {
  const { context, page, errors } = await open('side', 'light', 'needs')
  await TABS.needs.row(page).tap()
  await page.getByTestId('need-page').getByRole('button', { name: 'Drop it now' }).tap()
  await page.getByTestId('need-page').getByText('Ready for review: Passkey refusals').waitFor()
  assert.equal(await TABS.needs.row(page).count(), 0, 'it left the list')
  assert.deepEqual(errors, [])
  await context.close()
})

const jobs = [...Object.keys(SIZES).flatMap(name => ['light', 'dark'].flatMap(scheme => [() => pictures(name, scheme), () => quiet(name, scheme), () => chat(name, scheme), () => home(name, scheme)])), ...Object.keys(SIZES).map(name => () => nothing(name)), ...before ? [] : Object.keys(TABS).flatMap(at => ['upright', 'side'].map(from => () => folding(at, from))).concat(['side', 'upright', 'folded'].flatMap(name => ['light', 'dark'].map(scheme => () => typing(name, scheme))), ['side', 'upright', 'folded'].flatMap(name => ['light', 'dark'].map(scheme => () => sending(name, scheme))), () => opening('needs'), () => opening('landings'), answering)]
await Promise.all([1, 2, 3, 4].map(async () => { while (jobs.length) await jobs.shift()() }))
await browser.close()
server.close()
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
