#!/usr/bin/env node
// Where the Board's first row spends the main thread (ov-1834).
//
//   node test/browser/board-profile.mjs [--tree DIR] [--runs N] [--out FILE]
//
// Builds budget-check.mjs's Glacier page (budget-glacier.tsx, unminified so
// the profile names functions) from `--tree`, a services/web directory (this
// one by default: another commit's tree checked out beside it compares the
// two), and in N fresh pages takes the Board's first row, cold and switched
// back, as the budget check does, twice each page:
// - once under the V8 CPU profiler (50 µs samples), for the JS: each
//   function's self time, and the inclusive time of the parts named below;
// - once traced, for what the renderer does outside JS: style, layout,
//   paint, and the main thread's CPU time in all.
// It prints the median over the runs of each, in ms. Profiling slows JS, so
// compare a column with another tree's, not with Perf's numbers.

import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const args = process.argv.slice(2)
const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
const tree = resolve(flag('--tree') ?? '.')
const RUNS = Number(flag('--runs') ?? 5)
/// `--plain`: no profiler and no trace, minified as budget-check.mjs builds it: only the main thread's CPU time, for
/// comparing two trees quickly.
const plain = args.includes('--plain')
const make = await import(resolve(tree, 'test/browser/budget-fixture.mjs'))

const boardJson = make.board()
const fixture = {
  now: Math.max(...boardJson.tasks.map(t => t.status_since ?? 0)),
  groups: make.groups(),
  tickets: make.tickets(boardJson),
  rows: make.threadRows(make.rows(10_000), 'seat'),
}
const bundle = await build({
  entryPoints: [resolve(tree, 'test/browser/budget-glacier.tsx')], absWorkingDir: tree,
  bundle: true, format: 'esm', target: 'es2022', write: false, jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, minify: plain, keepNames: !plain,
  nodePaths: [resolve('node_modules')],
})
const css = ['src/client/tokens.css', 'src/client/components.css', 'src/client/glacier/glacier.css', 'src/client/glacier/pane.css']
  .map(file => readFileSync(resolve(tree, file), 'utf8')).join('\n')
const layout = `html, body { margin: 0; height: 100%; overflow: hidden; background: var(--bg); }
main.budget { display: grid; grid-template-columns: minmax(0, 1fr) 456px; height: 100vh; }
#board, #thread { height: 100vh; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
#board > *, #thread > * { flex: 1; min-height: 0; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Board profile</title>
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/layout.css"><script type="module" src="/app.js"></script></head>
<body><div id="root" hidden></div><main class="budget"><section id="board" class="board"></section><section id="thread"></section></main></body></html>`
const files = {
  '/': [html, 'text/html'],
  '/app.js': [bundle.outputFiles[0].text, 'text/javascript'],
  '/app.css': [css, 'text/css'],
  '/layout.css': [layout, 'text/css'],
  '/fixture.json': [JSON.stringify(fixture), 'application/json'],
}
const server = createServer((req, res) => {
  const hit = files[new URL(req.url, 'http://profile').pathname]
  if (!hit) return void res.writeHead(404).end()
  res.writeHead(200, { 'content-type': hit[1] }).end(hit[0])
}).listen(0, '127.0.0.1')
await new Promise(ready => server.once('listening', ready))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined })

/// Self time by function, and inclusive time by function name, in ms.
function fromProfile(profile) {
  const byId = new Map(profile.nodes.map(node => [node.id, node]))
  const parent = new Map()
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id)
  const self = new Map()
  const inclusive = new Map()
  const add = (map, key, ms) => map.set(key, (map.get(key) ?? 0) + ms)
  for (let i = 0; i < profile.samples.length; i++) {
    const ms = (profile.timeDeltas[i + 1] ?? 0) / 1000
    let node = byId.get(profile.samples[i])
    const name = f => f.functionName || '(anonymous)'
    add(self, node.callFrame.functionName ? name(node.callFrame) : `(anonymous) ${node.callFrame.url.split('/').pop()}:${node.callFrame.lineNumber + 1}`, ms)
    const seen = new Set()
    for (let id = node.id; id !== undefined; id = parent.get(id)) {
      const n = name(byId.get(id).callFrame)
      if (!seen.has(n)) { seen.add(n); add(inclusive, n, ms) }
    }
  }
  return { self, inclusive }
}

