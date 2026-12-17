#!/usr/bin/env node
// The Glacier client's performance budget, in headless Chrome (ov-1754).
//
//   node test/browser/budget-check.mjs [--client glacier|today [--wasm DIR]] [--board FILE] [--rows FILE] [--markdown]
//                                      [--variant context|all|cv] [--out FILE] [--soak SECONDS]
//                                      [--runs N] [--slow-thread MS] [--slow-board FACTOR] [--counts]
//
// Over a 1,560-ticket board (1,500 of them Done) and a 10,000-row
// orchestrator thread (budget-fixture.mjs), it measures what budget.json
// limits and fails when a measurement passes its limit:
// - the Board and the thread: first row painted, cold and switched back to
//   (the thread in the pane already on the page, whose mount is its own line);
// - frames while sweeping the whole Done list and the whole thread, the long
//   tasks meanwhile, and how many rows are in the DOM;
// - the cost of the runner changing one ticket, and a hundred;
// - a new row at the bottom of the thread keeps it at the bottom;
// - bytes the runner sends while nothing changes;
// - the JS heap and DOM nodes with all of it open, after a GC;
// - the layouts the Board's script forces before its first row paints, cold
//   and switched back (ov-1834), in a fresh page of their own, traced.
//
// `--counts` is what the landing gate runs (ov-1773): one fresh page, and
// only what a busy machine can't move fails it: rows in the DOM, DOM nodes a
// one-ticket change touches, bytes while idle, heap and DOM nodes, the
// keyboard, the bottom of the thread, the Board's forced layouts, page errors. Its timings are printed,
// never judged. The gate's Mac runs at loads of 30 to 66, where a timing
// measures the queue: four landings unrelated to speed failed on them.
//
// Without `--counts` (the Perf workflow, on main and nightly on a quiet CI
// runner), every timing is taken in `--runs` fresh pages (5, the least it
// takes) and judged on its median against budget.json, and each median is
// recorded (perf.mjs) for perf-compare.mjs to judge against its stored
// baseline in perf-baseline.json. A busy machine stretches the wall clock
// but not the main thread's CPU time, so each wall-clock timing has a
// CPU-time twin; the wall clock is only reported while the machine is busy.
// `--slow-thread MS` burns MS of main-thread time in the task that draws the
// thread's first rows. `--slow-board FACTOR` makes the Board's first render
// FACTOR times as long, the regression the Perf workflow must report.
//
// Without `--counts`, each run also times a reference on the same machine
// (ov-1841): the Board's first row, cold, as the Board was at the commit
// perf-baseline.json's `_runner` pins (050df7893), the code its 16.6 ms
// baseline was measured on. That tree is read from git, built here and shown
// in a fresh page of its own before each run's page, and its median is
// recorded as the runner's speed. GitHub's runners differ in speed by far more
// than a 15% band (ov-1834), so perf-compare.mjs judges every timing against
// its baseline scaled by it, unless perf-baseline.json says why not (ov-1842).
// `--no-reference` skips it. The reference's page then goes through the same
// steps as the measured page as far as the thread's sweep, and its CPU timings
// are recorded as twins of the checks of the same name: a short-burst check
// marked `"scaled": "own"` is judged against its twin instead (ov-1842). The
// one-ticket change's message to DOM, a wall clock, is timed again in a fresh
// page as cold as the first when the OS demonstrably held the main thread up.
//
// `--client glacier`, the default and what CI runs, measures
// Glacier's skeleton (src/client/glacier) and reads no wasm. `--client today`
// measures today's Board and chat (board-screen.ts, chat.ts) and needs
// `--wasm`, a built crates/web wasm directory, for the chat; it fails
// on today's client, which is the point (ov-1754's report). `--board` and
// `--rows` take a real runner's output (glacier_wire_probe --write-board,
// --write-rows). `--variant` swaps Glacier's Board for an alternative the
// report compares (budget-glacier.tsx). `--soak N` keeps the page open N
// seconds, polling as the client does, and reports the heap each minute.

import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

import * as make from './budget-fixture.mjs'
import { record } from './perf.mjs'
import { ownCheck } from './perf-compare.mjs'
import { styles } from '../../scripts/styles.mjs'

