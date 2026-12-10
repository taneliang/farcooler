#!/usr/bin/env node
// The Glacier client's performance budget, in headless Chrome (ov-1754).
//
//   node test/browser/budget-check.mjs [--client glacier|today [--wasm DIR]] [--board FILE] [--rows FILE]
//                                      [--variant context|all|cv] [--out FILE] [--soak SECONDS]
//
// Over a 1,560-ticket board (1,500 of them Done) and a 10,000-row
// orchestrator thread (budget-fixture.mjs), it measures what budget.json
// limits and fails when a measurement passes its limit:
// - the Board and the thread: first row painted, cold and switched back to;
// - frames while sweeping the whole Done list and the whole thread, the long
//   tasks meanwhile, and how many rows are in the DOM;
// - the cost of the runner changing one ticket, and a hundred;
// - a new row at the bottom of the thread keeps it at the bottom;
// - bytes the runner sends while nothing changes;
// - the JS heap and DOM nodes with all of it open, after a GC.
//
// `--client glacier`, the default and what the landing gate runs, measures
// Glacier's skeleton (src/client/glacier) and reads no wasm. `--client today`
// measures today's Board and chat (board-screen.ts, chat.ts) and needs
// `--wasm`, a built crates/web wasm directory, for the chat; it fails
// on today's client, which is the point (ov-1754's report). `--board` and
// `--rows` take a real runner's output (glacier_wire_probe --write-board,
// --write-rows). `--variant` swaps Glacier's Board for an alternative the
// report compares (budget-glacier.tsx). `--soak N` keeps the page open N
// seconds, polling as the client does, and reports the heap each minute.

import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

import * as make from './budget-fixture.mjs'
import { styles } from '../../scripts/styles.mjs'

const args = process.argv.slice(2)
const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
const client = flag('--client') ?? 'glacier'
if (!['glacier', 'today'].includes(client)) throw new Error('--client is glacier or today')
const soak = Number(flag('--soak') ?? 0)
const variant = flag('--variant')
const budget = JSON.parse(readFileSync(new URL('./budget.json', import.meta.url), 'utf8'))
const began = Date.now()

// The inputs.
const boardJson = flag('--board') ? JSON.parse(readFileSync(flag('--board'), 'utf8')) : make.board()
const rowsJson = flag('--rows') ? JSON.parse(readFileSync(flag('--rows'), 'utf8')) : make.rows(10_000)
const fixture = {
  now: Math.max(...boardJson.tasks.map(t => t.status_since ?? 0)),
  groups: make.groups(),
  tickets: make.tickets(boardJson),
  rows: make.threadRows(rowsJson, 'seat'),
  ...(client === 'today' ? { board: boardJson, agentRows: rowsJson } : {}),
}
const done = boardJson.tasks.filter(t => t.status === 'done' || t.status === 'cancelled').length
console.log(`budget: ${client}${variant ? ` (${variant})` : ''}, ${boardJson.tasks.length} tickets (${done} done), ${rowsJson.length} thread rows`)

// The page.
const wasmDir = client === 'today' ? flag('--wasm') : null
if (client === 'today' && !wasmDir) throw new Error('--client today needs --wasm DIR, the built crates/web wasm directory')
const bundle = await build({
  entryPoints: [client === 'today' ? 'test/browser/budget-today.ts' : 'test/browser/budget-glacier.tsx'],
  bundle: true, format: 'esm', target: 'es2022', write: false, jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, minify: true,
  ...(client === 'today' ? { alias: { 'fc-web': resolve(wasmDir, 'farcooler_web.js') } } : {}),
})
const css = client === 'today'
  ? styles().toString()
  : readFileSync('src/client/tokens.css', 'utf8') + readFileSync('src/client/glacier/glacier.css', 'utf8')
