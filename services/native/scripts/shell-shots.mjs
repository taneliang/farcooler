#!/usr/bin/env node
// The app's frame (ov-2025) in its own React Native tree, through
// react-native-web (`npx expo export --platform web`), in headless Chromium,
// on the stand-in runner (src/fixture.ts):
//
// - at 390, 669 (iPhone Duo open), 744, 1024 and 1280 px, light and dark, with a screenshot of each:
//   where the navigation and the orchestrator are, and how wide;
// - a phone's orchestrator is full screen, from its tab, and a page's tab
//   takes it away again; a ticket opened beside a docked one leaves it there, and in two columns takes its place;
// - turning the window keeps the conversation: the same list, what is typed,
//   and the line at the top of the view, docked, full screen and hidden;
// - a ticket's page (ov-2072) at each size, light and dark: its Activity and
//   what the agent asks, its Brief, the message box, its terminal and its
//   changes with Approve or Request changes, each inside the page and beside
//   the docked orchestrator, with one filled button in the window; every tab's
//   content starts and ends where the title does, at the page's margin:
//   16 px, or 24 on Material's tablets; Rename and Close
//   each show a Cancel, which changes nothing; with no agent on it, the agent
//   to start is over Start agent, which is filled;
//   its Brief's lines are one size, and a long branch wraps, whole; a Stop the
//   runner doesn't take says so on the title's edge, in Stop's own words;
// - iPhone Duo (ov-2098), with the system's column on one side: folded, open
//   and in half, no box is under the column, and folding it keeps the ticket,
//   what is typed and the conversation;
// - the Board leaves the id out where the page is that narrow, and its groups'
//   heads stick; turning the window keeps its tab and its list;
// - the orchestrator's conversation (ov-2094): its bubbles and cards, a message box that grows and then scrolls, Stop,
//   a message in the thread as Sending, Delivered or Not Delivered, and a question answered on its card;
// - Landings says each landing's state, reason and tickets, opens a row in
//   place, asks before a repair, and is where the thread's landing line leads.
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
/// What the look says of itself: a chosen row's fill, a page's side, and a line of what is read.
const values = JSON.parse(readFileSync(new URL('../src/shared/system-values.json', import.meta.url), 'utf8'))[look]
const rgba = hex => { const [r, g, b, a] = [1, 3, 5, 7].map(at => parseInt(hex.slice(at, at + 2) || 'ff', 16)); return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Math.round(a / 255 * 1000) / 1000})` }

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
async function open(width, height, colorScheme = 'light', at = 'needs', before) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  const page = await context.newPage()
  await page.addInitScript(look => localStorage.setItem('fc.look', look), look)
  await before?.(page)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${origin}/${at}`)
  await page.getByTestId('nav-Needs').waitFor({ timeout: 60_000 })
  await page.waitForTimeout(500)
  return { context, page, errors }
}
async function test(name, run) {
  if (!only.test(name)) return
  try { await run(); console.log(`ok   ${name}`) } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.message).split('\n').slice(0, 6).join(' ')}`)
  }
}
const pane = page => page.getByTestId('pane-box')
/// The box a ticket's page is in: the second of two columns (ov-2216), or the page.
const ticketBox = async page => { const open = page.getByTestId('column-open').filter({ visible: true }); return await open.count() ? open : page.getByTestId('g-page') }
const boxOf = async locator => { const b = await locator.boundingBox(); return b && Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v)])) }
/// Where the frame's two boxes are, null for one that is hidden.
const frame = page => page.evaluate(() => {
  const at = node => { const r = node.getBoundingClientRect(); return r.width ? { left: Math.round(r.left), width: Math.round(r.width) } : null }
  const pane = document.querySelector('[data-testid="g-pane"]')
  return { page: at(document.querySelector('[data-testid="g-page"]')), pane: pane && at(pane), sideways: document.documentElement.scrollWidth > innerWidth }
})

/// Whether any of the navigation's words are cut off, or run out of their item. An icon is no word, and its font's line is taller than its picture.
const cut = page => page.evaluate(() => [...document.querySelectorAll('[data-testid^="nav-"], [data-testid^="nav-"] *')].filter(n => n.dataset.testid || (!n.childElementCount && !n.closest('[aria-hidden]'))).some(n => n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight + 1))
/// The middle of the orchestrator's title, and whether the page's is level with it: neither head has a line of its own (ov-2089).
const heads = page => page.evaluate(() => {
  const middle = (box, title) => {
    const words = [...document.querySelectorAll(`[data-testid="${box}"] [role="heading"], [data-testid="${box}"] h1`)].find(n => n.textContent === title)
    const at = words?.getBoundingClientRect()
    return at ? at.top + at.height / 2 : null
  }
  // Beside a list the header over it is the system's, in the page (ov-2228).
  const pane = middle('g-pane', 'Orchestrator') ?? middle('column-open', 'Orchestrator')
  const own = middle('g-page', 'Needs you')
  return { middle: pane && Math.round(pane), level: pane !== null && own !== null && Math.abs(pane - own) <= 1 }
})

/// Where each landing's glyph, words and menu start, and what is under an opened one's line: the gate card's fill is inset,
/// and what it holds is in the other rows' columns.
const columns = async (list, width) => {
  const { lines, menus, under } = await list.evaluate(node => {
    const left = n => Math.round(n.getBoundingClientRect().left)
    const names = [...node.querySelectorAll('[role="button"]')]
    const starts = names.filter(n => /ov-\d/.test(n.getAttribute('aria-label') ?? ''))
    const shas = [...node.querySelectorAll('*')].filter(n => !n.children.length && /^[0-9a-f]{7,}$/.test(n.textContent))
    return {
      // The glyph, the id where it shows, and the title, in the box that puts them on the title's first line (ov-2223).
      lines: starts.map(n => [...n.firstElementChild.children].slice(0, 3).map(left)),
      menus: names.filter(n => n.getAttribute('aria-label') === 'More actions').map(left),
      under: [...shas.map(left), ...names.filter(n => n.textContent === 'Open changes').map(left)],
    }
  })
  const parts = width >= 1024 ? 3 : 2
  assert.ok(lines.length > 4 && menus.length === 4, `${lines.length} rows, ${menus.length} menus`)
  for (const line of lines) assert.deepEqual(line.slice(0, parts), lines[1].slice(0, parts), `the rows' columns: ${JSON.stringify(lines)}`)
  assert.equal(new Set(menus).size, 1, `the menus' column: ${menus}`)
  for (const at of under) assert.equal(at, lines[1][parts - 1], `what is under a line starts where its title does: ${under}`)
  return under.length
}

