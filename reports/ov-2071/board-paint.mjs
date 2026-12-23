// The Board's first rows before and after ov-2071, on budget-check.mjs's own page and fixture (1,560 tickets): main-thread
// CPU (CDP ThreadTime) for the first switch to it, the switch back with the data held, and the pane's mount after them.
// N fresh pages a side, interleaved, one browser. Medians.
//
//   node board-paint.mjs N NAME=WEB_DIR [NAME=WEB_DIR ...]   (each a services/web with node_modules)
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadavg } from 'node:os'
const [n, ...pairs] = process.argv.slice(2)
const sides = pairs.map(pair => pair.split('='))
const web = sides[0][1]
const { build } = await import(join(web, 'node_modules/esbuild/lib/main.js'))
const { chromium } = await import(join(web, 'node_modules/playwright-core/index.mjs'))
const make = await import(join(web, 'test/browser/budget-fixture.mjs'))
const board = make.board()
const fixture = JSON.stringify({ now: Math.max(...board.tasks.map(t => t.status_since ?? 0)), groups: make.groups(), tickets: make.tickets(board), rows: make.threadRows(make.rows(1000), 'seat', false) })
const layout = 'html,body{margin:0;height:100%;overflow:hidden}main.budget{display:grid;grid-template-columns:minmax(0,1fr) 456px;height:100vh}#board,#thread{height:100vh;min-height:0;overflow:hidden;display:flex;flex-direction:column}#board>*,#thread>*{flex:1;min-height:0}.g-orch-host{display:flex;flex-direction:column;height:100%}'
const files = {}
for (const [name, dir] of sides) {
  const out = await build({ entryPoints: [join(dir, 'test/browser/budget-glacier.tsx')], absWorkingDir: dir, bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error' })
  const css = ['tokens.css', 'components.css', 'glacier/glacier.css', 'glacier/pane.css'].map(f => readFileSync(join(dir, 'src/client', f), 'utf8')).join('\n')
  files[`/${name}`] = [`<!doctype html><meta charset="utf-8"><style>${css}${layout}</style><div id="root" hidden></div><main class="budget"><section id="board"></section><section id="thread"></section></main><script type="module" src="/${name}.js"></script>`, 'text/html']
  files[`/${name}.js`] = [out.outputFiles[0].text, 'text/javascript']
}
files['/fixture.json'] = [fixture, 'application/json']
const server = createServer((q, r) => { const f = files[new URL(q.url, 'http://x').pathname]; f ? r.writeHead(200, { 'content-type': f[1] }).end(f[0]) : r.writeHead(404).end() }).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const got = Object.fromEntries(sides.map(([name]) => [name, { cold: [], warm: [], pane: [], gcWarm: [] }]))
console.log(`load ${loadavg()[0].toFixed(1)}`)
for (let i = 0; i < Number(n); i++) for (let k = 0; k < sides.length; k++) {
  const name = sides[(i + k) % sides.length][0]
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}/${name}`)
  await page.waitForFunction(() => window.__budget?.ready)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const cpu = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'ThreadTime').value * 1000
  const run = async (fn, ...rest) => { const from = await cpu(); await page.evaluate(([f, more]) => window.__budget[f](...more), [fn, rest]); return (await cpu()) - from }
  got[name].cold.push(await run('firstRow', 'board'))
  got[name].warm.push(await run('switchBack', 'board'))
  await cdp.send('HeapProfiler.collectGarbage')
  got[name].gcWarm.push(await run('switchBack', 'board'))
  await cdp.send('HeapProfiler.collectGarbage')
  got[name].pane.push(await run('mountPane'))
  await context.close()
}
await browser.close()
server.close()
const median = v => [...v].sort((a, b) => a - b)[v.length >> 1].toFixed(1)
const most = v => Math.max(...v).toFixed(1)
for (const [name, v] of Object.entries(got)) console.log(`${name.padEnd(8)} cold ${median(v.cold)}  switched back ${median(v.warm)} (most ${most(v.warm)})  again after a GC ${median(v.gcWarm)}  pane ${median(v.pane)}`)
