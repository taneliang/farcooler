#!/usr/bin/env node
// The app's frame (ov-2025) in its own React Native tree, through
// react-native-web (`npx expo export --platform web`), in headless Chromium,
// on the stand-in runner (src/fixture.ts):
//
// - at 390, 669 (iPhone Duo open), 744, 1024 and 1280 px, light and dark, with a screenshot of each:
//   where the navigation, the list and what is opened from it are, and how wide, and the chat;
// - turning the window keeps the conversation: the same list, what is typed,
//   and the line at the top of the view, on show and hidden;
// - a ticket's page (ov-2072) at each size, light and dark: its Activity and
//   what the agent asks, its Brief, the message box, its terminal and its
//   changes with Approve or Request changes, each inside the page, beside its
//   list where there are two columns, with one filled button in the window; every tab's
//   content starts and ends where the title does, at the page's margin:
//   16 px, or 24 on Material's tablets; Rename and Close
//   each show a Cancel, which changes nothing; with no agent on it, the agent
//   to start is over Start agent, which is filled;
//   its Brief's lines are one size, and a long branch wraps, whole; a Stop the
//   runner doesn't take says so on the title's edge, in Stop's own words;
// - iPhone Duo (ov-2098), with the system's column on one side: folded, open
//   and in half, no box is under the column, and folding it keeps the ticket,
//   what is typed and the conversation;
// - the Board, a phone wide beside what is opened, leaves the id out, and its groups'
//   heads stick; turning the window keeps its tab and its list;
// - the orchestrator's conversation (ov-2094): its bubbles and cards, a message box that grows and then scrolls, Stop,
//   a message in the thread as Sending, Delivered or Not Delivered, and a question that opens its ticket;
// - the chat in a column of its own (ov-2273), at every size that has room for it and at those that don't: what is where, its
//   button, Ask, and the typed words, the line being read and the opened ticket over every way between them. The other
//   checks here have it hidden, as a person can.
// - Landings says each landing's state, reason and tickets, asks before a
//   repair, and is where the thread's landing line leads.
//
// What every action leads to is scripts/nav-walk.mjs's, and the fold is scripts/duo-shots.mjs's.
//
//   npx expo export --platform web --output-dir DIR
//   node scripts/shell-shots.mjs DIR --out SHOTS [--only REGEX] [--look android]
//
// Not a device: the layout is react-native-web's flexbox, the text is
// Chromium's, and the look is iOS's or, with --look android, Material's as
// each is published (src/shared/theme.web.ts). On a Simulator: scripts/ios-shell-shots.sh.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

// The web client's own browser: this package has none.
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')
const dir = resolve(process.argv[2])
const out = resolve(process.argv[process.argv.indexOf('--out') + 1])
const only = new RegExp(process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '')
const look = process.argv.includes('--look') ? process.argv[process.argv.indexOf('--look') + 1] : 'ios'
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

// An emulated scale doesn't reach `devicePixelContentBox`, which xterm sizes its canvas by, so a terminal's text is
// drawn at twice its size in these pictures. At a real scale of 2 (--force-device-scale-factor) it isn't.
async function open(width, height, colorScheme = 'light', at = 'needs', before, beside = false) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  const page = await context.newPage()
  await page.addInitScript(([look, beside]) => {
    localStorage.setItem('fc.look', look)
    if (!beside) localStorage.setItem('fc.beside', '0')
    /// What was opened, beside its list or over it, or the list.
    window.__at = () => { const shown = id => [...document.querySelectorAll(`[data-testid="${id}"]`)].find(n => n.checkVisibility({ visibilityProperty: true })); return shown('column-open') ?? shown('column-list') }
  }, [look, beside])
  await before?.(page)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${origin}/${at}`)
  await page.getByTestId('nav-Needs').waitFor({ state: 'attached', timeout: 60_000 })
  await page.waitForTimeout(500)
  return { context, page, errors }
}
/// So many at a time: with every page loading at once, some took longer than a page is waited for.
let free = 8
const waiting = []
async function test(name, run) {
  if (!only.test(name)) return
  if (free) free--
  else await new Promise(go => waiting.push(go))
  try { await tried(name, run) } finally { if (waiting.length) waiting.shift()(); else free++ }
}
async function tried(name, run) {
  try { await run(); console.log(`ok   ${name}`) } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.message).split('\n').slice(0, 6).join(' ')}`)
  }
}
const pane = page => page.getByTestId('pane-box')
/// The box a ticket's page is in: the second of two columns (ov-2216), or the one there is.
const ticketBox = async page => { const open = page.getByTestId('column-open').filter({ visible: true }); return await open.count() ? open : listBox(page) }
const listBox = page => page.getByTestId('column-list').filter({ visible: true })
const boxOf = async locator => { const b = await locator.boundingBox(); return b && Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v)])) }
/// Where the list and what is opened are, null for one that is not on show.
const frame = page => page.evaluate(() => {
  const at = id => { const node = [...document.querySelectorAll(`[data-testid="${id}"]`)].find(n => n.checkVisibility({ visibilityProperty: true })), r = node?.getBoundingClientRect(); return r?.width ? { left: Math.round(r.left), width: Math.round(r.width) } : null }
  return { list: at('column-list'), open: at('column-open'), sideways: document.documentElement.scrollWidth > innerWidth }
})
/// From the chat to the work, and back by the strip.
const toWork = async page => { await page.getByTestId('to-work').tap(); await page.getByTestId('pane-box').waitFor({ state: 'hidden' }); await page.waitForTimeout(300) }
const toChat = async page => { await page.getByTestId('strip-chat').filter({ visible: true }).tap(); await page.waitForTimeout(600) }

/// Whether any of the navigation's words are cut off, or run out of their item. An icon is no word, and its font's line is taller than its picture.
const cut = page => page.evaluate(() => [...document.querySelectorAll('[data-testid^="nav-"], [data-testid^="nav-"] *')].filter(n => n.dataset.testid || (!n.childElementCount && !n.closest('[aria-hidden]'))).some(n => n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight + 1))
/// The failed landing's reason (src/fixture.ts), longer than its row has room for.
const REASON = 'The merge conflicts with main in services/web/src/client/app.tsx'
/// The page's margin at a window's size: Material's is wider on a tablet (theme-material.ts).
const marginAt = (width, height) => look === 'android' && Math.min(width, height) >= 600 ? 24 : 16
/// How far in from the page's two sides the words of `all` start and end, by the words and not their boxes.
const sides = (page, all) => all.evaluateAll(nodes => {
  const node = [...document.querySelectorAll('[data-testid="column-list"]')].find(n => n.checkVisibility({ visibilityProperty: true })), { left, width } = node.getBoundingClientRect()
  // Less the line between the columns.
  const page = { left, right: left + width - parseFloat(getComputedStyle(node).borderRightWidth) }
  return nodes.map(n => { const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect(); return [Math.round(r.left - page.left), Math.round(page.right - r.right)] })
})
/// Each of a list's times ends at the page's margin.
const timesEnd = async (page, list, margin, what) => {
  const times = (await sides(page, list.getByText(/^(\d{1,2}:\d\d|\d+[mhd])$/))).map(([, right]) => right)
  assert.ok(times.length > 2, `${what} shows ${times.length} times`)
  assert.deepEqual([...new Set(times)], [margin], `${what}'s times end at the margin`)
}
/// Landings from its tab: the words of each kind of landing, none past the list's edge, and a reason on a line under its
/// title. A row only opens: what can be done about a landing is on its page (`repairs`).
const landings = async (page, width, height, colorScheme) => {
  await page.getByTestId('nav-Landings').tap()
  const list = page.getByTestId('landings-list')
  const row = words => list.getByRole('button', { name: words })
  await row(/^Failed · ov-1958, Push: one notice per question, 5 review rounds, The merge conflicts with main in /).waitFor()
  await row(/^Waiting for you · ov-1956, Relay regions, 3 review rounds, after your review$/).waitFor()
  await row(/^Landed · ov-1940, ov-1941, ov-1942, The Keystore, the kept tab and the Plan, 3 tickets/).waitFor()
  const said = await list.innerText()
  for (const words of ['Base', 'Rebase', 'Tests', 'Merge', 'CI', '14m', 'Waiting to land', 'Failed']) assert.ok(said.includes(words), `Landings doesn't say ${words}`)
  const failed = row(/^Failed · ov-1958/)
  await failed.getByText(REASON).waitFor()
  const [title, reason] = [await boxOf(failed.getByText('Push: one notice per question')), await boxOf(failed.getByText(REASON))]
  assert.ok(reason.x === title.x && reason.y >= title.y + title.height, `the reason is under its title: ${JSON.stringify({ title, reason })}`)
  assert.equal(await failed.getByText('ov-1958', { exact: true }).count(), 0, 'the id shows where a list is wide enough')
  assert.ok((await failed.boundingBox()).height >= 44)
  assert.equal(await list.evaluate(node => [...node.querySelectorAll('*')].every(n => n.getBoundingClientRect().right <= node.getBoundingClientRect().right + 1)), true, 'a part of a row is cut off')
  const starts = await list.evaluate(node => [...node.querySelectorAll('[role="button"]')].filter(n => /ov-\d/.test(n.getAttribute('aria-label') ?? '')).map(n => [...n.firstElementChild.children].slice(0, 2).map(each => Math.round(each.getBoundingClientRect().left))))
  assert.ok(starts.length > 4 && new Set(starts.map(String)).size === 1, `the rows' columns: ${JSON.stringify(starts)}`)
  // Each group is a card at the page's margin, and its head and rows start and end 16 into it.
  const margin = marginAt(width, height) + 16
  assert.equal((await sides(page, list.getByText('Waiting to land', { exact: true })))[0][0], margin, "a group's head starts where its rows do")
  await timesEnd(page, list.locator('[aria-label^="Landed · "]'), margin, 'Landings')
  await page.screenshot({ path: join(out, `native-${width}-landings-${colorScheme}.png`) })
}