/// The failed landing's reason (src/fixture.ts), longer than its row has room for.
const REASON = 'The merge conflicts with main in services/web/src/client/app.tsx'
/// The nearest fill behind each of a list's words.
const fills = (list, all) => list.evaluate((node, all) => all.map(words => {
  let n = [...node.querySelectorAll('*')].find(m => !m.children.length && m.textContent === words)
  while (n && getComputedStyle(n).backgroundColor === 'rgba(0, 0, 0, 0)') n = n.parentElement
  return n && getComputedStyle(n).backgroundColor
}), all)
/// The page's margin at a window's size: Material's is wider on a tablet (theme-material.ts).
const marginAt = (width, height) => look === 'android' && Math.min(width, height) >= 600 ? 24 : 16
/// How far in from the page's two sides the words of `all` start and end, by the words and not their boxes.
const sides = (page, all) => all.evaluateAll(nodes => {
  const page = document.querySelector('[data-testid="g-page"]').getBoundingClientRect()
  return nodes.map(n => { const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect(); return [Math.round(r.left - page.left), Math.round(page.right - r.right)] })
})
/// Each of a list's times ends at the page's margin.
const timesEnd = async (page, list, margin, what) => {
  const times = (await sides(page, list.getByText(/^(\d{1,2}:\d\d|\d+[mhd])$/))).map(([, right]) => right)
  assert.ok(times.length > 2, `${what} shows ${times.length} times`)
  assert.deepEqual([...new Set(times)], [margin], `${what}'s times end at the margin`)
}
const channels = color => color.match(/[\d.]+/g).map(Number)
const SELECTED = scheme => channels(rgba(values[scheme][look === 'android' ? 'surfaceContainerHigh' : 'secondarySystemFill']))

