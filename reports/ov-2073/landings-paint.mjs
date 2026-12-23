// Landings before and after ov-2073, on its walk's own fixture (the page's landings and 400 older ones): main-thread CPU
// (CDP ThreadTime) for the first switch to it, and for the switch back with the data held. N fresh pages a side,
// interleaved, one browser. Medians.
//
//   node landings-paint.mjs N NAME=WEB_DIR [NAME=WEB_DIR ...]   (each a services/web with node_modules)
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { loadavg } from 'node:os'
import { join } from 'node:path'

const [n, ...pairs] = process.argv.slice(2)
const sides = pairs.map(pair => pair.split('='))
const web = sides[0][1]
const { build } = await import(join(web, 'node_modules/esbuild/lib/main.js'))
const { chromium } = await import(join(web, 'node_modules/playwright-core/index.mjs'))
const page = `
import { flushSync } from 'react-dom'
import { Landings, MemoryRunner, mountGlacier } from './src/client/glacier/app'
import { history, landings, LANDINGS_WORDS } from './test/browser/landings-fixture'
const now = Date.UTC(2026, 11, 8, 9, 40), topic = { kind: 'landings', workspace: 'w' }, none = () => {}, age = () => '14m'
const runner = new MemoryRunner()
runner.push(topic, { landingRow: { put: [...history(now, 400), ...landings(now)] } })
const glacier = mountGlacier(document.getElementById('root'), runner, { linger: 60_000 })
const draw = on => flushSync(() => glacier.render(on ? <Landings workspace="w" title="Landings" words={LANDINGS_WORDS} age={age} onChanges={none} /> : <i />))
const frame = () => new Promise(done => requestAnimationFrame(() => setTimeout(done, 0)))
window.show = async () => { draw(true); while (!document.querySelector('.g-landing-row')) await new Promise(done => setTimeout(done, 0)); await frame(); return document.querySelectorAll('.v-row').length }
window.hide = async () => { draw(false); await frame(); await frame() }
draw(false)
window.ready = true
`
const files = {}
for (const [name, dir] of sides) {
  const out = await build({ stdin: { contents: page, resolveDir: dir, loader: 'tsx' }, absWorkingDir: dir, bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error' })
  const css = ['tokens.css', 'components.css', 'glacier/glacier.css'].map(f => readFileSync(join(dir, 'src/client', f), 'utf8')).join('\n')
  files[`/${name}`] = [`<!doctype html><meta charset="utf-8"><style>${css} html,body,#root{margin:0;height:100%}</style><div id="root"></div><script type="module" src="/${name}.js"></script>`, 'text/html']
  files[`/${name}.js`] = [out.outputFiles[0].text, 'text/javascript']
}
const server = createServer((q, r) => { const f = files[q.url]; f ? r.writeHead(200, { 'content-type': f[1] }).end(f[0]) : r.writeHead(404).end() }).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const got = Object.fromEntries(sides.map(([name]) => [name, { cold: [], warm: [], rows: 0 }]))
console.log(`load ${loadavg()[0].toFixed(1)}`)
for (let i = 0; i < Number(n); i++) for (let k = 0; k < sides.length; k++) {
  const name = sides[(i + k) % sides.length][0]
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const tab = await context.newPage()
  await tab.goto(`http://127.0.0.1:${server.address().port}/${name}`)
  await tab.waitForFunction(() => window.ready)
  const cdp = await context.newCDPSession(tab)
  await cdp.send('Performance.enable')
  const cpu = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'ThreadTime').value * 1000
  const show = async () => { const from = await cpu(); got[name].rows = await tab.evaluate(() => window.show()); return (await cpu()) - from }
  got[name].cold.push(await show())
  await tab.evaluate(() => window.hide())
  got[name].warm.push(await show())
  await context.close()
}
await browser.close()
server.close()
const at = (v, q) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))].toFixed(1)
for (const [name, v] of Object.entries(got)) console.log(`${name.padEnd(8)} rows ${v.rows}  first ${at(v.cold, 0.5)} (most ${at(v.cold, 1)})  switched back ${at(v.warm, 0.5)} (most ${at(v.warm, 1)})`)