// Width, height, the navigation's width, and the list's where there are two columns (ov-2216). 669 x 951 is iPhone Duo
// open (test/layout.test.mjs), with the tabs at the foot under both.
const SIZES = [[390, 844, 0, null], [669, 951, 0, 300], [744, 1133, 72, 320], [1024, 1366, 72, 360], [1280, 800, 232, 400]]
const sizes = async colorScheme => {
  for (const [width, height, side, list] of SIZES) {
    await test(`${width} x ${height}, ${colorScheme}`, async () => {
      const { context, page, errors } = await open(width, height, colorScheme)
      const nav = await boxOf(page.getByTestId('nav-Needs'))
      assert.ok(nav.height >= 44 && nav.width >= 44, `a tab is ${nav.width} x ${nav.height}`)
      assert.match(await page.getByTestId('nav-Needs').getAttribute('aria-label'), /^Needs you, \d+$/, 'Needs you says how many wait')
      // Each tab has its icon, in the list's own font, 24 px over its name, or a fifth more than its words beside them.
      const icons = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="nav-"]')].map(tab => {
        const icon = tab.querySelector('[style*="fc-icons-400"]')
        return icon && document.fonts.check('24px fc-icons-400', icon.textContent) ? Math.round(icon.getBoundingClientRect().width) : null
      }))
      assert.deepEqual(icons, icons.map(() => width < 1280 ? 24 : look === 'android' ? 17 : 18), 'the tabs\' icons')
      const now = await frame(page)
      assert.equal(now.sideways, false)
      assert.deepEqual([now.list, now.open], list ? [{ left: side, width: list }, { left: side + list, width: width - side - list }] : [{ left: 0, width }, null])
      // From 1280 px each item is a row as wide as the sidebar; on the rail, a square with its words whole.
      if (side === 0) assert.ok(nav.y > height - 80, `the tabs are at the foot: ${JSON.stringify(nav)}`)
      else assert.ok(side === 232 ? nav.width > 200 && nav.height === 44 : nav.width < 72, `Needs you's item: ${JSON.stringify(nav)}`)
      assert.equal(await cut(page), false, "the navigation's words are cut off")
      await page.screenshot({ path: join(out, `native-${width}-needs-${colorScheme}.png`) })
      await toChat(page)
      assert.ok(await pane(page).isVisible())
      const { x, width: across } = await boxOf(page.getByTestId('chat-column')), read = Math.min(672, width)
      assert.ok(across === read && Math.abs(x - (width - read) / 2) <= 1, `the chat, in the middle: ${x}, ${across}`)
      await page.screenshot({ path: join(out, `native-${width}-orchestrator-${colorScheme}.png`) })
      await toWork(page)
      assert.equal(await pane(page).isVisible(), false, 'the work is not left covered')
      await page.getByTestId('nav-Board').tap()
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(out, `native-${width}-board-${colorScheme}.png`) })
      await landings(page, width, height, colorScheme)
      assert.deepEqual(errors, [])
      await context.close()
    })
  }
}