/// Landings from its tab, as the size draws it: the words of each kind of landing, none past the page's edge, and a
/// reason cut only where it and its title don't fit.
const landings = async (page, width, height, colorScheme) => {
  await page.getByTestId('nav-Landings').tap()
  const list = page.getByTestId('landings-list')
  const row = words => list.getByRole('button', { name: words })
  await row(/^Failed · ov-1958, Push: one notice per question, 5 review rounds, The merge conflicts with main in /).waitFor()
  await row(/^Waiting for you · ov-1956, Relay regions, 3 review rounds, after your review$/).waitFor()
  await row(/^Landed · ov-1940, ov-1941, ov-1942, The Keystore, the kept tab and the Plan, 3 tickets/).waitFor()
  const said = await list.innerText()
  for (const words of ['Base', 'Rebase', 'Tests', 'Merge', 'CI', '14m', 'Waiting to land', 'Failed', 'Retry']) assert.ok(said.includes(words), `Landings doesn't say ${words}`)
  const failed = row(/^Failed · ov-1958/)
  // A narrow page has the reason on a line under the title (ov-2093). Both come once the page has been measured.
  await failed.getByText(REASON).waitFor()
  if (width >= 1024) await failed.getByText('ov-1958', { exact: true }).waitFor()
  if (width < 1024) {
    const [title, reason] = [await boxOf(failed.getByText('Push: one notice per question')), await boxOf(failed.getByText(REASON))]
    assert.ok(reason.x === title.x && reason.y >= title.y + title.height, `the reason is under its title: ${JSON.stringify({ title, reason })}`)
  }
  assert.equal(await failed.getByText('ov-1958', { exact: true }).count(), width >= 1024 ? 1 : 0, 'the id shows where the page is wide enough')
  if (width >= 1024) {
    // A long reason is cut, and the title beside it is whole; a reason that fits beside its title is whole too.
    // The title's words are there twice, once unseen, to hold its room.
    const room = (line, words) => line.getByText(words, { exact: true }).and(page.locator(':not([aria-hidden])')).evaluate(n => ({ has: n.clientWidth, needs: n.scrollWidth }))
    const waiting = row(/ov-1957, Search: rank exact keys first/)
    const [title, reason, short, whole] = await Promise.all([room(failed, 'Push: one notice per question'), room(failed, REASON), room(waiting, 'Search: rank exact keys first'), room(waiting, 'after the landing in the gate')])
    assert.ok(title.needs <= title.has && reason.needs > reason.has, `the title gives way to the reason: ${JSON.stringify({ title, reason })}`)
    assert.ok(short.needs <= short.has && whole.needs <= whole.has, `a waiting row's title and reason are both whole: ${JSON.stringify({ short, whole })}`)
  }
  assert.ok((await failed.boundingBox()).height >= 44)
  assert.equal(await list.evaluate(node => [...node.querySelectorAll('*')].every(n => n.getBoundingClientRect().right <= node.getBoundingClientRect().right + 1)), true, 'a part of a row is cut off')
  assert.equal(await columns(list, width), 0)
  // Each group is a card at the page's margin, and its head and rows start and end 16 into it.
  const margin = marginAt(width, height) + 16
  assert.equal((await sides(page, list.getByText('Waiting to land', { exact: true })))[0][0], margin, "a group's head starts where its rows do")
  // The gate's time has its menu after it.
  await timesEnd(page, list.locator('[aria-label^="Landed · "]'), margin, 'Landings')
  await page.screenshot({ path: join(out, `native-${width}-landings-${colorScheme}.png`) })
  await failed.tap()
  await list.getByText(REASON).waitFor()
  await list.getByText('Open changes').waitFor()
  await row(/ov-1955/).tap()
  await list.getByText('Open changes').nth(1).waitFor()
  assert.equal(await columns(list, width), 4, 'a commit and its button under each of the two')
  // An opened row has the selected fill; the gate's card, opened too, is the one card.
  const [row1, gate] = await fills(list, [REASON, 'Rebase'])
  assert.ok(channels(row1).every((c, i) => Math.abs(c - SELECTED(colorScheme)[i]) < 0.01), `an opened row's fill: ${row1}`)
  assert.notEqual(gate, row1, 'an opened row looks like the gate card')
  await page.screenshot({ path: join(out, `native-${width}-landings-opened-${colorScheme}.png`) })
}