/// The renderer's main thread in a trace: each event name's own time (time
/// in it, less its children's), in ms of CPU.
function fromTrace(trace) {
  const events = trace.traceEvents ?? trace
  const mains = new Set(events.filter(e => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map(e => `${e.pid}:${e.tid}`))
  const byThread = new Map()
  for (const e of events) {
    if (e.ph !== 'X' || e.tdur === undefined || !mains.has(`${e.pid}:${e.tid}`)) continue
    const key = `${e.pid}:${e.tid}`
    if (!byThread.has(key)) byThread.set(key, [])
    byThread.get(key).push(e)
  }
  const sum = list => list.filter(e => e.name === 'ThreadControllerImpl::RunTask' || e.name === 'RunTask').reduce((a, e) => a + e.tdur, 0)
  const list = [...byThread.values()].sort((a, b) => sum(b) - sum(a))[0] ?? []
  list.sort((a, b) => a.ts - b.ts || b.dur - a.dur)
  const own = new Map()
  const stack = []
  for (const e of list) {
    while (stack.length && stack.at(-1).ts + stack.at(-1).dur <= e.ts) stack.pop()
    const top = stack.at(-1)
    if (top) top.child += e.tdur
    stack.push({ ...e, child: 0 })
    e.ref = stack.at(-1)
  }
  for (const e of list) own.set(e.name, (own.get(e.name) ?? 0) + (e.tdur - e.ref.child) / 1000)
  own.set('(main thread, all tasks)', sum(list) / 1000)
  return own
}

const PARTS = [
  // The data.
  'drain', 'replace', 'own', 'retell', 'spared', 'without', 'applyChanges', 'recompute', 'send', 'stringify',
  'boardLines', 'groupCounts', 'boardTabs',
  // React and the screen's parts.
  'performWorkOnRootViaSchedulerTask', 'performSyncWorkOnRoot', 'flushSync', 'commitRoot', 'completeWork', 'beginWork',
  'Board', 'BoardRow', 'GroupHead', 'TicketRow', 'TicketLine', 'Age', 'useAge', 'StatusGlyph', 'Glyph', 'Tabs', 'Skeleton', 'EmptyState',
  'TabsRoot', 'TabsList', 'TabsTab', 'CompositeRoot', 'CompositeList', 'useCompositeRoot', 'onMapChange', 'scrollIntoViewIfNeeded', 'getStyles', 'getOffset', 'useTabsList', 'VirtualList', 'useSelector', 'useSyncExternalStore', 'subscribeToStore', 'onMinute', 'setInitialProperties', 'createInstance',
]

const runs = []
for (let i = 0; i < RUNS; i++) {
  const run = {}
  for (const how of plain ? ['time'] : ['profile', 'trace']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await context.newPage()
    await page.goto(`http://127.0.0.1:${server.address().port}/`)
    await page.waitForFunction(() => window.__budget?.ready, null, { timeout: 60_000 })
    const cdp = await context.newCDPSession(page)
    await cdp.send('Performance.enable')
    const threadMs = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'ThreadTime').value * 1000
    for (const which of ['firstRow', 'switchBack']) {
      if (how === 'profile') {
        await cdp.send('Profiler.enable')
        await cdp.send('Profiler.setSamplingInterval', { interval: 50 })
        await cdp.send('Profiler.start')
      } else if (how === 'trace') await browser.startTracing(page, { categories: ['toplevel', 'devtools.timeline', 'blink', 'v8'] })
      const before = await threadMs()
      await page.evaluate(name => window.__budget[name]('board'), which)
      const cpuMs = (await threadMs()) - before
      if (how === 'profile') {
        const { profile } = await cdp.send('Profiler.stop')
        run[which] = { ...run[which], ...fromProfile(profile), profiledCpuMs: cpuMs }
      } else if (how === 'time') run[which] = { cpuMs, self: new Map(), inclusive: new Map(), trace: new Map(), profiledCpuMs: 0 }
      else {
        run[which] = { ...run[which], trace: fromTrace(JSON.parse((await browser.stopTracing()).toString())), cpuMs }
      }
    }
    await context.close()
  }
  runs.push(run)
}
await browser.close()
server.close()

const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
const out = { tree, runs: RUNS }
for (const which of ['firstRow', 'switchBack']) {
  const pick = (map, key) => median(runs.map(run => run[which][map].get(key) ?? 0))
  const keys = map => [...new Set(runs.flatMap(run => [...run[which][map].keys()]))]
  const top = (map, n) => keys(map).map(key => [key, pick(map, key)]).sort((a, b) => b[1] - a[1]).slice(0, n)
  out[which] = {
    cpuMs: median(runs.map(run => run[which].cpuMs)),
    profiledCpuMs: median(runs.map(run => run[which].profiledCpuMs)),
    parts: Object.fromEntries(PARTS.map(part => [part, pick('inclusive', part)]).filter(([, ms]) => ms > 0)), inclusiveAll: Object.fromEntries(top('inclusive', 400)),
    selfTop: Object.fromEntries(top('self', 25)),
    renderer: Object.fromEntries(top('trace', 20)),
  }
  if (plain) {
    console.log(`board: ${which}: ${out[which].cpuMs.toFixed(1)} ms  runs: ${runs.map(run => run[which].cpuMs.toFixed(1)).join(' ')}`)
    continue
  }
  console.log(`\n== board: ${which === 'firstRow' ? 'first row, cold' : 'first row, switched back'} (${tree})`)
  console.log(`main-thread CPU, traced: ${out[which].cpuMs.toFixed(1)} ms; profiled: ${out[which].profiledCpuMs.toFixed(1)} ms`)
  console.log('-- inclusive JS time of the named parts (profiled)')
  for (const [part, ms] of Object.entries(out[which].parts)) console.log(`${ms.toFixed(2).padStart(7)}  ${part}`)
  console.log('-- JS self time, top 25 (profiled)')
  for (const [fn, ms] of Object.entries(out[which].selfTop)) console.log(`${ms.toFixed(2).padStart(7)}  ${fn}`)
  console.log('-- renderer events, own CPU time, top 20 (traced)')
  for (const [name, ms] of Object.entries(out[which].renderer)) console.log(`${ms.toFixed(2).padStart(7)}  ${name}`)
}
if (flag('--out')) writeFileSync(flag('--out'), JSON.stringify(out, null, 2))