/// Primary buttons with words in the window, whichever tree drew them: filled, or in the app on iOS tinted. The app's has its fill on the box round it.
const TINT = look === 'ios' ? { light: 'rgba(14, 116, 128, 0.16)', dark: 'rgba(61, 176, 185, 0.24)' } : {}
const filledIn = page => page.evaluate(tint => {
  const accent = document.createElement('i')
  accent.style.color = 'var(--accent)'
  document.body.append(accent)
  const color = getComputedStyle(accent).color
  accent.remove()
  return [...document.querySelectorAll('button, [role="button"]')].filter(n => n.getClientRects().length && /\p{L}/u.test(n.textContent) && [n, n.parentElement].some(box => [color, tint[matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light']].includes(getComputedStyle(box).backgroundColor))).map(n => n.textContent)
}, TINT)

/// A ticket's four tabs, at each size.
const ticketPages = async colorScheme => {
  for (const [width, height, , list] of SIZES) {
    await test(`a ticket's page, ${width} x ${height}, ${colorScheme}`, async () => {
      const { context, page, errors } = await open(width, height, colorScheme, 'ticket/t-1951')
      const tab = async name => { await page.getByTestId(`ticket-tab-${name}`).tap(); await page.waitForTimeout(400) }
      const shot = name => page.screenshot({ path: join(out, `native-${width}-ticket-${name}-${colorScheme}.png`) })
      const ticket = await ticketBox(page)
      /// Nothing of the page reaches past it: no sideways scroll, and each element inside the page's box (what a list clips, and a diff's long line, aside: ov-2194).
      const whole = async () => {
        const now = await frame(page)
        assert.equal(now.sideways, false)
        assert.equal(now.open && now.list.width, list)
        const past = await page.evaluate(() => {
          const at = window.__at(), box = at.getBoundingClientRect()
          return [...at.querySelectorAll('*')].filter(n => { const r = n.getBoundingClientRect(); return r.width && r.right > box.right + 1 && !n.closest('.xterm, .review-line') }).map(n => n.outerHTML.slice(0, 120))
        })
        assert.deepEqual(past, [])
      }
      // The header alone has the title (ov-2224); not the row of the Board under it, which stays there for Back.
      await ticket.getByRole('heading', { name: 'Board: keep the tab across a reload' }).waitFor()
      const quiet = ticket.getByText(/^ov-1951 · /)
      await quiet.waitFor()
      assert.equal(await ticket.getByText('Board: keep the tab across a reload', { exact: true }).filter({ visible: true }).count(), 1, 'the title, once')
      const { x: edge } = await boxOf(quiet)
      const { x: from, width: across } = await boxOf(ticket)
      const margin = marginAt(width, height)
      assert.equal(edge, from + margin)
      /// The content's own edges, by its first and last thing across, against the page's.
      const edges = async (first, last, what) => {
        const [a, b] = [await boxOf(first), await boxOf(last)]
        assert.deepEqual([a.x, b.x + b.width], [edge, from + across - margin], `${what} keeps the page's edges`)
      }
      const strip = () => page.evaluate(() => [...document.querySelectorAll('[data-testid^="ticket-tab-"]')].map(n => Math.round(n.getBoundingClientRect().left)))
      const tabsAt = await strip()
      await ticket.getByText('Asks to run a command').waitFor()
      await ticket.getByText('One test fails: a link to a tab loses to the kept one.', { exact: false }).waitFor()
      await ticket.getByText('✗ 1 failed', { exact: false }).waitFor()
      for (const name of ['activity', 'terminal', 'brief', 'changes']) {
        const { width: w, height: h } = await boxOf(page.getByTestId(`ticket-tab-${name}`))
        assert.ok(w >= 44 && h >= 44, `${name} is ${w} x ${h}`)
      }
      await whole()
      assert.deepEqual(await filledIn(page), ['Allow'], "the ticket's question has the window's one filled button")
      await shot('activity')
      // Older lines are read as it scrolls, and a call opens to what it answered.
      const call = ticket.getByText('src/client/board/part-23.ts')
      await call.tap()
      await ticket.getByText('export const part23 = 23').waitFor()
      // The message box is at the page's foot and keeps what is typed while another tab shows.
      const box = page.getByTestId('ticket-box')
      const at = await boxOf(box)
      const { y, height: tall } = await boxOf(ticket)
      assert.ok(at.y + at.height <= y + tall && at.y > y + tall / 2, `the message box: ${JSON.stringify(at)}`)
      // The row starts with Attach and ends with Send, or with the field that has one of them in it (ov-2094). Send is there
      // with the first character (ov-2236).
      const send = page.getByTestId('ticket-send')
      assert.equal(await send.count(), 0, 'nothing to send')
      const empty = await boxOf(page.getByTestId('ticket-field'))
      assert.equal(await box.getAttribute('placeholder'), 'Message ov-1951’s agent')
      await box.fill('R')
      await page.waitForTimeout(300)
      if (look === 'ios') assert.deepEqual(await boxOf(page.getByTestId('ticket-field')), empty, 'the box is the same with Send in it')
      const [plus, sends] = [await boxOf(page.getByTestId('ticket-attach')), await boxOf(send)]
      const field = await boxOf(page.getByTestId('ticket-field'))
      assert.deepEqual(look === 'android' ? [field.x, sends.x + sends.width] : [plus.x, field.x + field.width], [edge, from + across - margin], "the message row keeps the page's edges")
      assert.equal(plus.y + plus.height / 2, sends.y + sends.height / 2, 'Attach is level with Send')
      await box.fill('Read the address first')
      // Rename and Close: named, labeled, and a way out that changes nothing. The web's stand-in for a system sheet or alert.
      for (const [entry, name, field] of [[/Rename/, 'Rename Terminal', 1], [/Close/, 'Close Terminal', 0]]) {
        await page.getByTestId('ticket-more').tap()
        await page.getByRole('menuitem', { name: entry }).tap()
        await page.getByRole('heading', { name }).waitFor()
        await page.waitForTimeout(400)
        assert.equal(await page.getByText('Name', { exact: true }).count(), field, "the field's label")
        const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
        const { width: w, height: h } = await boxOf(cancel)
        assert.ok(w >= 44 && h >= 44, `Cancel is ${w} x ${h}`)
        await shot(field ? 'rename' : 'close')
        await cancel.tap()
        await page.getByRole('heading', { name }).waitFor({ state: 'detached' })
      }
      await ticket.getByText('Claude · Opus').first().waitFor()
      await tab('brief')
      await ticket.getByText('A link to a tab still wins').waitFor()
      assert.deepEqual(await strip(), tabsAt, 'the tabs hold still as one is picked')
      assert.equal((await boxOf(ticket.getByText('Intent'))).x, edge + 16, "a section's name is level with the words in its card")
      // A met criterion and an empty section are quieter, and no smaller.
      for (const line of ['A reload keeps the tab', 'A link to a tab still wins', 'Nothing.']) {
        assert.deepEqual(await ticket.getByText(line, { exact: true }).evaluate(n => [getComputedStyle(n).fontSize, getComputedStyle(n).lineHeight]), look === 'android' ? ['16px', '24px'] : ['17px', '22px'], line)
      }
      await whole()
      await shot('brief')
      await tab('activity')
      assert.equal(await box.inputValue(), 'Read the address first')
      await page.getByTestId('ticket-send').tap()
      await page.waitForFunction(() => document.querySelector('[data-testid="ticket-box"]').value === '')
      await page.getByTestId('outgoing').filter({ hasText: 'Read the address first' }).getByText('Delivered').waitFor()
      // The terminal is made as its tab opens, takes keys, and is gone as it closes.
      await tab('terminal')
      await page.waitForFunction(() => /tmux · ov-1951 · \d+ × \d+/.test(document.querySelector('.g-term-bar')?.textContent))
      await page.getByText('Typing goes to the agent').waitFor()
      await edges(page.locator('.g-term-bar > span').first(), page.locator('.g-term-bar > span').last(), 'the terminal')
      const screen = await boxOf(page.locator('.g-term-host'))
      await edges(page.locator('.g-term-host'), page.locator('.g-term-host'), "the terminal's box")
      assert.ok(screen.height > 200 && screen.y + screen.height <= y + tall, `the terminal: ${JSON.stringify(screen)}`)
      // And it has the columns of the web's own box, 8 px from the sides with 16 of padding, or one fewer.
      const columns = async () => {
        await page.waitForTimeout(400)
        return Number(/(\d+) ×/.exec(await page.locator('.g-term-bar').textContent())[1])
      }
      const has = await columns()
      const web = await page.addStyleTag({ content: '.g-ticket-page .g-term-host.g-term-host { margin-inline: var(--sp-2); padding-inline: var(--sp-4) }' })
      const webs = await columns()
      await web.evaluate(style => style.remove())
      assert.ok(has === webs || has === webs - 1, `the terminal has ${has} columns, the web's own box ${webs}`)
      assert.equal(await columns(), has)
      await whole()
      await shot('terminal')
      await tab('changes')
      assert.equal(await page.locator('.xterm').count(), 0)
      await page.getByRole('button', { name: 'Request changes' }).waitFor()
      await page.waitForFunction(() => document.querySelector('.review-columns'))
      await edges(ticket.getByRole('button', { name: 'Approve' }), page.locator('.review-columns'), 'the review')
      assert.deepEqual(await filledIn(page), ['Approve'], "the review's Approve has it now")
      await whole()
      await shot('changes')
      await page.getByRole('button', { name: 'Request changes' }).tap()
      await page.getByRole('textbox', { name: 'What should change' }).fill('Keep the address first')
      await ticket.getByRole('button', { name: 'Send', exact: true }).tap()
      await page.getByText('Changes requested.').waitFor()
      // The answer leaves the page, and the question with it.
      await tab('activity')
      await ticket.getByText('Allow', { exact: true }).tap()
      await page.waitForFunction(() => !window.__at().textContent.includes('cargo test'))
      assert.deepEqual(errors, [])
      await context.close()
    })
  }
}

/// The state line with a long branch, at each size: all of it is on the page, on as many lines as it takes.
const longBranch = async colorScheme => {
  for (const width of [390, 768, 1024, 1280]) {
    await test(`a long branch, ${width}, ${colorScheme}`, async () => {
      const name = '-keep-the-tab-a-person-picked-across-a-reload-and-a-link-that-names-another-tab-on-every-screen-we-draw-the-board-on'
      const { context, page, errors } = await open(width, 844, colorScheme, 'ticket/t-1951', async page => {
        await page.route(/\.js(\?|$)/, async route => {
          const response = await route.fetch()
          await route.fulfill({ response, body: (await response.text()).replaceAll('-keep-tab', name) })
        })
      })
      const branch = (await ticketBox(page)).getByText(`ov-1951${name}`, { exact: true })
      await branch.waitFor()
      const margin = marginAt(width, 844)
      const [box, around] = [await boxOf(branch), await boxOf(await ticketBox(page))]
      assert.ok(box.x >= around.x + margin && box.x + box.width <= around.x + around.width - margin, `inside the page: ${JSON.stringify({ box, around })}`)
      // It is words among others, in the box of them all.
      const { clipped, lines } = await branch.evaluate(n => ({ clipped: n.parentElement.scrollWidth > n.parentElement.clientWidth || n.parentElement.scrollHeight > n.parentElement.clientHeight, lines: n.getClientRects().length }))
      assert.equal(clipped, false)
      if (width < 1024) assert.ok(lines > 1, `${lines} lines`)
      await page.screenshot({ path: join(out, `native-${width}-ticket-long-${colorScheme}.png`) })
      assert.deepEqual(errors, [])
      await context.close()
    })
  }
}

/// A Stop the runner doesn't take, at each size, with a message it didn't take either: each says its own, once.
const notStopped = async colorScheme => {
  for (const width of [390, 768, 1024, 1280]) {
    await test(`a failed Stop, ${width}, ${colorScheme}`, async () => {
      const { context, page, errors } = await open(width, 844, colorScheme, 'ticket/t-1951', async page => {
        await page.route(/\.js(\?|$)/, async route => {
          const response = await route.fetch()
          // The stand-in runner's writes, failing with the word the page is given below.
          await route.fulfill({ response, body: (await response.text()).replace(/async write\((\w+)\)\{/g, (head, write) => `${head}if(window.__fails&&/^(stop|say)$/.test(${write}.action))throw new Error(window.__fails);`) })
        })
      })
      const ticket = await ticketBox(page)
      const stop = ticket.getByRole('button', { name: 'Stop', exact: true })
      const unsent = /^May Not Be Delivered\./
      await page.evaluate(() => { window.__fails = 'unreachable' })
      await page.getByTestId('ticket-box').fill('Read the address first')
      await page.getByTestId('ticket-send').tap()
      await ticket.getByText(unsent).waitFor()
      await stop.tap()
      await ticket.getByText('Stop didn’t reach the stand-in runner. Try again.', { exact: true }).waitFor()
      await page.evaluate(() => { window.__fails = 'refused' })
      await stop.tap()
      const said = ticket.getByText('The agent didn’t stop. It may be showing a dialog only the terminal can answer.', { exact: true })
      await said.waitFor()
      assert.equal(await ticket.getByText(/Stop didn’t reach/).count(), 0, 'only what the last Stop came to')
      assert.equal(await ticket.getByText(unsent).count(), 1, 'the message says its own, once')
      // The words themselves, not the padded box they are in; on the right, where they have to wrap (a line's last space hangs past it).
      const words = locator => locator.evaluate(n => { const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect(); return { left: Math.round(r.left), right: n.getBoundingClientRect().right - parseFloat(getComputedStyle(n).paddingRight), top: r.top, bottom: r.bottom } })
      const [line, quiet, branch, tabs] = [await words(said), await words(ticket.getByText(/^ov-1951 · /)), await words(ticket.getByText('ov-1951-keep-tab', { exact: true })), await boxOf(page.getByTestId('ticket-tab-activity'))]
      const around = await boxOf(ticket)
      const margin = marginAt(width, 844)
      assert.deepEqual([line.left, quiet.left], [around.x + margin, around.x + margin], "on the state line's edge")
      assert.ok(line.right <= around.x + around.width - margin, `inside the page: ${JSON.stringify({ line, around })}`)
      assert.ok(line.top >= branch.bottom + 4 && tabs.y >= line.bottom + 4, `clear of the state line and the tabs: ${JSON.stringify({ branch, line, tabs })}`)
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(out, `native-${width}-ticket-notstopped-${colorScheme}.png`) })
      assert.deepEqual(errors, [])
      await context.close()
    })
  }
}

/// The Terminal tab of a ticket with no agent, at each size: the one to start under its label, then Start
/// agent, the window's one filled button.
const starting = async colorScheme => {
  for (const [width, height] of SIZES.map(size => size[0] === 744 ? [768, 1024, ...size.slice(2)] : size)) {
    await test(`starting an agent, ${width} x ${height}, ${colorScheme}`, async () => {
      const { context, page, errors } = await open(width, height, colorScheme, 'ticket/t-1949?tab=terminal')
      const start = page.getByRole('button', { name: 'Start agent' })
      await start.waitFor()
      await page.waitForTimeout(300)
      const label = await boxOf((await ticketBox(page)).getByText('Agent', { exact: true }))
      const choice = await boxOf(page.getByRole('button', { name: 'Agent, Claude Code' }))
      const button = await boxOf(start)
      assert.ok(choice.y >= label.y + label.height && choice.height >= 44, 'the choice is under its label')
      assert.ok(button.y >= choice.y + choice.height + 12, `Start agent is on a row below: ${JSON.stringify({ button, choice })}`)
      assert.deepEqual([label.x, button.x], [choice.x, choice.x], 'they share an edge')
      assert.deepEqual(await filledIn(page), ['Start agent'], 'the one filled button in the window')
      await page.screenshot({ path: join(out, `native-${width}-ticket-start-${colorScheme}.png`) })
      await page.getByTestId('ticket-tab-brief').tap()
      await page.waitForTimeout(300)
      assert.deepEqual(await filledIn(page), [])
      assert.deepEqual(errors, [])
      await context.close()
    })
  }
}

const noAgent = () => test('a ticket with no agent takes a note and offers to start one; a link opens a tab', async () => {
  const { context, page, errors } = await open(390, 844, 'light', 'ticket/t-1949?tab=terminal')
  await page.getByText('Start agent').waitFor()
  await page.getByRole('button', { name: 'Agent, Claude Code' }).tap()
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(out, 'native-390-ticket-agents-light.png') })
  assert.equal(await page.getByRole('radio', { name: 'Cursor' }).isDisabled(), true)
  assert.equal(await page.getByRole('radio', { name: 'Claude Code' }).getAttribute('aria-checked'), 'true')
  await page.getByRole('radio', { name: 'Codex' }).tap()
  await page.getByRole('button', { name: 'Agent, Codex' }).waitFor()
  await page.getByRole('radio').first().waitFor({ state: 'detached' })
  await page.getByTestId('ticket-tab-activity').tap()
  assert.equal(await page.getByTestId('ticket-box').getAttribute('placeholder'), 'Add a note to ov-1949')
  // A question's reply is written on Needs you, in its field.
  await page.getByTestId('ticket-activity').getByRole('button', { name: /^Reply/ }).first().tap()
  await page.getByRole('textbox', { name: 'Your reply' }).waitFor()
  assert.deepEqual(errors, [])
  await context.close()
})

const menus = () => test('⋯ opens the files and renames the terminal', async () => {
  const { context, page, errors } = await open(390, 844, 'light', 'ticket/t-1951')
  await page.getByTestId('ticket-more').tap()
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(out, 'native-390-ticket-menu-light.png') })
  await page.getByRole('menuitem', { name: /Rename/ }).tap()
  await page.waitForTimeout(400)
  const field = page.getByRole('textbox', { name: 'Name' })
  assert.equal(await field.inputValue(), 'Claude · Opus')
  await field.fill('Board builder')
  await field.press('Enter')
  await field.waitFor({ state: 'detached' })
  await page.getByTestId('ticket-more').tap()
  await page.getByRole('menuitem', { name: /files/ }).tap()
  await page.getByRole('button', { name: 'README.md' }).waitFor()
  assert.deepEqual(errors, [])
  await context.close()
})