/// Needs you on a phone (ov-2092): the open item is a card clear of the next, its answers are the system's buttons
/// across it, and a closed title that doesn't fit on a line has two.
const questions = async (page, width) => {
  const [allow, deny] = [await boxOf(page.getByRole('button', { name: 'Allow', exact: true })), await boxOf(page.getByRole('button', { name: 'Deny', exact: true }))]
  const tall = look === 'android' ? 48 : 44
  assert.deepEqual([allow.height, deny.height, allow.y - deny.y], [tall, tall, 0])
  // The page's margin and the card's own, each side.
  assert.deepEqual([allow.x, deny.x + deny.width], [32, width - 32], 'the answers share the width of the card')
  assert.ok(Math.abs(allow.width - deny.width) <= 1 && deny.x - allow.x - allow.width === 8)
  const next = page.getByRole('button', { name: /^Keep the old Plan screen for one more release\?/ })
  assert.equal((await boxOf(next)).y - allow.y - allow.height, 16 + 12, 'the next card stands clear')
  const lines = await next.getByText(/^Keep the old Plan screen/).evaluate(n => Math.round(n.clientHeight / parseFloat(getComputedStyle(n).lineHeight)))
  assert.equal(lines, 2)
  // The age is on the title's first line, and in one column with the group's count (ov-2217).
  const list = page.getByTestId('g-page'), age = await boxOf(next.getByText('14m', { exact: true })), title = await boxOf(next.getByText(/^Keep the old Plan screen/))
  assert.ok(Math.abs(age.y + age.height / 2 - (title.y + title.height / 4)) <= 3, `the age is on the first line: ${JSON.stringify({ age, title })}`)
  const count = await boxOf(list.getByText('3', { exact: true }).first())
  assert.equal(count.x + count.width, age.x + age.width, 'the count is over the ages')
}