const layout = `html, body { margin: 0; height: 100%; overflow: hidden; background: var(--bg); }
main.budget { display: grid; grid-template-columns: minmax(0, 1fr) 456px; height: 100vh; }
#board, #thread { height: 100vh; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
#board > *, #thread > * { flex: 1; min-height: 0; }
#thread .terminal-host { display: flex; flex-direction: column; height: 100%; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Budget</title>
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/layout.css"><script type="module" src="/app.js"></script></head>
<body><div id="root" hidden></div><main class="budget"><section id="board" class="board"></section><section id="thread"></section></main></body></html>`
const files = {
  '/': [html, 'text/html'],
  '/app.js': [bundle.outputFiles[0].text, 'text/javascript'],
  '/app.css': [css, 'text/css'],
  '/layout.css': [layout, 'text/css'],
  '/fixture.json': [JSON.stringify(fixture), 'application/json'],
  ...(wasmDir ? { '/farcooler_web.wasm': [readFileSync(join(wasmDir, 'farcooler_web.wasm')), 'application/wasm'] } : {}),
}
// The shell's own policy (src/headers.ts), Trusted Types included.
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; require-trusted-types-for 'script'; trusted-types fc"
const server = createServer((req, res) => {
  const hit = files[new URL(req.url, 'http://budget').pathname]
  if (!hit) return void res.writeHead(404).end()
  res.writeHead(200, { 'content-type': hit[1], 'content-security-policy': csp }).end(hit[0])
}).listen(0, '127.0.0.1')
await new Promise(ready => server.once('listening', ready))

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.error(`CSP ${e.effectiveDirective}`)))
await page.goto(`http://127.0.0.1:${server.address().port}/${variant ? `?variant=${variant}` : ''}`)
await page.waitForFunction(() => window.__budget?.ready, null, { timeout: 60_000 })
const cdp = await page.context().newCDPSession(page)
await cdp.send('Performance.enable')
const memory = async () => {
  await cdp.send('HeapProfiler.collectGarbage')
  const { metrics } = await cdp.send('Performance.getMetrics')
  const get = name => metrics.find(m => m.name === name)?.value ?? 0
  return { heapMB: Math.round(get('JSHeapUsedSize') / 1e5) / 10, domNodes: get('Nodes') }
}
const evaluate = (fn, ...rest) => page.evaluate(([name, more]) => window.__budget[name](...more), [fn, rest])
/// The page's main thread's CPU time, in ms: what a busy machine doesn't
/// inflate, unlike the wall clock.
const threadMs = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'ThreadTime').value * 1000
/// A measurement, with the main thread's CPU time it took.
const run = async (fn, ...rest) => {
  const before = await threadMs()
  const result = await evaluate(fn, ...rest)
  const cpuMs = Math.round(((await threadMs()) - before) * 10) / 10
  return typeof result === 'object' && result !== null ? { ...result, cpuMs } : result
}

// The measurements. A timing can only be made worse by the machine (a
// landing gate shares it with builds), never better, so a timing over its
// limit is taken again, up to three times in all, and the best one counts.
// A real regression, such as every row in the DOM, misses all three.
const TRIES = 3
async function best(measure, within, score) {
  let kept = null
  for (let i = 0; i < TRIES; i++) {
    const got = await measure()
    if (!kept || score(got) < score(kept)) kept = got
    if (within(kept)) return { ...kept, tries: i + 1 }
  }
  return { ...kept, tries: TRIES }
}
const swept = which => best(async () => {
  const r = await run('sweep', which)
  return { ...r, frameCpuMs: Math.round((r.cpuMs / r.frames.n) * 10) / 10 }
}, r => r.frameCpuMs <= budget[which].frameCpuMs && r.longTasks <= budget[which].longTasks && r.longestTask <= budget[which].longestTaskMs,
r => r.longestTask * 1e4 + r.frameCpuMs)

const results = { client, variant: variant ?? 'selectors', tickets: boardJson.tasks.length, done, threadRows: rowsJson.length }
results.board = { first: await run('firstRow', 'board') }
results.board.warm = await best(() => run('switchBack', 'board'), r => r.ms <= budget.board.firstRowWarmMs, r => r.ms)
results.board.domRowsAtRest = await run('rows', 'board')
results.board.sweep = await swept('board')
results.update = {
  one: await best(() => run('edit', 1), r => r.cpuMs <= budget.update.oneTicketCpuMs && r.ms <= budget.update.oneTicketToFrameMs, r => r.cpuMs),
  hundred: await best(() => run('edit', 100), r => r.cpuMs <= budget.update.hundredTicketsCpuMs, r => r.cpuMs),
}
results.thread = { first: await run('firstRow', 'thread') }
const paged = await run('loadThread')
results.thread.pageIn = { ...paged, cpuMsPer1000: Math.round((paged.cpuMs / Math.max(1, paged.rows)) * 1000) }
results.thread.sweep = await swept('thread')
results.thread.append = client === 'glacier' ? await run('append') : null
const idleMs = client === 'glacier' ? 5000 : 15_000
const idle = await run('idle', idleMs)
results.idle = { ...idle, bytesPerMinute: Math.round((idle.bytes * 60_000) / idleMs) }
results.memory = await memory()
if (client === 'glacier') results.churn = await run('churn', 50)

// J / K through rows that aren't drawn: End from the top reaches the last
// ticket, and the list names it.
if (client === 'glacier') {
  await page.focus('#board .v-list')
  await page.keyboard.press('Home')
  await page.keyboard.press('End')
  await page.keyboard.press('k')
  results.keyboard = await page.evaluate(() => {
    const list = document.querySelector('#board .v-list')
    const id = list.getAttribute('aria-activedescendant')
    const row = id && document.getElementById(id)
    return { active: id, drawn: !!row, visible: !!row && row.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1 }
  })
  // A ticket pushed in above it: the keyboard's row stays on its ticket.
  const activeTicket = () => page.evaluate(() => {
    const id = document.querySelector('#board .v-list').getAttribute('aria-activedescendant')
    return (id && document.getElementById(id)?.querySelector('[data-ticket]')?.dataset.ticket) || null
  })
  const before = await activeTicket()
  await page.evaluate(() => { window.__insertTop() })
  for (let i = 0; i < 2; i++) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0))))
  results.keyboard.kept = { before, after: await activeTicket() }
}