const onItsSide = () => test('a phone on its side has the rail, and the chat has the window', async () => {
  const { context, page, errors } = await open(594, 368)
  const nav = await boxOf(page.getByTestId('nav-Needs'))
  assert.ok(nav.x < 72 && nav.height >= 44 && nav.y < 120)
  await toChat(page)
  assert.deepEqual([(await boxOf(page.getByTestId('chat-column'))).width, await pane(page).isVisible()], [594, true])
  assert.deepEqual(errors, [])
  await context.close()
})

/// On its side with the keyboard up, a phone has no room for a ticket's state line and tabs and its message box too (ov-2338).
/// A browser has no keyboard: the app is told of one, and its page is that much shorter, as on a phone.
const typingOnItsSide = () => test('a phone on its side has a ticket\'s whole message box over the keyboard, and its tabs again without one', async () => {
  const { context, page, errors } = await open(402, 874, 'light', 'ticket/t-1951')
  const [head, field, words] = ['ticket-head', 'ticket-field', 'ticket-box'].map(id => page.getByTestId(id).filter({ visible: true }))
  const keys = async (width, height, tall) => {
    await page.evaluate(tall => localStorage.setItem('fc.keyboard', String(tall)), tall)
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(400)
    await page.evaluate(tall => { for (const page of document.querySelectorAll('[data-testid="above-keyboard"]')) { page.style.paddingBottom = '0px'; page.style.paddingBottom = `${Math.max(0, tall - (innerHeight - page.getBoundingClientRect().bottom))}px` } }, tall)
    await page.waitForTimeout(700)
  }
  await words.fill('half a thought')
  const rest = await boxOf(head)
  await keys(874, 401, 0)
  const wide = await boxOf(head)
  await keys(402, 873, 335)
  assert.deepEqual(await boxOf(head), rest, 'upright they stay')
  await keys(874, 402, 209)
  const at = await boxOf(field), top = (await boxOf(page.getByTestId('above-keyboard').filter({ visible: true }))).y
  const tabs = await page.getByTestId('ticket-head').evaluate(node => node.getBoundingClientRect().height)
  await page.screenshot({ path: join(out, 'side-typing.png') })
  console.log(`     on its side: the page starts at ${top}, the message box is at ${at.y} to ${at.y + at.height}, and the keyboard at ${402 - 209}; what is over the Activity is ${wide.height} tall without one`)
  assert.ok(at.y >= top && at.y + at.height <= 402 - 209, `the box at ${JSON.stringify(at)}, in ${top} to ${402 - 209}`)
  assert.equal(tabs, 0)
  await words.fill('line\n'.repeat(10))
  await page.waitForTimeout(400)
  const many = await boxOf(field)
  assert.ok(many.height > at.height && many.y >= top && many.y + many.height <= 402 - 209, `with ten lines: ${JSON.stringify(many)}`)
  await keys(874, 401, 0)
  assert.ok((await boxOf(head)).height > 80, 'without the keyboard they are back')
  assert.equal(await words.inputValue(), 'line\n'.repeat(10))
  assert.deepEqual(errors, [])
  await context.close()
})

