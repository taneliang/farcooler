// The Plan before and after ov-2074, in plan-part.mjs's own page (frame-harness.tsx): main-thread CPU (CDP ThreadTime)
// for the first switch to it, and the switch back with the data held. N fresh pages a side, interleaved, one browser.
// Medians. `?plan=long` has 400 tickets in Next.
//
//   node plan-paint.mjs N NAME=WEB_DIR [NAME=WEB_DIR ...]   (each a services/web with node_modules)
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadavg } from 'node:os'
import { pathToFileURL } from 'node:url'

const [n, ...pairs] = process.argv.slice(2)
const sides = pairs.map(pair => pair.split('='))
const sideFiles = {}
let chromium
for (const [name, dir] of sides) {
  process.chdir(dir)
  const load = file => import(pathToFileURL(join(dir, file)).href)
  const { build } = await load('node_modules/esbuild/lib/main.js')
  ;({ chromium } = await load('node_modules/playwright-core/index.mjs'))
  const { styles } = await load('scripts/styles.mjs')
  const { SPRITE } = await load('scripts/sprite.mjs')
  const out = await build({ entryPoints: [join(dir, 'test/browser/frame-harness.tsx')], absWorkingDir: dir, bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error' })
  sideFiles[name] = {
    '/frame.js': ['text/javascript', out.outputFiles[0].text],
    '/app.css': ['text/css', `${styles()}\nhtml, body { margin: 0; height: 100%; }`],
    '/': ['text/html', `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(join(dir, SPRITE), 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`],
  }
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const got = Object.fromEntries(sides.map(([name]) => [name, { cold: [], warm: [] }]))
console.log(`load ${loadavg()[0].toFixed(1)}`)
for (let i = 0; i < Number(n); i++) for (let k = 0; k < sides.length; k++) {
  const name = sides[(i + k) % sides.length][0]
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.route('https://plan.test/**', route => {
    const [contentType, body] = sideFiles[name][new URL(route.request().url()).pathname] ?? sideFiles[name]['/']
    return route.fulfill({ contentType, body })
  })
  const page = await context.newPage()
  await page.goto('https://plan.test/?view=board&workspace=w&plan=long')
  await page.waitForFunction(() => window.__frame?.ready)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const cpu = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'ThreadTime').value * 1000
  const go = async (link, shows) => {
    const from = await cpu()
    await page.evaluate(([text, selector]) => new Promise(done => {
      const at = [...document.querySelectorAll('a')].find(a => a.textContent.trim() === text)
      at.click()
      const look = () => requestAnimationFrame(() => (document.querySelector(selector) ? setTimeout(done, 0) : look()))
      look()
    }), [link, shows])
    return (await cpu()) - from
  }
  got[name].cold.push(await go('Plan', '.g-plan-line'))
  await go('Board', '.g-ticket')
  await cdp.send('HeapProfiler.collectGarbage')
  got[name].warm.push(await go('Plan', '.g-plan-line'))
  await context.close()
}
await browser.close()
const median = v => [...v].sort((a, b) => a - b)[v.length >> 1].toFixed(1)
for (const [name, v] of Object.entries(got)) console.log(`${name.padEnd(8)} cold ${median(v.cold)}  switched back ${median(v.warm)} (most ${Math.max(...v.warm).toFixed(1)})`)