if (soak > 0) {
  results.soak = []
  const start = Date.now()
  results.soak.push({ s: 0, ...(await memory()) })
  while (Date.now() - start < soak * 1000) {
    await page.waitForTimeout(Math.min(60_000, soak * 1000 - (Date.now() - start)))
    // The runner changes a ticket each minute, as a working board does.
    await run('edit', 1)
    results.soak.push({ s: Math.round((Date.now() - start) / 1000), ...(await memory()), bytes: await run('bytes') })
    console.log(`soak ${results.soak.at(-1).s} s: ${results.soak.at(-1).heapMB} MB, ${results.soak.at(-1).domNodes} nodes`)
  }
}
await browser.close()
server.close()

// Against the budget.
const failures = []
const check = (what, value, limit, ok = value <= limit) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${value} (budget ${limit})`)
  if (!ok) failures.push(what)
}
/// A wall-clock number a busy machine moves: reported against its budget,
/// never failed on (its CPU-time twin is the gate).
const note = (what, value, limit) => console.log(`${value <= limit ? 'ok  ' : 'over'} ${what}: ${value} (budget ${limit}; wall clock, reported)`)
for (const which of ['board', 'thread']) {
  const b = budget[which]
  const r = results[which]
  // Cold happens once per page, so it can't be taken again as the others
  // are: its main-thread CPU is the gate, its wall clock is reported (ov-1785).
  check(`${which}: first row, cold (main-thread CPU ms)`, r.first.cpuMs, b.firstRowColdMs)
  note(`${which}: first row, cold (ms)`, r.first.ms, b.firstRowColdMs)
  if (r.warm) check(`${which}: first row, switched back (ms)`, r.warm.ms, b.firstRowWarmMs)
  check(`${which}: main-thread CPU per frame while sweeping (ms)`, r.sweep.frameCpuMs, b.frameCpuMs)
  note(`${which}: sweep frames p95 (ms)`, r.sweep.frames.p95, b.framesP95Ms)
  note(`${which}: sweep frames dropped (%)`, r.sweep.droppedPct, b.droppedFramesPct)
  check(`${which}: long tasks while sweeping`, r.sweep.longTasks, b.longTasks)
  check(`${which}: longest task while sweeping (ms)`, r.sweep.longestTask, b.longestTaskMs)
  check(`${which}: rows in the DOM`, Math.max(r.sweep.domRows, r.domRowsAtRest ?? 0), b.domRowsMax)
}
check('thread: paging in history (CPU ms per 1,000 rows)', results.thread.pageIn.cpuMsPer1000, budget.thread.pageInCpuMsPer1000Rows)
if (results.thread.append) check('thread: a new row keeps it at the bottom', results.thread.append.atBottom, true, results.thread.append.atBottom)
check('update: one ticket (main-thread CPU ms)', results.update.one.cpuMs, budget.update.oneTicketCpuMs)
note('update: one ticket, message to DOM (ms)', results.update.one.workMs, budget.update.oneTicketWorkMs)
check('update: one ticket, message to painted frame (ms)', results.update.one.ms, budget.update.oneTicketToFrameMs)
check('update: one ticket (DOM nodes added, removed or changed)', results.update.one.mutations, budget.update.oneTicketMutationsMax)
check('update: a hundred tickets (main-thread CPU ms)', results.update.hundred.cpuMs, budget.update.hundredTicketsCpuMs)
check('idle: bytes per minute', results.idle.bytesPerMinute, budget.idleBytesPerMinute)
check('memory: JS heap after GC (MB)', results.memory.heapMB, budget.memory.heapMB)
check('memory: DOM nodes', results.memory.domNodes, budget.memory.domNodes)
if (results.keyboard) check('keyboard: End then K reaches an undrawn row and draws it', results.keyboard.drawn && results.keyboard.visible, true, results.keyboard.drawn && results.keyboard.visible)
if (results.keyboard) {
  const { before, after } = results.keyboard.kept
  check(`keyboard: a ticket pushed in above keeps the row on its ticket (${before} -> ${after})`, after === before && before !== null, true, after === before && before !== null)
}
if (results.soak?.length > 1) {
  const growth = Math.round((results.soak.at(-1).heapMB - results.soak[0].heapMB) * 10) / 10
  check(`memory: heap growth over ${soak} s (MB, budget per 30 min)`, growth, budget.memory.growthMBPer30Min)
}
check('no page errors or CSP violations', errors.length, 0)
for (const error of errors.slice(0, 5)) console.log(`     ${error}`)
results.seconds = Math.round((Date.now() - began) / 1000)
results.failures = failures
if (flag('--out')) writeFileSync(flag('--out'), JSON.stringify(results, null, 2))
console.log(`budget: ${failures.length ? `${failures.length} over budget` : 'within budget'} in ${results.seconds} s`)
process.exit(failures.length ? 1 : 0)