const turning = () => test('turning the window keeps the conversation, what is typed and the line being read', async () => {
  const { context, page, errors } = await open(744, 1133, 'light', 'orchestrator')
  await pane(page).fill('half a thought')
  /// The pane's list, and the text at its top edge.
  const read = () => page.evaluate(() => {
    const list = [...document.querySelectorAll('[data-testid="chat"] *')].find(n => n.scrollHeight > n.clientHeight + 50 && getComputedStyle(n).overflowY !== 'visible' && n.tagName !== 'TEXTAREA')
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
  // Put away, it is where it was, and so it is at another width.
  await toWork(page)
  assert.equal(await pane(page).isVisible(), false)
  await turn(390, 844)
  await toChat(page)
  await same('back from the work')
  await turn(744, 1133)
  await same('wide again')
  assert.equal(await pane(page).inputValue(), 'half a thought')
  assert.deepEqual(errors, [])
  await context.close()
})

/// Which line of the conversation is the first under the chat's head, by its words, and whether the list is the one first read.
const reading = page => page.evaluate(() => {
  const list = [...document.querySelectorAll('[data-testid="chat"] *')].find(n => n.scrollHeight > n.clientHeight + 50 && getComputedStyle(n).overflowY !== 'visible' && n.tagName !== 'TEXTAREA')
  const lines = node => { while (node.children.length === 1) node = node.firstElementChild; return [...node.children] }
  const top = document.querySelector('[data-testid="chat-head"]').getBoundingClientRect().bottom
  const row = lines(list).map(n => ({ r: n.getBoundingClientRect(), n })).filter(({ r }) => r.height && r.bottom > top + 1).sort((a, b) => a.r.top - b.r.top)[0]
  return { text: row.n.textContent.slice(0, 40), toHalf: Math.round((0.5 - (top - row.r.top) / row.r.height) * row.r.height), same: list === (window.__read ??= list) }
})
/// The chat's own column (ov-2273): the navigation's width, the list's, the item's and the chat's, or null where it is over the lists.
const BESIDE = [
  ['a large window with its sidebar', 1440, 900, [232, 320, 508, 380]], ['a 13-inch iPad on its side', 1376, 1032, [72, 400, 524, 380]], ['the older 13-inch on its side', 1366, 1024, [72, 400, 514, 380]],
  ['a 13-inch iPad upright', 1032, 1376, null], ['an 11-inch iPad on its side', 1210, 834, null], ['an 11-inch iPad upright', 834, 1210, null], ['a 13-inch iPad sharing its screen', 683, 1032, null], ['iPhone Duo on its side', 951, 669, null], ['iPhone Duo upright', 669, 951, null],
]
const beside = async colorScheme => {
  for (const [name, width, height, want] of BESIDE) await test(`the chat's own column: ${name}, ${width} x ${height}, ${colorScheme}`, async () => {
    const { context, page, errors } = await open(width, height, colorScheme, 'ticket/t-1951', undefined, true)
    const on = id => page.getByTestId(id).filter({ visible: true }), picture = what => page.screenshot({ path: join(out, `beside-${width}-${what}-${colorScheme}.png`) })
    await page.waitForTimeout(500)
    await picture('ticket')
    const now = await frame(page), chat = await pane(page).isVisible() ? await boxOf(page.getByTestId('chat')) : null
    assert.equal(now.sideways, false)
    if (!want) {
      assert.deepEqual([chat, await on('strip').count(), await on('hide-beside').count(), await on('show-beside').count()], [null, 1, 0, 0])
      if (!now.open) await page.goto(`${origin}/board`).then(() => on('strip-chat').waitFor())
      await toChat(page)
      assert.deepEqual([(await boxOf(page.getByTestId('chat'))).width, await on('show-beside').count(), await on('to-work').count()], [width, 0, 1])
      await picture('chat')
      assert.deepEqual(errors, [])
      return void await context.close()
    }
    const [nav, list, item, own] = want
    assert.deepEqual([now.list, now.open, chat], [{ left: nav, width: list }, { left: nav + list, width: item }, { x: nav + list + item, y: 0, width: own, height }])
    assert.deepEqual([await on('strip').count(), await on('to-work').count(), await on('chat-grabber').count(), await on('hide-beside').count()], [0, 0, 0, 1])
    // Nothing of the head is cut off or over its neighbour.
    const head = await Promise.all(['chat-whom', 'chat-ask', 'hide-beside'].map(id => boxOf(on(id))))
    for (const [i, box] of head.entries()) assert.ok(box.x >= (i ? head[i - 1].x + head[i - 1].width : nav + list + item) && box.x + box.width <= width, `the head: ${JSON.stringify(head)}`)
    // Ask puts the ticket in its box, before the words there.
    await pane(page).fill('why is it stopped?')
    await on('beside-ask').tap()
    await page.waitForTimeout(200)
    assert.equal(await pane(page).inputValue(), 'ov-1951 why is it stopped?')
    await on('ticket-box').fill('and a note for the agent')
    // A line in the middle is read, and stays the one read, in the same list.
    for (const to of [-700, -1100]) { await page.evaluate(to => { const list = [...document.querySelectorAll('[data-testid="chat"] *')].find(n => n.scrollHeight > n.clientHeight + 50 && getComputedStyle(n).overflowY !== 'visible' && n.tagName !== 'TEXTAREA'); list.scrollTop = Math.abs(to) }, to); await page.waitForTimeout(400) }
    // Halfway down it, so a pixel can't make the next one the first. An inverted list scrolls the other way.
    const { toHalf } = await reading(page)
    await page.evaluate(by => { window.__read.scrollTop -= by }, toHalf)
    await page.waitForTimeout(400)
    await on('ticket-box').tap()
    const { toHalf: _, ...was } = await reading(page)
    const same = async what => {
      const { toHalf: _, ...now } = await reading(page)
      assert.deepEqual([now, await pane(page).inputValue()], [{ ...was, same: true }, 'ov-1951 why is it stopped?'], what)
      assert.equal(await page.getByTestId('pane-box').count(), 1, 'one conversation')
    }
    const ticketHeld = async what => assert.equal(await on('ticket-box').inputValue(), 'and a note for the agent', what)
    await same('read')
    await picture('read')
    const size = async (width, height) => { await page.setViewportSize({ width, height }); await page.waitForTimeout(900) }
    // Smaller, the ticket was used last, so the chat is down, and the strip is there. Opened, it is the same.
    await size(height < width ? 1032 : height, height < width ? 1376 : width)
    assert.deepEqual([await pane(page).isVisible(), await on('strip').count()], [false, 1])
    await ticketHeld('turned')
    await toChat(page)
    await same('turned, and the chat opened over the lists')
    await size(width, height)
    assert.deepEqual([(await frame(page)).open, (await boxOf(page.getByTestId('chat'))).width], [now.open, own])
    await same('turned back')
    await ticketHeld('turned back')
    // Used last, the chat is what shows where there is room for one of the two.
    await pane(page).tap()
    await size(1032, 1376)
    assert.deepEqual([await pane(page).isVisible(), await on('chat-grabber').count()], [true, 1])
    await same('turned from the chat')
    await size(width, height)
    // Hidden by its button, the lists have the room, and the strip and the chat over everything are back. So it is at the next start.
    await on('hide-beside').tap()
    await page.waitForTimeout(600)
    const wide = await frame(page)
    assert.deepEqual([await pane(page).isVisible(), await on('strip').count(), wide.open.left + wide.open.width], [false, 1, width])
    await picture('hidden')
    await ticketHeld('hidden')
    await toChat(page)
    await same('hidden, and opened over the lists')
    assert.equal((await boxOf(page.getByTestId('chat'))).width, width)
    await picture('over')
    await page.reload()
    await page.getByTestId('nav-Needs').waitFor({ state: 'attached' })
    await on('strip-chat').waitFor()
    await toChat(page)
    await on('show-beside').tap()
    await page.waitForTimeout(600)
    assert.deepEqual([(await boxOf(page.getByTestId('chat'))).width, await on('strip').count(), (await frame(page)).open], [own, 0, now.open])
    await page.reload()
    await on('hide-beside').waitFor()
    assert.deepEqual(errors, [])
    await context.close()
  })
}

/// The system's edges, as the phone gives them to the app.
const duo = () => test('iPhone Duo: nothing is under the system\'s column, and folding keeps the page and what is typed', async () => {
  const { context, page, errors } = await open(951, 669, 'light', 'orchestrator')
  const cdp = await context.newCDPSession(page)
  const fold = async (width, height, left, right) => {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 21, left, right } })
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(900)
    // The export reads the edges on a resize, while a 0.05 s transition may still be taking them there (safe-area-context's
    // web part), and can keep what it read. Read again once they are still. A phone hands them to the app.
    await page.evaluate(() => window.dispatchEvent(new Event('resize')))
    await page.waitForTimeout(100)
  }
  /// What is drawn outside the edges, the scrims and grounds aside, and code in a line that is cut: words, fields and buttons.
  const under = (width, height, left, right) => page.evaluate(([from, to, foot]) => [...document.querySelectorAll('#root *, [role="dialog"] *')].flatMap(n => {
    const words = [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim()) || n.matches('textarea, input, [role="button"], [role="tab"]')
    if (getComputedStyle(n).display === 'inline' && getComputedStyle(n.parentElement).overflow === 'hidden') return []
    const r = n.getBoundingClientRect()
    return words && r.width > 1 && r.height > 1 && (r.left < from - 1 || r.right > to + 1 || (n.matches('textarea') && r.bottom > foot)) ? [`${n.textContent.slice(0, 30)} ${Math.round(r.left)}-${Math.round(r.right)}`] : []
  }), [left, width - right, height - 21])
  await pane(page).fill('half a thought')
  await toWork(page)
  await page.getByTestId('nav-Board').tap()
  await page.getByText('Native app: the session key in the Keystore').first().tap()
  await page.getByTestId('ticket-box').filter({ visible: true }).fill('to the ticket')
  await page.evaluate(() => { window.__pane = document.querySelector('[data-testid="pane-box"]') })
  // Open on its side and upright, the column on each side; folded both ways; half of the open display. The last is the list's width beside the ticket.
  for (const [name, width, height, left, right, list] of [
    ['open-side', 951, 669, 0, 84, 320], ['open', 669, 951, 0, 84, 280], ['open-left', 669, 951, 84, 0, 280], ['open-even', 669, 951, 0, 0, 300],
    ['folded', 466, 678, 0, 84, null], ['folded-side', 678, 466, 0, 84, null], ['half', 475, 669, 84, 0, null], ['open-side-again', 951, 669, 84, 0, 320],
  ]) {
    await fold(width, height, left, right)
    const now = await frame(page)
    assert.equal(now.sideways, false, name)
    assert.equal(await pane(page).isVisible(), false, name)
    const shown = page.getByTestId('column-open').filter({ visible: true })
    assert.equal(await shown.count() ? (await boxOf(page.getByTestId('column-list').filter({ visible: true }))).width : null, list, name)
    assert.deepEqual(await under(width, height, left, right), [], `${name}: under the system's column`)
    assert.equal(await page.getByTestId('ticket-box').filter({ visible: true }).inputValue(), 'to the ticket', name)
    assert.equal(await pane(page).inputValue(), 'half a thought', name)
    assert.equal(await page.evaluate(() => window.__pane === document.querySelector('[data-testid="pane-box"]')), true, `${name}: the conversation was made again`)
    await page.screenshot({ path: join(out, `native-duo-${name}-light.png`) })
  }
  // The chat over it, folded and opened again: it stays, and the ticket under it.
  await toChat(page)
  for (const [name, width, height, left, right] of [['folded', 466, 678, 0, 84], ['open-side', 951, 669, 0, 84], ['folded-side', 678, 466, 0, 84], ['half', 475, 669, 84, 0]]) {
    await fold(width, height, left, right)
    assert.ok(await pane(page).isVisible(), name)
    assert.deepEqual((await under(width, height, left, right)), [], `${name}, the chat: under the system's column`)
    assert.equal(await pane(page).inputValue(), 'half a thought', name)
    await page.screenshot({ path: join(out, `native-duo-${name}-orchestrator-light.png`) })
  }
  // With things waiting the button leads to them: the Board's tab has the ticket as it was.
  await toWork(page)
  await page.getByTestId('nav-Board').tap()
  assert.equal(await page.getByTestId('ticket-box').filter({ visible: true }).inputValue(), 'to the ticket')
  assert.deepEqual(errors, [])
  await context.close()
})