// Width, height, the navigation's width, the docked orchestrator's, and the list's where there are two columns (ov-2216),
// whose own checks are scripts/duo-shots.mjs's. 669 x 951 is iPhone Duo open (test/layout.test.mjs), with the tabs at the foot under both.
const SIZES = [[390, 844, 0, null], [669, 951, 0, null, 300], [744, 1133, 72, null, 320], [1024, 1366, 72, 360], [1280, 800, 232, 456]]
const sizes = async colorScheme => {
  for (const [width, height, side, dock, list] of SIZES) {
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
      if (list) {
        assert.deepEqual([now.page, now.pane], [{ left: side, width: width - side }, { left: side + list, width: width - side - list }])
        assert.equal(await page.getByTestId('nav-orchestrator').count(), 0)
        assert.equal(await cut(page), false, "the navigation's words are cut off")
        assert.deepEqual(await heads(page), { middle: 32, level: true }, "the list's title and the orchestrator's are level")
        await page.screenshot({ path: join(out, `native-${width}-needs-${colorScheme}.png`) })
        await page.getByTestId('nav-Board').tap()
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(out, `native-${width}-board-${colorScheme}.png`) })
        await page.getByText('Native app: the session key in the Keystore').first().tap()
        await page.getByTestId('ticket-tab-activity').waitFor()
        assert.equal((await frame(page)).pane, null, 'the ticket is where the pane was')
        assert.ok(await page.getByTestId('board-list').isVisible(), 'and the Board beside it')
      } else if (dock === null) {
        assert.deepEqual(now, { page: { left: 0, width }, pane: null, sideways: false })
        assert.ok(nav.y > height - 80, `the tabs are at the foot: ${JSON.stringify(nav)}`)
        await questions(page, width)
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
        await landings(page, width, height, colorScheme)
      } else {
        assert.deepEqual([now.page, now.pane], [{ left: side, width: width - side - dock }, { left: width - dock, width: dock }])
        assert.equal(await page.getByTestId('nav-orchestrator').count(), 0)
        // From 1280 px each item is a row as wide as the sidebar; on the rail, a square with its words whole.
        if (side === 0) assert.ok(nav.y > height - 80, `the tabs are at the foot: ${JSON.stringify(nav)}`)
        else assert.ok(side === 232 ? nav.width > 200 && nav.height === 44 : nav.width < 72, `Needs you's item: ${JSON.stringify(nav)}`)
        assert.equal(await cut(page), false, "the navigation's words are cut off")
        assert.deepEqual(await heads(page), { middle: 32, level: true }, "the page's title and the orchestrator's are level")
        await page.screenshot({ path: join(out, `native-${width}-needs-${colorScheme}.png`) })
        await page.getByTestId('nav-Board').tap()
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(out, `native-${width}-board-${colorScheme}.png`) })
        await page.getByText('Native app: the session key in the Keystore').first().tap()
        await page.getByTestId('ticket-tab-activity').waitFor()
        assert.equal((await frame(page)).pane.width, dock, 'the pane stays beside the ticket')
        await landings(page, width, height, colorScheme)
        assert.equal((await frame(page)).pane.width, dock, 'the pane stays beside Landings')
      }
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
  for (const [width, height, , dock] of SIZES) {
    await test(`a ticket's page, ${width} x ${height}, ${colorScheme}`, async () => {
      const { context, page, errors } = await open(width, height, colorScheme, 'ticket/t-1951')
      const tab = async name => { await page.getByTestId(`ticket-tab-${name}`).tap(); await page.waitForTimeout(400) }
      const shot = name => page.screenshot({ path: join(out, `native-${width}-ticket-${name}-${colorScheme}.png`) })
      const ticket = await ticketBox(page)
      /// Nothing of the page reaches past it: no sideways scroll, and each element inside the page's box (what a list clips, and a diff's long line, aside: ov-2194).
      const whole = async () => {
        const now = await frame(page)
        assert.equal(now.sideways, false)
        assert.equal(now.pane?.width ?? null, dock)
        const past = await page.evaluate(() => {
          const box = document.querySelector('[data-testid="g-page"]').getBoundingClientRect()
          return [...document.querySelectorAll('[data-testid="g-page"] *')].filter(n => { const r = n.getBoundingClientRect(); return r.width && r.right > box.right + 1 && !n.closest('.xterm, .review-line') }).map(n => n.outerHTML.slice(0, 120))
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
      if (dock !== null) await page.getByTestId('g-pane').getByText('On the ticket').waitFor()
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
      await page.waitForFunction(() => !document.querySelector('[data-testid="g-page"]').textContent.includes('cargo test'))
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
      const branch = page.getByTestId('g-page').getByText(`ov-1951${name}`, { exact: true })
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
/// agent, the window's one filled button, the docked orchestrator's question beside it included.
const starting = async colorScheme => {
  for (const [width, height, , dock] of SIZES.map(size => size[0] === 744 ? [768, 1024, ...size.slice(2)] : size)) {
    await test(`starting an agent, ${width} x ${height}, ${colorScheme}`, async () => {
      const { context, page, errors } = await open(width, height, colorScheme, 'ticket/t-1949?tab=terminal')
      const start = page.getByRole('button', { name: 'Start agent' })
      await start.waitFor()
      await page.waitForTimeout(300)
      const label = await boxOf(page.getByTestId('g-page').getByText('Agent', { exact: true }))
      const choice = await boxOf(page.getByRole('button', { name: 'Agent, Claude Code' }))
      const button = await boxOf(start)
      assert.ok(choice.y >= label.y + label.height && choice.height >= 44, 'the choice is under its label')
      assert.ok(button.y >= choice.y + choice.height + 12, `Start agent is on a row below: ${JSON.stringify({ button, choice })}`)
      assert.deepEqual([label.x, button.x], [choice.x, choice.x], 'they share an edge')
      assert.deepEqual(await filledIn(page), ['Start agent'], 'the one filled button in the window')
      await page.screenshot({ path: join(out, `native-${width}-ticket-start-${colorScheme}.png`) })
      // Off that tab, the docked question has it back; on a phone the ticket's own is where it is.
      await page.getByTestId('ticket-tab-brief').tap()
      await page.waitForTimeout(300)
      assert.deepEqual(await filledIn(page), dock === null ? [] : ['Allow'])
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

const onItsSide = () => test('a phone on its side has the rail, with the orchestrator in it', async () => {
  const { context, page } = await open(594, 368)
  const nav = await boxOf(page.getByTestId('nav-Home'))
  assert.ok(nav.x < 72 && nav.height >= 44 && nav.y < 120)
  await page.getByTestId('nav-orchestrator').tap()
  assert.deepEqual((await frame(page)).pane, { left: 72, width: 594 - 72 })
  await context.close()
})

const turning = () => test('turning the window keeps the conversation, what is typed and the line being read', async () => {
  // Beside the Board, where each width has the questions whole: from 1000 the pane has them as lines beside Needs you.
  const { context, page, errors } = await open(744, 1133, 'light', 'board')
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

/// The system's edges, as the phone gives them to the app.
const duo = () => test('iPhone Duo: nothing is under the system\'s column, and folding keeps the page and what is typed', async () => {
  const { context, page, errors } = await open(951, 669)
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
  /// What is drawn outside the edges, the scrims and grounds aside: words, fields and buttons.
  const under = (width, height, left, right) => page.evaluate(([from, to, foot]) => [...document.querySelectorAll('#root *, [role="dialog"] *')].flatMap(n => {
    const words = [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim()) || n.matches('textarea, input, [role="button"], [role="tab"]')
    const r = n.getBoundingClientRect()
    return words && r.width > 1 && r.height > 1 && (r.left < from - 1 || r.right > to + 1 || (n.matches('textarea') && r.bottom > foot)) ? [`${n.textContent.slice(0, 30)} ${Math.round(r.left)}-${Math.round(r.right)}`] : []
  }), [left, width - right, height - 21])
  await page.getByTestId('nav-Board').tap()
  await pane(page).fill('half a thought')
  await page.getByText('Native app: the session key in the Keystore').first().tap()
  await page.getByTestId('ticket-box').fill('to the ticket')
  await page.evaluate(() => { window.__pane = document.querySelector('[data-testid="pane-box"]') })
  // Open on its side and upright, the column on each side; folded both ways; half of the open display. The last is the list's width beside the ticket.
  for (const [name, width, height, left, right, list] of [
    ['open-side', 951, 669, 0, 84, 320], ['open', 669, 951, 0, 84, 280], ['open-left', 669, 951, 84, 0, 280], ['open-even', 669, 951, 0, 0, 300],
    ['folded', 466, 678, 0, 84, null], ['folded-side', 678, 466, 0, 84, null], ['half', 475, 669, 84, 0, null], ['open-side-again', 951, 669, 84, 0, 320],
  ]) {
    await fold(width, height, left, right)
    const now = await frame(page)
    assert.equal(now.sideways, false, name)
    assert.equal(now.pane, null, name)
    const shown = page.getByTestId('column-open').filter({ visible: true })
    assert.equal(await shown.count() ? (await boxOf(page.getByTestId('column-list').filter({ visible: true }))).width : null, list, name)
    assert.deepEqual(await under(width, height, left, right), [], `${name}: under the system's column`)
    assert.equal(await page.getByTestId('ticket-box').inputValue(), 'to the ticket', name)
    assert.equal(await pane(page).inputValue(), 'half a thought', name)
    assert.equal(await page.evaluate(() => window.__pane === document.querySelector('[data-testid="pane-box"]')), true, `${name}: the conversation was made again`)
    await page.screenshot({ path: join(out, `native-duo-${name}-light.png`) })
  }
  // Folded, the orchestrator is one tap away; opened on it, it stays, beside the list of the tab before, and folded once more it is still there.
  for (const [name, width, height, left, right] of [['folded', 466, 678, 0, 84], ['folded-side', 678, 466, 0, 84], ['half', 475, 669, 84, 0]]) {
    await fold(width, height, left, right)
    await page.getByTestId('nav-orchestrator').tap()
    await page.waitForTimeout(300)
    assert.ok(await pane(page).isVisible(), name)
    assert.deepEqual(await under(width, height, left, right), [], `${name}, the orchestrator: under the system's column`)
    await page.screenshot({ path: join(out, `native-duo-${name}-orchestrator-light.png`) })
    await fold(951, 669, 0, 84)
    assert.ok(await pane(page).isVisible() && await page.getByTestId('board-list').isVisible(), `${name}: opened, the orchestrator and the list`)
    assert.equal(await page.getByTestId('ticket-box').filter({ visible: true }).count(), 0, `${name}: opened, the ticket made way`)
    await fold(width, height, left, right)
    assert.ok(await pane(page).isVisible(), `${name}: folded again, the orchestrator is back`)
    assert.equal(await pane(page).inputValue(), 'half a thought', name)
  }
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
  // Two lines of a title, in each system's own size.
  const tall = look === 'android' ? 64 : 60
  const phone = { row: tall, id: false, tab, same: true }
  const tablet = { row: tall, id: true, tab, same: true }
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

const repairs = () => test('Landings: Retry and a repair say what came of them, and a repair asks first; the thread leads there', async () => {
  const { context, page, errors } = await open(390, 844, 'light', 'landings')
  const list = page.getByTestId('landings-list')
  await list.getByRole('button', { name: 'Retry' }).tap()
  await list.getByText('Retry: the stand-in runner took it.').waitFor()
  // The gate's and the two that wait come first.
  const more = list.getByRole('button', { name: 'More actions' })
  await more.nth(0).tap()
  await page.getByText('Nothing to repair').waitFor()
  await page.mouse.click(5, 5)
  await page.getByText('Nothing to repair').waitFor({ state: 'detached' })
  await more.nth(3).tap()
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
  await more.nth(3).tap()
  await page.getByRole('menuitem', { name: 'Close Landing' }).tap()
  assert.equal(await page.getByLabel('Why It Is Over').inputValue(), 'Landed by hand')
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(out, 'native-390-landings-question-light.png') })
  await send.tap()
  await list.getByText('Close Landing: the stand-in runner took it.').waitFor()
  // A landing far down the list, opened, is open and in view when the page is come back to.
  const row = list.getByRole('button', { name: /^Landed · ov-1915/ })
  for (let i = 0; i < 40 && !await row.count(); i++) { await list.evaluate(node => { node.scrollTop += 400 }); await page.waitForTimeout(100) }
  await row.tap()
  await page.getByTestId('nav-Board').tap()
  await page.getByTestId('nav-Landings').tap()
  await row.waitFor()
  // The jump there takes a few tries, longer on a busy host: in view, and still so once it has settled.
  for (let i = 0; i < 50; i++) { const now = await row.boundingBox(); if (now && now.y > 60 && now.y < 700) break; await page.waitForTimeout(100) }
  await page.waitForTimeout(400)
  const at = await row.boundingBox()
  assert.ok(at.y > 60 && at.y < 700, `ov-1915 is at ${at.y}`)
  assert.equal(await row.getAttribute('aria-expanded'), 'true')
  // The thread's line for a landing opens it here. The stand-in's landings are older than its thread, so they are at its top.
  await page.getByTestId('nav-orchestrator').tap()
  const line = page.getByRole('button', { name: /^ov-1939 landed on main/ })
  for (let i = 0; i < 60 && !await line.count(); i++) {
    await page.evaluate(() => { for (const n of document.querySelectorAll('[data-testid="g-pane"] *')) if (n.scrollHeight > n.clientHeight + 50 && getComputedStyle(n).overflowY !== 'visible') n.scrollTop += 600 })
    await page.waitForTimeout(100)
  }
  await line.tap()
  await list.getByRole('button', { name: /^Landed · ov-1939/, expanded: true }).waitFor()
  // Its commit's changes are on its ticket's own page.
  await list.locator('[aria-label^="Landed · ov-1939"]').locator('xpath=../..').getByText('Open changes').tap()
  await page.getByTestId('ticket-tab-activity').waitFor()
  assert.match(page.url(), /ticket\/t-1939\?tab=changes$/)
  assert.deepEqual(errors, [])
  await context.close()
})

/// The orchestrator's conversation (ov-2094): the person's words in the accent at their side, agents at work in one card, a
/// box that grows, a sent message and what became of it, and Stop and an answer, each saying what it is doing.
const conversation = async colorScheme => {
  for (const [width, height] of [[390, 844], [844, 390], [1024, 1366], [1280, 800]]) {
    await test(`the conversation, ${width} x ${height}, ${colorScheme}`, async () => {
      const { context, page, errors } = await open(width, height, colorScheme, 'needs', async page => {
        await page.route(/\.js(\?|$)/, async route => {
          const response = await route.fetch()
          const body = (await response.text())
            .replace(/async write\((\w+)\)\{/g, (head, write) => `${head}if(/^(stop|say|answer)$/.test(${write}.action)){await window.__held;if(window.__fails)throw window.__fails==='refused'?Object.assign(new Error('refused'),{code:'resource-conflict',what:'not_an_agent'}):new Error(window.__fails)}`)
            .replace(/(\w+)\.onWrite=async/g, (all, runner) => `window.__runner=${runner},${all}`)
          await route.fulfill({ response, body })
        })
      })
      if (await page.getByTestId('nav-orchestrator').count()) await page.getByTestId('nav-orchestrator').tap()
      else await page.getByTestId('nav-Board').tap()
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
      const g = page.getByTestId('g-pane')
      const inside = await boxOf(g)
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
        // A docked pane's own edge is a pixel of it.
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
      // A question is answered on its card, which then goes.
      const allow = g.getByRole('button', { name: 'Allow', exact: true })
      assert.equal((await boxOf(allow)).height, look === 'android' ? 48 : 44, "the system's button")
      await hold()
      await allow.tap()
      await go()
      await allow.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
      await context.close()
    })
  }
}

// Side by side: each has its own browser context.
await Promise.all([conversation('light'), conversation('dark'), sizes('light'), sizes('dark'), ticketPages('light'), ticketPages('dark'), longBranch('light'), longBranch('dark'), notStopped('light'), notStopped('dark'), starting('light'), starting('dark'), onItsSide(), turning(), duo(), board(), repairs(), noAgent(), menus()])
await browser.close()
server.close()
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1) }
console.log('shell-shots: passed')
