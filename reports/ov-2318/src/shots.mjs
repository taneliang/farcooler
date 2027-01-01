#!/usr/bin/env node
// The pictures of this report and what is in view in each (facts.json), now and proposed, by one rule for both.
//
//   node reports/ov-2318/src/shots.mjs NOW OUT [--only REGEX]      NOW is now-build.mjs's export
//
// In view is what a person can see without pressing or scrolling: a word half or more in the window and under nothing else.
// - a fact is one thing said of a ticket, question, landing, agent or workspace. "ov-1951 · Claude · Opus" is three. The
//   names of controls, groups and columns are not facts (WORDS), nor is a status dot, which both have.
// - a row is a line of a list, and opens something.
// - an action is anything else that can be pressed.
// The chat's own column from 1440 is ov-2273's, planned before this report, so it is counted by itself: `chatColumn` is what
// it holds, and the other numbers of that picture leave it out.
//
// It also opens a row at every size and fails if any row is then in another place.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

const web = resolve(import.meta.dirname, '../../../services/web')
const { chromium } = createRequire(join(web, 'package.json'))('playwright-core')
const now = resolve(process.argv[2]), out = resolve(process.argv[3]), only = new RegExp(process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '')
mkdirSync(out, { recursive: true })
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' }
const serve = find => new Promise(done => { const server = createServer((req, res) => { const path = find(new URL(req.url, 'http://x').pathname); res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path)) }).listen(0, '127.0.0.1', () => done(server)) })
const servers = [await serve(path => { const file = join(now, path); return file.startsWith(now) && extname(file) && existsSync(file) ? file : join(now, 'index.html') }),
  await serve(path => path === '/sprite.svg' ? join(web, 'src/client/icons/sprite.svg') : join(import.meta.dirname, path.slice(1) || 'proposed.html'))]
const [app, drawn] = servers.map(server => `http://127.0.0.1:${server.address().port}`)

const SIZES = {
  'mac-1280': { on: 'mac', width: 1280, height: 800 }, 'mac-1280-dark': { on: 'mac', width: 1280, height: 800, dark: true }, 'mac-1728': { on: 'mac', width: 1728, height: 1050 },
  'ipad-13': { on: 'pad', width: 1376, height: 1032, insets: { top: 24, bottom: 20 } },
  'duo-open': { on: 'duo', width: 951, height: 669, insets: { right: 84, bottom: 21 }, fold: { x: 455.5, y: 0, width: 40, height: 669, active: false } },
}
const AT = { needs: 'needs', board: 'board', landings: 'landings', ticket: 'board', chat: 'orchestrator' }
const MORE = [['needs', 'several'], ['needs', 'closed'], ['board', 'hover'], ['board', 'sorted']]
const shots = [
  ...Object.keys(SIZES).flatMap(size => Object.keys(AT).flatMap(at => ['now', 'proposed'].map(which => ({ size, at, which })))),
  ...MORE.map(([at, state]) => ({ size: 'mac-1280', at, which: 'proposed', state })),
].map(shot => ({ ...shot, name: [shot.size, shot.at, shot.which, shot.state].filter(Boolean).join('-') })).filter(({ name }) => only.test(name))