const board = () => test("the Board keeps its tab and its list at each width", async () => {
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
  // With one column a row has two lines of a title, in each system's own size. With two it is a table's, with its key (ov-2357).
  const phone = { row: look === 'android' ? 64 : 60, id: false, tab, same: true }, table = { row: look === 'android' ? 48 : 44, id: true, tab, same: true }
  assert.deepEqual(await read(), table, '744: with nothing opened it is a table')
  for (const [width, height] of [[1133, 744], [744, 1133], [1024, 1366], [390, 844]]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(500)
    assert.deepEqual(await read(), width === 390 ? phone : table, `${width} x ${height}`)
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

const repairs = () => test('Landings: Retry and a repair say what came of them, and a repair asks first; the thread leads there', async () => {
  const { context, page, errors } = await open(390, 844, 'light', 'landings')
  const list = page.getByTestId('landings-list')
  const back = async () => { await page.locator('[aria-label$="back" i]').filter({ visible: true }).tap(); await list.waitFor() }
  const its = async name => { await list.getByRole('button', { name }).tap(); const at = page.getByTestId('landing-page').filter({ visible: true }); await at.waitFor(); return at }
  let at = await its(/^Failed · ov-1958/)
  await at.getByRole('button', { name: 'Retry' }).tap()
  await at.getByText('Retry: the stand-in runner took it.').waitFor()
  await back()
  at = await its(/ov-1955/)
  await at.getByRole('button', { name: 'More actions' }).tap()
  await page.getByText('Nothing to repair').waitFor()
  await page.mouse.click(5, 5)
  await page.getByText('Nothing to repair').waitFor({ state: 'detached' })
  await back()
  at = await its(/^Failed · ov-1958/)
  const more = at.getByRole('button', { name: 'More actions' })
  await more.tap()
  await page.getByRole('menuitem', { name: 'Close Landing' }).waitFor()
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(out, 'native-390-landings-menu-light.png') })
  await page.getByRole('menuitem', { name: 'Close Landing' }).tap()
  const send = page.getByRole('button', { name: 'Close Landing' })
  await send.waitFor()
  assert.ok(await send.isDisabled(), 'it needs the reason')
  await page.getByLabel('Why It Is Over').fill('Landed by hand')
  // Closed and asked again, the reason is still there.
  await page.mouse.click(5, 5)
  await send.waitFor({ state: 'detached' })
  await more.tap()
  await page.getByRole('menuitem', { name: 'Close Landing' }).tap()
  assert.equal(await page.getByLabel('Why It Is Over').inputValue(), 'Landed by hand')
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(out, 'native-390-landings-question-light.png') })
  await send.tap()
  await at.getByText('Close Landing: the stand-in runner took it.').waitFor()
  await back()
  // A landing far down the list, opened, is in view when the list is come back to.
  const row = list.getByRole('button', { name: /^Landed · ov-1915/ })
  for (let i = 0; i < 40 && !await row.count(); i++) { await list.evaluate(node => { node.scrollTop += 400 }); await page.waitForTimeout(100) }
  await row.tap()
  await page.getByTestId('landing-page').waitFor()
  await page.locator('[aria-label$="back" i]').filter({ visible: true }).tap()
  await row.waitFor()
  // The jump there takes a few tries, longer on a busy host: in view, and still so once it has settled.
  for (let i = 0; i < 50; i++) { const now = await row.boundingBox(); if (now && now.y > 60 && now.y < 700) break; await page.waitForTimeout(100) }
  await page.waitForTimeout(400)
  const { y } = await row.boundingBox()
  assert.ok(y > 60 && y < 700, `ov-1915 is at ${y}`)
  // The thread's line for a landing opens it here. The stand-in's landings are older than its thread, so they are at its top.
  await toChat(page)
  const line = page.getByRole('button', { name: /^ov-1939 landed on main/ })
  for (let i = 0; i < 60 && !await line.count(); i++) {
    await page.evaluate(() => { for (const n of document.querySelectorAll('[data-testid="chat"] *')) if (n.scrollHeight > n.clientHeight + 50 && getComputedStyle(n).overflowY !== 'visible') n.scrollTop += 600 })
    await page.waitForTimeout(100)
  }
  await line.tap()
  await page.getByTestId('landing-page').filter({ visible: true }).waitFor()
  // Its commit's changes are on its ticket's own page.
  await page.getByText('Open changes').filter({ visible: true }).tap()
  await page.getByTestId('landing-page').filter({ visible: true }).waitFor({ state: 'detached' })
  // The stand-in's has none, so no tab is chosen: it is not on the one it opens on.
  assert.equal(await page.getByTestId('ticket-tab-activity').filter({ visible: true }).getAttribute('aria-selected'), 'false')
  assert.deepEqual(errors, [])
  await context.close()
})