const args = process.argv.slice(2)
const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
const client = flag('--client') ?? 'glacier'
if (!['glacier', 'today'].includes(client)) throw new Error('--client is glacier or today')
const soak = Number(flag('--soak') ?? 0)
const variant = flag('--variant')
const countsOnly = args.includes('--counts')
const RUNS = Number(flag('--runs') ?? (countsOnly ? 1 : 5))
if (!countsOnly && !(RUNS >= 5)) throw new Error('--runs is 5 or more: a median of fewer is one bad run away from a flake')
const slowThread = Number(flag('--slow-thread') ?? 0)
if (slowThread && client !== 'glacier') throw new Error('--slow-thread is for --client glacier')
const slowBoard = Number(flag('--slow-board') ?? 1)
if (slowBoard !== 1 && (client !== 'glacier' || !(slowBoard > 1))) throw new Error('--slow-board takes a factor over 1, for --client glacier')
const budget = JSON.parse(readFileSync(new URL('./budget.json', import.meta.url), 'utf8'))
/// The runner's reference (ov-1841): only where timings are judged against perf-baseline.json.
const runnerRef = client === 'glacier' && !countsOnly && !args.includes('--no-reference')
  ? JSON.parse(readFileSync(new URL('./perf-baseline.json', import.meta.url), 'utf8'))._runner : null
const began = Date.now()
/// How many times a one-ticket change the OS held up is timed again (ov-1842).
const RETIMES = 4

// The inputs.
const boardJson = flag('--board') ? JSON.parse(readFileSync(flag('--board'), 'utf8')) : make.board()
const rowsJson = flag('--rows') ? JSON.parse(readFileSync(flag('--rows'), 'utf8')) : make.rows(10_000)
const fixture = {
  now: Math.max(...boardJson.tasks.map(t => t.status_since ?? 0)),
  groups: make.groups(),
  tickets: make.tickets(boardJson),
  rows: make.threadRows(rowsJson, 'seat', args.includes('--markdown')),
  ...(client === 'today' ? { board: boardJson, agentRows: rowsJson } : {}),
}
const done = boardJson.tasks.filter(t => t.status === 'done' || t.status === 'cancelled').length
console.log(`budget: ${client}${variant ? ` (${variant})` : ''}, ${boardJson.tasks.length} tickets (${done} done), ${rowsJson.length} thread rows`)

// The page.
const wasmDir = client === 'today' ? flag('--wasm') : null
if (client === 'today' && !wasmDir) throw new Error('--client today needs --wasm DIR, the built crates/web wasm directory')
const bundle = await build({
  entryPoints: [client === 'today' ? 'test/browser/budget-today.ts' : 'test/browser/budget-glacier.tsx'],
  // The reference's tree, outside this one, finds the same packages here.
  nodePaths: [resolve('node_modules')],
  bundle: true, format: 'esm', target: 'es2022', write: false, jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, minify: true,
  ...(client === 'today' ? { alias: { 'fc-web': resolve(wasmDir, 'farcooler_web.js') } } : {}),
})
const glacierCss = root => ['src/client/tokens.css', 'src/client/components.css', 'src/client/glacier/glacier.css', 'src/client/glacier/pane.css']
  .map(file => readFileSync(join(root, file), 'utf8')).join('\n')
const css = client === 'today' ? styles().toString() : glacierCss('.')
const layout = `html, body { margin: 0; height: 100%; overflow: hidden; background: var(--bg); }
main.budget { display: grid; grid-template-columns: minmax(0, 1fr) 456px; height: 100vh; }
#board, #thread { height: 100vh; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
#board > *, #thread > * { flex: 1; min-height: 0; }
#thread .terminal-host { display: flex; flex-direction: column; height: 100%; }
.g-orch-host { display: flex; flex-direction: column; height: 100%; }`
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
async function serve(served) {
  const server = createServer((req, res) => {
    const hit = served[new URL(req.url, 'http://budget').pathname]
    if (!hit) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-type': hit[1], 'content-security-policy': csp }).end(hit[0])
  }).listen(0, '127.0.0.1')
  await new Promise(ready => server.once('listening', ready))
  return server
}
const server = await serve(files)