const count = column => {
  const WORDS = new Set(['Active', 'Backlog', 'Done', 'Ask', 'Search', 'Needs you', 'Board', 'Landings', 'Home', 'Chat', 'In progress', 'Up next', 'Landed today', 'Yours', 'Everyone else', 'Waiting to land', 'Failed', 'Today', 'Yesterday', 'Earlier', 'In the gate', 'Ticket', 'Title',
    'Now', 'Agent', 'Since', 'Question', 'About', 'Asked by', 'State', 'Reviews', 'Commit', 'When', 'Activity', 'Terminal', 'Brief', 'Other workspaces', 'Orchestrator', 'Nothing opened', 'Choose a ticket in the list.', 'Choose a landing in the list.', 'On the ticket', 'Waiting on you', 'Read', 'Edited', 'Ran'])
  const rows = new Set(), actions = new Set()
  const seen = (node, box) => {
    if (box.width < 2 || box.height < 2) return false
    const x = box.left + Math.min(box.width / 2, 20), y = box.top + box.height / 2
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false
    const top = document.elementFromPoint(x, y)
    return !!top && (top === node || node.contains(top) || top.contains(node))
  }
  for (const node of document.querySelectorAll('[role=button],[role=tab],[role=link],[role=row],button,input,textarea,a')) {
    if (!!node.closest('[data-chat-column]') !== column || !seen(node, node.getBoundingClientRect())) continue
    const id = node.dataset.testid ?? ''
    const inList = node.closest('[data-testid=column-list],[data-testid=pane-thread]') && !/^(tab|strip|pane)-/.test(id) && !node.closest('[data-testid=strip]') && node.getBoundingClientRect().width > 250 && !/INPUT|TEXTAREA/.test(node.tagName)
    const step = node.getAttribute('aria-expanded') !== null
    ;(node.getAttribute('role') === 'row' || inList || step ? rows : actions).add(node)
  }
  for (const node of [...actions]) if ([...actions].some(other => other !== node && node.contains(other))) actions.delete(node)
  // A sentence with a word in bold or code is one thing said: its pieces are joined by the nearest block.
  const blocks = new Map(), walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const node = walk.currentNode
    if (!node.textContent.trim() || node.parentElement.closest('style,script,[hidden],.tip') || !!node.parentElement.closest('[data-chat-column]') !== column) continue
    const range = document.createRange(); range.selectNodeContents(node)
    if (!seen(node.parentElement, range.getBoundingClientRect())) continue
    let block = node.parentElement
    while (getComputedStyle(block).display === 'inline') block = block.parentElement
    blocks.set(block, (blocks.get(block) ?? '') + node.textContent)
  }
  const facts = []
  for (const [block, words] of blocks) {
    const held = block.closest('[role=button],[role=tab],[role=link],button')
    for (const part of words.replaceAll('\u00a0', ' ').trim().split(' · ')) if (/[\p{L}\d]/u.test(part) && !WORDS.has(part.trim()) && !(held && actions.has(held) && !held.closest('.space,.strip,[data-testid=strip]') && !/^[\d+−]/.test(part))) facts.push(part)
  }
  return { facts: facts.length, rows: rows.size, actions: actions.size, said: facts, pressed: [...actions].map(n => n.getAttribute('aria-label') || n.textContent || n.placeholder || n.dataset.testid) }
}

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
const all = {}, wrong = [], clock = new Date(); clock.setHours(17, 30, 0, 0)
async function take({ name, size, at, which, state }) {
  const { on, width, height, insets, fold, dark } = SIZES[size], touch = on !== 'mac'
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? 'dark' : 'light', hasTouch: touch, isMobile: touch, deviceScaleFactor: 1.5 })
  try {
    const page = await context.newPage()
    page.on('pageerror', error => wrong.push(`${name}: ${error.message}`))
    await page.clock.install({ time: clock })
    if (which === 'proposed') {
      await page.goto(`${drawn}/proposed.html?on=${on}&at=${at}${dark ? '&dark' : ''}${state ? `&state=${state}` : ''}`)
      await page.waitForFunction(() => document.title === 'ready', null, { timeout: 20_000 })
    } else {
      await page.addInitScript(([look, fold]) => { localStorage.setItem('fc.look', look); if (fold) localStorage.setItem('fc.fold', fold) }, [touch ? 'ios' : 'mac', fold && JSON.stringify(fold)])
      if (insets) await (await context.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0, ...insets } })
      await page.goto(`${app}/${AT[at]}`)
      await page.getByTestId('nav-Needs').waitFor({ state: 'attached', timeout: 30_000 })
      if (at === 'ticket') await page.getByTestId('ticket:t-1951').click()
      await page.waitForTimeout(1800)
    }
    all[name] = await page.evaluate(count, false)
    if (await page.locator('[data-chat-column]').count()) all[name].chatColumn = await page.evaluate(count, true)
    await page.screenshot({ path: join(out, `${name}.png`) })
  } catch (error) { wrong.push(`${name}: ${error.message.split('\n')[0]}`) } finally { await context.close() }
}
const queue = [...shots]
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await take(queue.shift()) }))
/// Where each row is, in the table and then beside what was opened from it.
const placed = async (size, at, state) => {
  const { on, width, height } = SIZES[size], page = await browser.newPage({ viewport: { width, height } })
  await page.clock.install({ time: clock })
  await page.goto(`${drawn}/proposed.html?on=${on}&at=${at}${state ? `&state=${state}` : ''}`)
  await page.waitForFunction(() => document.title === 'ready', null, { timeout: 20_000 })
  const rows = await page.evaluate(() => [...document.querySelectorAll('.list .row')].map(row => { const { top, height } = row.getBoundingClientRect(); return `${row.dataset.id} ${top} ${height}` }))
  await page.close()
  return rows
}
const opened = [[['board'], ['ticket']], [['needs', 'closed'], ['needs']]], light = Object.keys(SIZES).filter(size => !SIZES[size].dark)
await Promise.all(light.map(async size => { for (const [table, beside] of opened) {
  const before = await placed(size, ...table), after = await placed(size, ...beside), moved = before.filter((row, i) => row !== after[i])
  console.log(`${size} ${table[0]}: ${before.length} rows, ${moved.length} moved when one is opened`)
  if (!before.length || before.length !== after.length || moved.length) wrong.push(`${size} ${table[0]}: ${moved.length} rows moved: ${moved[0]}`)
} }))
await browser.close()
for (const server of servers) server.close()
writeFileSync(join(out, 'facts.json'), JSON.stringify(Object.fromEntries(shots.map(({ name }) => [name, all[name]])), null, 1))
for (const { name } of shots) console.log(name.padEnd(34), all[name] && [all[name].facts, all[name].rows, all[name].actions].map(n => String(n).padStart(4)).join(''), all[name]?.chatColumn ? `chat column ${[all[name].chatColumn.facts, all[name].chatColumn.rows, all[name].chatColumn.actions].join(' ')}` : '')
if (wrong.length) { console.error(wrong.join('\n')); process.exitCode = 1 }