/// The orchestrator's conversation (ov-2094): the person's words in the accent at their side, agents at work in one card, a
/// box that grows, a sent message and what became of it, and Stop, each saying what it is doing.
const conversation = async colorScheme => {
  for (const [width, height] of [[390, 844], [844, 390], [1024, 1366], [1280, 800]]) {
    await test(`the conversation, ${width} x ${height}, ${colorScheme}`, async () => {
      const { context, page, errors } = await open(width, height, colorScheme, 'orchestrator', async page => {
        await page.route(/\.js(\?|$)/, async route => {
          const response = await route.fetch()
          const body = (await response.text())
            .replace(/async write\((\w+)\)\{/g, (head, write) => `${head}if(/^(stop|say|answer)$/.test(${write}.action)){await window.__held;if(window.__fails)throw /^(refused|draft)$/.test(window.__fails)?Object.assign(new Error('refused'),{code:'resource-conflict',what:window.__fails==='draft'?'draft':'not_an_agent'}):new Error(window.__fails)}`)
            .replace(/return this\.boxed\b/g, 'return window.__boxed??this.boxed')
            .replace(/(\w+)\.onWrite=async/g, (all, runner) => `window.__runner=${runner},${all}`)
          await route.fulfill({ response, body })
        })
      })
      await page.evaluate(() => {
        const { __runner: runner } = window
        const w = 'w', terminal = 'orchestrator'
        const agent = (n, line, progress) => ({ id: `a-${n}`, v: 1, terminal: `t-${n}`, label: `ov-${n} · builder`, line, progress, glyph: 'run', rank: n, workspace: w, ticket: `t-${n}` })
        runner.push({ kind: 'agents', workspace: w }, { agent: { put: [agent(1953, 'ov-1953 is working', 0.3), agent(1954, 'ov-1954 is working', 0.7)] } })
        // Most of the questions go, for what is over them to be drawn, and are back for a sent message below.
        const drops = ['n-decision', 'n-other', ...Array.from({ length: 24 }, (_, i) => `n-bulk-${i}`)]
        const all = runner.topics.get('needs').entities.get('need'), put = drops.map(id => all.get(id)).filter(Boolean)
        window.__questions = back => runner.push({ kind: 'needs' }, { need: back ? { put } : { drop: drops } })
        window.__questions(false)
        runner.push({ kind: 'thread', terminal }, { row: { put: [
          { id: 'q1', v: 1, thread: terminal, ord: 900, kind: 'turn', text: 'Start the next two tickets, and tell me when either one asks for something.', working: true },
          { id: 'q2', v: 1, thread: terminal, ord: 901, kind: 'tool', text: 'Reading the gate log', state: 'run' },
        ] } })
      })
      const g = page.getByTestId('chat')
      const inside = await boxOf(page.getByTestId('chat-column'))
      const margin = marginAt(width, height)
      const fill = locator => locator.evaluate(n => getComputedStyle(n).backgroundColor)
      const accent = colorScheme === 'dark' ? 'rgb(61, 176, 185)' : 'rgb(14, 116, 128)'
      // The person's words.
      const bubble = g.getByText('Start the next two tickets, and tell me', { exact: false }).locator('xpath=..')
      await g.getByText('Reading the gate log…').waitFor()
      if (height > 500) {
        const at = await boxOf(bubble)
        assert.equal(await fill(bubble), accent)
        assert.ok(at.x + at.width === inside.x + inside.width - margin && at.width <= Math.round((inside.width - 2 * margin) * 0.8), `the bubble: ${JSON.stringify(at)}`)
        // Two agents at work: one card, the second right under the first.
        const [one, two] = [await boxOf(g.getByRole('button', { name: /^ov-1953 is working/ })), await boxOf(g.getByRole('button', { name: /^ov-1954 is working/ }))]
        assert.ok([one, two].every(row => row.x + row.width === inside.x + inside.width - margin && inside.width - 2 * margin - row.width <= 1), JSON.stringify([one, two, inside]))
        assert.equal(two.y - one.y - one.height, look === 'android' ? 2 : 0, 'one card')
      }
      await page.screenshot({ path: join(out, `native-${width}-conversation-${colorScheme}.png`) })
      // Working, with nothing typed, Send is Stop; pressed, it says so until the runner has it.
      const stop = page.getByTestId('pane-stop'), send = page.getByTestId('pane-send'), box = pane(page), field = page.getByTestId('pane-field')
      assert.deepEqual([await stop.getAttribute('aria-label'), await send.count()], ['Stop', 0])
      const hold = () => page.evaluate(() => { window.__held = new Promise(done => { window.__go = done }) })
      const go = () => page.evaluate(() => window.__go())
      await hold()
      await stop.tap()
      await page.waitForFunction(() => document.querySelector('[data-testid="pane-stop"]').getAttribute('aria-busy') === 'true')
      assert.equal(await stop.isDisabled(), true, 'a second press does nothing')
      await go()
      await page.waitForFunction(() => document.querySelector('[data-testid="pane-stop"]').getAttribute('aria-busy') !== 'true')
      // Send and Stop are pressed over a whole touch, to its edges, whatever the circle drawn in it: hitSlop isn't measured here.
      const pressed = async button => {
        const { x, y, width: w, height: h } = await boxOf(button)
        const hit = await button.evaluate((n, points) => points.every(([x, y]) => n.contains(document.elementFromPoint(x, y))),
          [[x + 1, y + h / 2], [x + w - 1, y + h / 2], [x + w / 2, y + 1], [x + w / 2, y + h - 1]])
        return { w, h, hit }
      }
      const whole = look === 'android' ? 48 : 44
      assert.deepEqual(await pressed(stop), { w: whole, h: whole, hit: true }, 'Stop takes a whole touch')
      // The box is one touch tall, a line taller for each line typed, and stops growing with the thread still there.
      const [touch, line] = look === 'android' ? [48, 24] : [44, 22]
      const tall = async text => { await box.fill(text); await page.waitForTimeout(150); return (await boxOf(field)).height }
      assert.equal(await tall('One'), touch)
      await page.waitForTimeout(300)
      assert.deepEqual(await pressed(send), { w: whole, h: whole, hit: true }, 'and so does Send')
      assert.equal(await tall('One\nTwo'), touch + line)
      const most = await tall('A line\n'.repeat(30))
      assert.ok(most > touch && most <= Math.max(touch + line, touch + 7 * line, height * 0.4) && (most - touch) % line === 0, `the tallest box: ${most}`)
      assert.ok(await box.evaluate(n => n.scrollHeight > n.clientHeight), 'then it scrolls')
      // As far from the box's edges when it scrolls as with one line.
      const [within, around] = [await boxOf(box), await boxOf(field)]
      assert.deepEqual([within.y - around.y, around.y + around.height - within.y - within.height], [(touch - line) / 2, (touch - line) / 2], 'even padding')
      const at = [await boxOf(send), await boxOf(field)]
      assert.ok(at[0].y > at[1].y + at[1].height - touch - 1 && at[0].y + at[0].height <= at[1].y + at[1].height, 'Send stays at the foot of the box')
      if (colorScheme === 'light') await page.screenshot({ path: join(out, `native-${width}-conversation-long.png`) })
      // Send is there with the first character, and gone with the last.
      await box.fill('')
      assert.equal(await send.count(), 0)
      // The message is in the thread at once, and out of the box.
      const sent = g.getByTestId('outgoing')
      // With all 28 questions waiting too, it and what became of it are on show, with nothing scrolled here.
      const questions = async back => { await page.evaluate(back => window.__questions(back), back); await page.waitForTimeout(300) }
      const picture = async state => {
        const [bubble, list] = [await boxOf(sent.first()), await boxOf(page.getByTestId('pane-thread'))]
        assert.ok(bubble.y + bubble.height <= list.y + list.height && (bubble.y >= list.y || bubble.height > list.height), `${state}: the message is on show: ${JSON.stringify({ bubble, list })}`)
        await page.screenshot({ path: join(out, `native-${width}-conversation-${state}-${colorScheme}.png`) })
      }
      await questions(true)
      await hold()
      await box.fill('Read the address first')
      await send.tap()
      await sent.getByText('Sending').waitFor()
      assert.deepEqual([await box.inputValue(), await sent.count(), await send.count()], ['', 1, 0])
      await page.waitForTimeout(300)
      await picture('sending')
      await go()
      await sent.getByText('Delivered').waitFor()
      await picture('delivered')
      // Its own row takes its place, once, with what was said and over the questions.
      await questions(false)
      await page.evaluate(() => window.__runner.push({ kind: 'thread', terminal: 'orchestrator' }, { row: { put: [{ id: 'q3', v: 1, thread: 'orchestrator', ord: 950, kind: 'turn', text: 'Read the address first' }] } }))
      await sent.waitFor({ state: 'detached' })
      assert.equal(await g.getByText('Read the address first', { exact: true }).count(), 1)
      await g.getByTestId('outgoing-state').getByText('Delivered').waitFor()
      // Refused: it stays, says so, and a tap sends it again. Nobody answered: a tap asks first.
      for (const [word, state] of [['refused', 'Not Delivered.'], ['unreachable', 'May Not Be Delivered.']]) {
        await questions(true)
        await page.evaluate(word => { window.__fails = word }, word)
        await box.fill('And the tests')
        await send.tap()
        await sent.getByText(state).waitFor()
        assert.equal(await box.inputValue(), '')
        await page.waitForTimeout(300)
        await picture(word === 'refused' ? 'not-delivered' : 'unsure')
        // Only one that may have arrived can be let go of, once that is asked.
        const remove = sent.getByRole('button', { name: 'Remove' })
        assert.equal(await remove.count(), word === 'refused' ? 0 : 1)
        if (word === 'unreachable') {
          const answer = async name => {
            await remove.tap()
            await page.getByText('Remove This Message?').waitFor()
            await page.waitForTimeout(400)
            await page.getByRole('button', { name, exact: true }).last().tap()
            await page.getByText('Remove This Message?').waitFor({ state: 'detached' })
          }
          await answer('Cancel')
          assert.equal(await sent.count(), 1)
          await answer('Remove')
          await sent.waitFor({ state: 'detached' })
          await box.fill('And the tests')
          await send.tap()
          await sent.getByText(state).waitFor()
        }
        await page.evaluate(() => { window.__fails = null })
        await page.getByTestId('outgoing-again').tap()
        if (word === 'unreachable') {
          await page.getByText('Send It Again?').waitFor()
          await page.waitForTimeout(400)
          await page.getByRole('button', { name: 'Send Again' }).tap()
        }
        await sent.getByText('Delivered').waitFor()
        await page.evaluate(id => window.__runner.push({ kind: 'thread', terminal: 'orchestrator' }, { row: { put: [{ id, v: 1, thread: 'orchestrator', ord: id === 'q4' ? 951 : 952, kind: 'turn', text: 'And the tests' }] } }), word === 'refused' ? 'q4' : 'q5')
        await sent.waitFor({ state: 'detached' })
      }
      // Words left in the orchestrator's own box (ov-2235): two ways past them, each asked once with the words on show.
      await questions(true)
      await page.evaluate(() => { window.__fails = 'draft'; window.__boxed = 'Ship it on Friday.\n\nAnd tell the team.' })
      await box.fill('What is next?')
      await send.tap()
      await sent.getByRole('button', { name: 'Send it first' }).waitFor()
      await page.waitForTimeout(300)
      await picture('in-the-way')
      await sent.getByRole('button', { name: 'Put it aside' }).tap()
      await page.getByText('And tell the team.').waitFor()
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(out, `native-${width}-conversation-put-aside-${colorScheme}.png`) })
      await page.evaluate(() => { window.__fails = null })
      await page.getByRole('button', { name: 'Send mine' }).tap()
      await sent.getByText('Delivered').waitFor()
      await page.evaluate(() => window.__runner.push({ kind: 'thread', terminal: 'orchestrator' }, { row: { put: [{ id: 'q6', v: 1, thread: 'orchestrator', ord: 953, kind: 'turn', text: 'What is next?' }] } }))
      await sent.waitFor({ state: 'detached' })
      // A ticket's question is a line, and is answered on the ticket it opens.
      await g.getByRole('button', { name: /agent asks: Allow/ }).tap()
      await page.getByTestId('ticket-top').filter({ visible: true }).getByRole('button', { name: 'Allow', exact: true }).waitFor()
      assert.deepEqual(errors, [])
      await context.close()
    })
  }
}

// Side by side: each has its own browser context.
await Promise.all([conversation('light'), conversation('dark'), sizes('light'), sizes('dark'), ticketPages('light'), ticketPages('dark'), longBranch('light'), longBranch('dark'), notStopped('light'), notStopped('dark'), starting('light'), starting('dark'), onItsSide(), typingOnItsSide(), turning(), duo(), board(), repairs(), noAgent(), menus(), beside('light'), beside('dark')])
await browser.close()
server.close()
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1) }
console.log('shell-shots: passed')