/// The reference's page (ov-1841): the pinned commit's own budget page, built from its tree as that commit built it, on
/// the same fixture (budget-fixture.mjs and the page's layout are unchanged since). It never takes --slow-board.
let refServer = null
if (runnerRef) {
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const dir = mkdtempSync(join(tmpdir(), 'perf-reference-'))
  try {
    const tree = execFileSync('git', ['-C', top, 'archive', runnerRef.commit, 'services/web/src', 'services/web/test/browser', 'services/web/tsconfig.json'], { maxBuffer: 1 << 28 })
    execFileSync('tar', ['-x', '-C', dir], { input: tree })
    const web = join(dir, 'services/web')
    const refBundle = await build({
      entryPoints: [join(web, 'test/browser/budget-glacier.tsx')], nodePaths: [resolve('node_modules')],
      bundle: true, format: 'esm', target: 'es2022', write: false, jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' }, minify: true,
    })
    refServer = await serve({ ...files, '/app.js': [refBundle.outputFiles[0].text, 'text/javascript'], '/app.css': [glacierCss(web), 'text/css'] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  console.log(`budget: the runner's reference is ${runnerRef.check}, built from ${runnerRef.commit.slice(0, 9)}`)
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined })
const errors = []
const loads = []
const references = []

/// The CPU time, in ms, of each task the page's main thread ran in a trace:
/// the renderer's main thread that ran the most.
const TASKS = new Set(['ThreadControllerImpl::RunTask', 'RunTask'])
function mainThreadTasks(trace) {
  const events = trace.traceEvents ?? trace
  const mains = new Set(events.filter(e => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map(e => `${e.pid}:${e.tid}`))
  const byThread = new Map()
  for (const e of events) {
    if (e.ph !== 'X' || !TASKS.has(e.name) || e.tdur === undefined || !mains.has(`${e.pid}:${e.tid}`)) continue
    const key = `${e.pid}:${e.tid}`
    if (!byThread.has(key)) byThread.set(key, [])
    byThread.get(key).push(e.tdur / 1000)
  }
  const sum = list => list.reduce((a, b) => a + b, 0)
  return [...byThread.values()].sort((a, b) => sum(b) - sum(a))[0] ?? []
}

/// The page, with the board variant and the slowdowns asked for.
function pageUrl() {
  const query = new URLSearchParams({
    ...(variant ? { variant } : {}), ...(slowThread ? { slowThread: String(slowThread) } : {}), ...(slowBoard !== 1 ? { slowBoard: String(slowBoard) } : {}),
  })
  return `http://127.0.0.1:${server.address().port}/${query.size ? `?${query}` : ''}`
}

/// A fresh page (a cold store, cold caches) at `url`, and what times it. Errors on the reference's page are named so.
async function openPage(url, label = '') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(`${label}${error.message}`))
  page.on('console', message => { if (message.type() === 'error') errors.push(`${label}${message.text()}`) })
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.error(`CSP ${e.effectiveDirective}`)))
  await page.goto(url)
  await page.waitForFunction(() => window.__budget?.ready, null, { timeout: 60_000 })
  const cdp = await context.newCDPSession(page)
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
  /// The steps before a timing leave the heap a major GC due, and on CI it landed in the one timed next: the pane's
  /// mount in 1 page in 5 (ov-1842's traces: 13.5 to 14.4 ms of CPU against 5 to 6, a mark-compact in every one), and
  /// the longest task of a sweep (5 to 11 ms against 3 to 5). So the pane's mount and each sweep pay it first, as
  /// `memory` does before it reads the heap. The first rows aren't: the first is a fresh page's, timed as its reference.
  const collected = () => cdp.send('HeapProfiler.collectGarbage')
  /// A sweep, traced: each of the main thread's tasks with the CPU time it
  /// took (a top-level task's `tdur`), the twin of the long tasks' wall clock.
  const swept = async which => {
    await collected()
    await browser.startTracing(page, { categories: ['toplevel'] })
    const r = await run('sweep', which)
    const tasks = mainThreadTasks(JSON.parse((await browser.stopTracing()).toString()))
    const long = tasks.filter(ms => ms > 50)
    return {
      ...r, frameCpuMs: Math.round((r.cpuMs / r.frames.n) * 10) / 10,
      // To 0.1 ms, as every other CPU timing: a whole ms flips a 3 ms baseline's scaled limit (ov-1842).
      longTasksCpu: long.length, longestTaskCpuMs: Math.round(Math.max(0, ...tasks) * 10) / 10,
    }
  }
  /// The Board's steps up to the runner's changes, in the order every page takes them, so that a change is timed in
  /// the same state wherever it is: the first row cold (the runner's reference, on the reference's page), switched
  /// back, the rows at rest, the sweep.
  const toUpdate = async r => {
    r.board = { first: await run('firstRow', 'board') }
    if (!label && slowBoard !== 1) {
      const burned = await page.evaluate(() => window.__slowBoardBurned ?? 0)
      if (!(burned > 0)) errors.push('--slow-board burned nothing: the page never saw the Board\'s first row')
      r.board.first.slowBurnedMs = Math.round(burned * 10) / 10
    }
    r.board.warm = await run('switchBack', 'board')
    r.board.domRowsAtRest = await run('rows', 'board')
    r.board.sweep = await swept('board')
    return r
  }
  return { context, page, run, swept, collected, memory, toUpdate }
}

