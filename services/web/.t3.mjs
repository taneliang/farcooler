// Counts what the Board's first row puts in the DOM, per tree.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from 'node:http'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
const tree = resolve(process.argv[2])
const make = await import(resolve(tree, 'test/browser/budget-fixture.mjs'))
const boardJson = make.board()
const fixture = { now: Math.max(...boardJson.tasks.map(t => t.status_since ?? 0)), groups: make.groups(), tickets: make.tickets(boardJson), rows: make.threadRows(make.rows(10_000), 'seat') }
const bundle = await build({ entryPoints: [resolve(tree, 'test/browser/budget-glacier.tsx')], absWorkingDir: tree, bundle: true, format: 'esm', target: 'es2022', write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, minify: true, nodePaths: [resolve('node_modules')] })
const css = ['src/client/tokens.css', 'src/client/components.css', 'src/client/glacier/glacier.css', 'src/client/glacier/pane.css'].map(f => readFileSync(resolve(tree, f), 'utf8')).join('\n')
const layout = `html, body { margin: 0; height: 100%; overflow: hidden; } main.budget { display: grid; grid-template-columns: minmax(0, 1fr) 456px; height: 100vh; } #board, #thread { height: 100vh; min-height: 0; overflow: hidden; display: flex; flex-direction: column; } #board > *, #thread > * { flex: 1; min-height: 0; }`
const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/layout.css"><script type="module" src="/app.js"></script></head><body><div id="root" hidden></div><main class="budget"><section id="board" class="board"></section><section id="thread"></section></main></body></html>`
const files = { '/': [html, 'text/html'], '/app.js': [bundle.outputFiles[0].text, 'text/javascript'], '/app.css': [css, 'text/css'], '/layout.css': [layout, 'text/css'], '/fixture.json': [JSON.stringify(fixture), 'application/json'] }
const server = createServer((req, res) => { const hit = files[new URL(req.url, 'http://p').pathname]; if (!hit) return void res.writeHead(404).end(); res.writeHead(200, { 'content-type': hit[1] }).end(hit[0]) }).listen(0, '127.0.0.1')
await new Promise(r => server.once('listening', r))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
await page.goto(`http://127.0.0.1:${server.address().port}/`)
await page.waitForFunction(() => window.__budget?.ready)

const rows = []
for (let r = 0; r < 15; r++) {
  const pg = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await pg.goto(`http://127.0.0.1:${server.address().port}/`)
  await pg.waitForFunction(() => window.__budget?.ready)
  await pg.evaluate(() => window.__budget.firstRow('board'))
  await browser.startTracing(pg, { categories: ['toplevel', 'devtools.timeline', 'blink', 'v8'] })
  await pg.evaluate(() => window.__budget.switchBack('board'))
  const events = JSON.parse((await browser.stopTracing()).toString()).traceEvents
  const mains = new Set(events.filter(e => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map(e => `${e.pid}:${e.tid}`))
  const list = events.filter(e => e.ph === 'X' && e.tdur !== undefined && mains.has(`${e.pid}:${e.tid}`)).sort((a, b) => a.ts - b.ts || b.dur - a.dur)
  const tasks = list.filter(e => e.name === 'ThreadControllerImpl::RunTask' && e.tdur > 150)
  const row = tasks.map(t => { const inside = list.filter(e => e.ts >= t.ts && e.ts + e.dur <= t.ts + t.dur); const sum = n => inside.filter(e => e.name === n).reduce((a, e) => a + e.tdur, 0) / 1000; return { t: t.tdur / 1000, layout: sum('Layout'), style: sum('UpdateLayoutTree'), paint: sum('Paint') + sum('PrePaint') } })
  rows.push(row)
  await pg.close()
}
const n = Math.max(...rows.map(r => r.length))
const med = v => { const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] ?? 0 }
const common = rows.filter(r => r.length === med(rows.map(r => r.length)))
console.log('tasks', med(rows.map(r => r.length)), 'pages', common.length)
for (let i = 0; i < common[0].length; i++) console.log(i, ['t', 'layout', 'style', 'paint'].map(k => `${k}=${med(common.map(r => r[i][k])).toFixed(2)}`).join(' '))
await browser.close(); server.close()
