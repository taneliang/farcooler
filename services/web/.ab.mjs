// Interleaved A/B: the Board's first row (cold, switched back), main-thread CPU, per tree, as budget-check builds it.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
const argv = process.argv.slice(2)
const runsAt = argv.indexOf('--runs'); const RUNS = runsAt >= 0 ? Number(argv.splice(runsAt, 2)[1]) : 9
const trees = argv.map(t => resolve(t))
const files = {}
for (const [i, tree] of trees.entries()) {
  const make = await import(resolve(tree, 'test/browser/budget-fixture.mjs') + `?${i}`)
  const boardJson = make.board()
  const fixture = { now: Math.max(...boardJson.tasks.map(t => t.status_since ?? 0)), groups: make.groups(), tickets: make.tickets(boardJson), rows: make.threadRows(make.rows(10_000), 'seat') }
  const bundle = await build({ entryPoints: [resolve(tree, 'test/browser/budget-glacier.tsx')], absWorkingDir: tree, bundle: true, format: 'esm', target: 'es2022', write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, minify: true, nodePaths: [resolve('node_modules')] })
  const css = ['src/client/tokens.css', 'src/client/components.css', 'src/client/glacier/glacier.css', 'src/client/glacier/pane.css'].map(f => readFileSync(resolve(tree, f), 'utf8')).join('\n')
  const layout = `html, body { margin: 0; height: 100%; overflow: hidden; background: var(--bg); } main.budget { display: grid; grid-template-columns: minmax(0, 1fr) 456px; height: 100vh; } #board, #thread { height: 100vh; min-height: 0; overflow: hidden; display: flex; flex-direction: column; } #board > *, #thread > * { flex: 1; min-height: 0; } #thread .terminal-host { display: flex; flex-direction: column; height: 100%; } .g-orch-host { display: flex; flex-direction: column; height: 100%; }`
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Budget</title><link rel="stylesheet" href="/${i}/app.css"><link rel="stylesheet" href="/${i}/layout.css"><script type="module" src="/${i}/app.js"></script></head><body><div id="root" hidden></div><main class="budget"><section id="board" class="board"></section><section id="thread"></section></main></body></html>`
  Object.assign(files, { [`/${i}/`]: [html, 'text/html'], [`/${i}/app.js`]: [bundle.outputFiles[0].text, 'text/javascript'], [`/${i}/app.css`]: [css, 'text/css'], [`/${i}/layout.css`]: [layout, 'text/css'], [`/${i}/fixture.json`]: [JSON.stringify(fixture), 'application/json'], [`/fixture.json`]: [JSON.stringify(fixture), 'application/json'] })
}
const server = createServer((req, res) => {
  let p = new URL(req.url, 'http://ab').pathname
  if (p === '/fixture.json' && req.headers.referer) { const m = new URL(req.headers.referer).pathname.match(/^\/(\d+)\//); if (m) p = `/${m[1]}/fixture.json` }
  const hit = files[p]; if (!hit) return void res.writeHead(404).end(); res.writeHead(200, { 'content-type': hit[1] }).end(hit[0])
}).listen(0, '127.0.0.1')
await new Promise(r => server.once('listening', r))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined })
const results = trees.map(() => ({ firstRow: [], switchBack: [] }))
for (let r = 0; r < RUNS; r++) for (const [i] of trees.entries()) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}/${i}/`)
  await page.waitForFunction(() => window.__budget?.ready, null, { timeout: 60_000 })
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const threadMs = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'ThreadTime').value * 1000
  for (const which of ['firstRow', 'switchBack']) {
    const before = await threadMs()
    await page.evaluate(name => window.__budget[name]('board'), which)
    results[i][which].push((await threadMs()) - before)
  }
  await context.close()
}
await browser.close(); server.close()
const median = v => { const s = [...v].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const q = (v, f) => { const s = [...v].sort((a, b) => a - b); return s[Math.floor(f * (s.length - 1))] }
console.log('  cold: min p25 med | warm: min p25 med')
for (const [i, tree] of trees.entries()) { const c = results[i].firstRow, w = results[i].switchBack; console.log(`${[q(c, 0), q(c, .25), q(c, .5)].map(x => x.toFixed(1).padStart(5)).join(' ')} | ${[q(w, 0), q(w, .25), q(w, .5)].map(x => x.toFixed(1).padStart(5)).join(' ')}  ${tree}`) }