/// The one-ticket change again, in a fresh page taken through the same steps first, so it is as cold as the first
/// (ov-1842): a second change in the same page reads about half the first (5.3 then 0.8 ms, 5.7 then 0.9, against a
/// 1.6 ms baseline), which would loosen the check.
async function coldChange() {
  const { context, run, toUpdate } = await openPage(pageUrl())
  await toUpdate({})
  const change = await run('edit', 1)
  await context.close()
  return change
}

/// One run: a fresh page (a cold store, cold caches), every timed
/// measurement once. The last run also takes the ones that aren't timed
/// (bytes, memory, the keyboard, the soak), which a repeat wouldn't change.
/// With `reference`, the reference's own page (ov-1841), taken through the same steps as far as the thread's sweep:
/// its Board's first row is the runner's speed, and its short tasks are the short-burst checks' own (ov-1842).
async function measureOnce(last, reference = false) {
  if (!reference) loads.push(loadavg()[0])
  const { context, page, run, swept, collected, memory, toUpdate } = reference
    ? await openPage(`http://127.0.0.1:${refServer.address().port}/`, 'reference: ')
    : await openPage(pageUrl())

  const r = await toUpdate({})
  r.update = { one: await run('edit', 1), hundred: await run('edit', 100) }
  // The one-ticket change's message to DOM is one task's wall clock, and on a shared runner the OS takes the main thread
  // away mid-task: ov-1842's traces read 6.1 ms of wall clock for 2.6 ms of CPU, nothing else run between. A wall clock
  // past all the main-thread CPU the whole change took (to its painted frame) can only be that, or the client waiting;
  // then the change is timed again, up to RETIMES times, each in a fresh page as cold as the first (`coldChange`), and
  // the first the OS left alone counts. A client that waits waits every time, and the least of them still reads it.
  // Its CPU twin and the rest are the first change's.
  r.update.retimed = []
  r.update.workMs = r.update.one.workMs
  for (let held = !reference && r.update.one.workMs > r.update.one.cpuMs; held && r.update.retimed.length < RETIMES;) {
    const again = await coldChange()
    r.update.retimed.push(again.workMs)
    held = again.workMs > again.cpuMs
    r.update.workMs = held ? Math.min(r.update.one.workMs, ...r.update.retimed) : again.workMs
  }
  // The app's frame keeps the pane on the page, and its thread opens there once the Agents list names the orchestrator.
  // So the pane's mount is a measurement of its own (ov-1824): timed with the thread's first row, the composer's 2 ms
  // read as the thread's, against a baseline taken on a thread alone.
  // The reference's tree mounted its pane with the thread's first row: it has no mountPane.
  if (client === 'glacier' && !reference) {
    await collected()
    r.pane = await run('mountPane')
  }
  r.thread = { first: await run('firstRow', 'thread') }
  const paged = await run('loadThread')
  r.thread.pageIn = { ...paged, cpuMsPer1000: Math.round((paged.cpuMs / Math.max(1, paged.rows)) * 1000) }
  r.thread.sweep = await swept('thread')
  if (!last || reference) {
    await context.close()
    return r
  }

  r.thread.append = client === 'glacier' ? await run('append') : null
  const idleMs = client === 'glacier' ? 5000 : 15_000
  const idle = await run('idle', idleMs)
  r.idle = { ...idle, bytesPerMinute: Math.round((idle.bytes * 60_000) / idleMs) }
  r.memory = await memory()
  if (client === 'glacier') r.churn = await run('churn', 50)

  // J / K through rows that aren't drawn: End from the top reaches the last
  // ticket, and the list names it.
  if (client === 'glacier') {
    await page.focus('#board .v-list')
    await page.keyboard.press('Home')
    await page.keyboard.press('End')
    await page.keyboard.press('k')
    r.keyboard = await page.evaluate(() => {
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
    r.keyboard.kept = { before, after: await activeTicket() }
  }

  if (soak > 0) {
    r.soak = []
    const start = Date.now()
    r.soak.push({ s: 0, ...(await memory()) })
    while (Date.now() - start < soak * 1000) {
      await page.waitForTimeout(Math.min(60_000, soak * 1000 - (Date.now() - start)))
      // The runner changes a ticket each minute, as a working board does.
      await run('edit', 1)
      r.soak.push({ s: Math.round((Date.now() - start) / 1000), ...(await memory()), bytes: await run('bytes') })
      console.log(`soak ${r.soak.at(-1).s} s: ${r.soak.at(-1).heapMB} MB, ${r.soak.at(-1).domNodes} nodes`)
    }
  }
  await context.close()
  return r
}

/// The layouts the page's script forced while `act` ran: Layout events on the
/// renderer's main thread with a script stack, which a frame's own layout has
/// none of. Each commit that reads the layout it just changed forces one, so
/// the count follows the client's code and not the machine: the Board's first
/// row runs in one task, whatever the load (ov-1834).
async function forcedLayouts(page, act) {
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.stack'] })
  await act()
  const events = JSON.parse((await browser.stopTracing()).toString()).traceEvents
  const mains = new Set(events.filter(e => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map(e => `${e.pid}:${e.tid}`))
  return events.filter(e => e.name === 'Layout' && (e.ph === 'X' || e.ph === 'B') && mains.has(`${e.pid}:${e.tid}`) && e.args?.beginData?.stackTrace?.length).length
}

/// The Board's first row, cold and switched back, in a fresh page traced for
/// its forced layouts: apart from the timed runs, which tracing would slow.
/// ov-1784's Board forced two each time: base-ui's tabs measured their strip
/// in a layout effect, and the list read its height in the next.
async function boardLayouts() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(pageUrl())
  await page.waitForFunction(() => window.__budget?.ready, null, { timeout: 60_000 })
  const out = {}
  for (const which of ['firstRow', 'switchBack']) out[which] = await forcedLayouts(page, () => page.evaluate(name => window.__budget[name]('board'), which))
  await context.close()
  return out
}

/// The CPU timings the reference's page takes too, by the check each is the twin of (ov-1842).
const REFERENCE_TWINS = {
  'board: first row, switched back (main-thread CPU ms)': x => x.board.warm.cpuMs,
  'board: main-thread CPU per frame while sweeping (ms)': x => x.board.sweep.frameCpuMs,
  'board: longest task while sweeping (main-thread CPU ms)': x => x.board.sweep.longestTaskCpuMs,
  'update: one ticket (main-thread CPU ms)': x => x.update.one.cpuMs,
  'update: a hundred tickets (main-thread CPU ms)': x => x.update.hundred.cpuMs,
  'thread: main-thread CPU per frame while sweeping (ms)': x => x.thread.sweep.frameCpuMs,
  'thread: longest task while sweeping (main-thread CPU ms)': x => x.thread.sweep.longestTaskCpuMs,
}

const runs = []
for (let i = 0; i < RUNS; i++) {
  // Each run's reference just before it, so a runner that slows down partway slows both.
  if (refServer) references.push(await measureOnce(false, true))
  runs.push(await measureOnce(i === RUNS - 1))
}
const layouts = client === 'glacier' ? await boardLayouts() : null
await browser.close()
server.close()
refServer?.close()

// Against the budget. Every timing is the median of the runs, and the line
// lists each run's value in the order taken.
const results = { client, variant: variant ?? 'selectors', tickets: boardJson.tasks.length, done, threadRows: rowsJson.length, runs }
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10
}
const each = pick => runs.map(pick)
const last = runs.at(-1)
const cores = cpus().length
const load = median(loads)
/// The machine is busy when more threads want to run than it has cores: its
/// wall clock then measures the queue as much as the client.
const busy = load / cores >= 1
console.log(`machine: load ${load.toFixed(1)} on ${cores} cores (${countsOnly
  ? 'counts only: timings are printed, and judged by the Perf workflow' : busy
  ? 'busy: wall-clock timings are reported, CPU time is judged' : 'quiet: wall-clock timings are judged too'})`)

const failures = []
if (runnerRef) {
  const firsts = references.map(x => x.board.first.cpuMs)
  record('runner', runnerRef.check, median(firsts), 'ms', `runs: ${firsts.join(' ')}; ${Math.round((median(firsts) / runnerRef.baseline) * 100) / 100}x its ${runnerRef.baseline} ms`)
  // The reference's own short tasks (ov-1842), each the twin of a check of the same name: perf-compare.mjs judges a
  // check marked `"scaled": "own"` against its baseline times its twin's median over the twin's baseline in `_runner.own`.
  // Every CPU timing's twin is recorded, so a check can move to its own twin on a Perf run's numbers.
  for (const [check, pick] of Object.entries(REFERENCE_TWINS)) {
    const values = references.map(pick)
    record('runner', ownCheck(runnerRef, check), median(values), 'ms', `runs: ${values.join(' ')}`)
  }
  for (const check of Object.keys(runnerRef.own ?? {})) {
    if (!check.startsWith('_') && !(check in REFERENCE_TWINS)) throw new Error(`perf-baseline.json's _runner.own names ${check}, which the reference's page doesn't time`)
  }
  results.reference = { commit: runnerRef.commit, cpuMs: firsts, runs: references }
}
const line = (mark, what, value, limit, values, tail = '') =>
  console.log(`${mark} ${what}: ${value} (budget ${limit}${tail})${values ? `  runs: ${values.join(' ')}` : ''}`)
/// A count or a flag, which load can't move: judged in every mode.
const check = (what, value, limit, ok = value <= limit, values = null) => {
  line(ok ? 'ok  ' : 'FAIL', what, value, limit, values)
  if (!ok) failures.push(what)
}
/// A timing's median, recorded for its baseline (perf.mjs). With --counts it
/// is printed and nothing more.
const recorded = (what, values) => {
  record('budget', what, median(values), what.includes('%') ? '%' : what.includes('long tasks') ? 'tasks' : 'ms', `runs: ${values.join(' ')}`)
  return countsOnly
}
/// A main-thread CPU time (or a count of CPU-long tasks): judged against
/// budget.json whatever the load, but never in the landing gate.
const timed = (what, values, limit) => recorded(what, values) || check(what, median(values), limit, median(values) <= limit, values)
/// A wall-clock timing with a CPU-time twin: judged on a quiet machine,
/// reported on a busy one, where contention moves it and its twin decides.
const wall = (what, values, limit) => {
  if (recorded(what, values)) return
  const value = median(values)
  if (value <= limit) return line('ok  ', what, value, limit, values, '; wall clock')
  if (busy) return line('over', what, value, limit, values, `; wall clock on a busy machine, reported`)
  line('FAIL', what, value, limit, values, '; wall clock')
  failures.push(what)
}
/// A wall-clock number a shared machine moves even when quiet: reported
/// against its budget, never failed on (its CPU-time twin is judged).
const note = (what, values, limit) => recorded(what, values) ||
  line(median(values) <= limit ? 'ok  ' : 'over', what, median(values), limit, values, '; wall clock, reported')

for (const which of ['board', 'thread']) {
  const b = budget[which]
  const r = pick => each(run => pick(run[which]))
  timed(`${which}: first row, cold (main-thread CPU ms)`, r(x => x.first.cpuMs), b.firstRowColdCpuMs)
  wall(`${which}: first row, cold (ms)`, r(x => x.first.ms), b.firstRowColdMs)
  if (b.firstRowWarmMs) {
    timed(`${which}: first row, switched back (main-thread CPU ms)`, r(x => x.warm.cpuMs), b.firstRowWarmCpuMs)
    wall(`${which}: first row, switched back (ms)`, r(x => x.warm.ms), b.firstRowWarmMs)
  }
  timed(`${which}: main-thread CPU per frame while sweeping (ms)`, r(x => x.sweep.frameCpuMs), b.frameCpuMs)
  note(`${which}: sweep frames p95 (ms)`, r(x => x.sweep.frames.p95), b.framesP95Ms)
  note(`${which}: sweep frames dropped (%)`, r(x => x.sweep.droppedPct), b.droppedFramesPct)
  timed(`${which}: long tasks while sweeping (over 50 ms of main-thread CPU)`, r(x => x.sweep.longTasksCpu), b.longTasks)
  wall(`${which}: long tasks while sweeping`, r(x => x.sweep.longTasks), b.longTasks)
  timed(`${which}: longest task while sweeping (main-thread CPU ms)`, r(x => x.sweep.longestTaskCpuMs), b.longestTaskMs)
  wall(`${which}: longest task while sweeping (ms)`, r(x => x.sweep.longestTask), b.longestTaskMs)
  check(`${which}: rows in the DOM`, Math.max(...r(x => Math.max(x.sweep.domRows, x.domRowsAtRest ?? 0))), b.domRowsMax)
}
if (layouts) {
  check('board: layouts forced before the first row paints, cold', layouts.firstRow, budget.board.forcedLayoutsMax)
  check('board: layouts forced before the first row paints, switched back', layouts.switchBack, budget.board.forcedLayoutsMax)
  results.boardLayouts = layouts
}
if (client === 'glacier') {
  // Judged against budget.json only: a recording needs a baseline, and a baseline is a Perf run's own number.
  const values = each(x => x.pane.cpuMs)
  if (!countsOnly) check('pane: mounted, before its thread (main-thread CPU ms)', median(values), budget.pane.mountCpuMs, median(values) <= budget.pane.mountCpuMs, values)
}
timed('thread: paging in history (CPU ms per 1,000 rows)', each(x => x.thread.pageIn.cpuMsPer1000), budget.thread.pageInCpuMsPer1000Rows)
if (client === 'glacier') check('thread: rows drawn again while history pages in at the bottom', Math.max(...each(x => x.thread.pageIn.drawn)), budget.thread.pageInRowsDrawnMax)
if (last.thread.append) check('thread: a new row keeps it at the bottom', last.thread.append.atBottom, true, last.thread.append.atBottom)
timed('update: one ticket (main-thread CPU ms)', each(x => x.update.one.cpuMs), budget.update.oneTicketCpuMs)
note('update: one ticket, message to DOM (ms)', each(x => x.update.workMs), budget.update.oneTicketWorkMs)
const retimed = runs.map((x, i) => x.update.retimed.length ? `run ${i + 1}: ${x.update.one.workMs} ms over ${x.update.one.cpuMs} ms of CPU, then ${x.update.retimed.join(', ')}` : null).filter(Boolean)
if (retimed.length) console.log(`     message to DOM held up by the OS, timed again: ${retimed.join('; ')}`)
wall('update: one ticket, message to painted frame (ms)', each(x => x.update.one.ms), budget.update.oneTicketToFrameMs)
check('update: one ticket (DOM nodes added, removed or changed)', Math.max(...each(x => x.update.one.mutations)), budget.update.oneTicketMutationsMax)
timed('update: a hundred tickets (main-thread CPU ms)', each(x => x.update.hundred.cpuMs), budget.update.hundredTicketsCpuMs)
check('idle: bytes per minute', last.idle.bytesPerMinute, budget.idleBytesPerMinute)
check('memory: JS heap after GC (MB)', last.memory.heapMB, budget.memory.heapMB)
check('memory: DOM nodes', last.memory.domNodes, budget.memory.domNodes)
if (last.keyboard) {
  const { drawn, visible, kept: { before, after } } = last.keyboard
  check('keyboard: End then K reaches an undrawn row and draws it', drawn && visible, true, drawn && visible)
  check(`keyboard: a ticket pushed in above keeps the row on its ticket (${before} -> ${after})`, after === before && before !== null, true, after === before && before !== null)
}
if (last.soak?.length > 1) {
  const growth = Math.round((last.soak.at(-1).heapMB - last.soak[0].heapMB) * 10) / 10
  check(`memory: heap growth over ${soak} s (MB, budget per 30 min)`, growth, budget.memory.growthMBPer30Min)
}
check('no page errors or CSP violations', errors.length, 0)
for (const error of errors.slice(0, 5)) console.log(`     ${error}`)
results.machine = { load, cores, busy }
results.countsOnly = countsOnly
results.seconds = Math.round((Date.now() - began) / 1000)
results.failures = failures
if (flag('--out')) writeFileSync(flag('--out'), JSON.stringify(results, null, 2))
console.log(`budget: ${failures.length ? `${failures.length} over budget` : 'within budget'} over ${RUNS} run${RUNS === 1 ? '' : 's'} in ${results.seconds} s${countsOnly ? ' (counts only)' : ''}`)
process.exit(failures.length ? 1 : 0)
