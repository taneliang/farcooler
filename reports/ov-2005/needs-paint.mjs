// Needs you's first paint before and after ov-2005: the walk's frame harness (test/browser/frame-harness.tsx),
// main-thread CPU (CDP ThreadTime, as budget-check.mjs reads it) for the page's boot to ready on the Board, the first
// switch to Needs you (cold: its first mount in the page), and a switch back (warm, the data held), each after a GC as
// budget-check times a switch. Median of N fresh pages per side, interleaved.
//
//   node needs-paint.mjs N BEFORE_WEB_DIR AFTER_WEB_DIR   (each a services/web with node_modules; Chrome at /usr/bin/google-chrome)
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadavg } from 'node:os'
const [n, ...dirs] = process.argv.slice(2)
const web = dirs[1]
const { build } = await import(join(web, 'node_modules/esbuild/lib/main.js'))
const { chromium } = await import(join(web, 'node_modules/playwright-core/index.mjs'))
const sides = {}
for (const [name, dir] of [['before', dirs[0]], ['after', dirs[1]]]) {
  const b = await build({ entryPoints: [join(dir, 'test/browser/frame-harness.tsx')], absWorkingDir: dir, bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error' })
  const { styles } = await import(join(dir, 'scripts/styles.mjs'))
  const { SPRITE } = await import(join(dir, 'scripts/sprite.mjs'))
  process.chdir(dir)
  sides[name] = { script: b.outputFiles[0].text, css: `${styles()}\nhtml, body { margin: 0; height: 100%; }`, sprite: readFileSync(SPRITE, 'utf8') }
}
const origin = 'https://needs.test'
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' })
async function once(side) {
  const { script, css, sprite } = sides[side]
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body>${sprite}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  await context.route(origin + '/**', r => { const p = new URL(r.request().url()).pathname
    return p === '/frame.js' ? r.fulfill({ contentType: 'text/javascript', body: script }) : p === '/app.css' ? r.fulfill({ contentType: 'text/css', body: css })
      : r.fulfill({ contentType: 'text/html', body: html, headers: { 'content-security-policy': `default-src 'none'; script-src ${origin}/frame.js; style-src 'self'; img-src data:` } }) })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.addInitScript(() => { Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }) })
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const metric = async name => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === name).value
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  await page.goto(`${origin}/?workspace=w&view=board`)
  await page.waitForFunction(() => window.__frame?.ready)
  await page.waitForSelector('.g-page .v-list'); await frames()
  const boot = (await metric('ThreadTime')) * 1000
  // As budget-check times a switch: the steps before leave a GC due, which would land in the one timed (ov-1842).
  const to = async (keys, selector) => {
    await cdp.send('HeapProfiler.collectGarbage')
    const t0 = await metric('ThreadTime'); const w0 = Date.now()
    for (const k of keys) await page.keyboard.press(k)
    await page.waitForSelector(selector); await frames()
    return { cpu: ((await metric('ThreadTime')) - t0) * 1000, wall: Date.now() - w0 }
  }
  await page.locator('.g-page .v-list').focus()
  const cold = await to(['g', 'i'], '.g-need[data-open]')
  await to(['g', 'b'], '.g-page .v-list .v-row')
  const warm = await to(['g', 'i'], '.g-need[data-open]')
  await cdp.send('HeapProfiler.collectGarbage')
  const heapMB = (await metric('JSHeapUsedSize')) / 1e6, nodes = await metric('Nodes')
  await context.close()
  return { boot, cold: cold.cpu, coldWall: cold.wall, warm: warm.cpu, heapMB, nodes, errors: errors.length }
}
const runs = { before: [], after: [] }
for (let i = 0; i < Number(n); i++) for (const side of i % 2 ? ['after', 'before'] : ['before', 'after']) runs[side].push(await once(side))
await browser.close()
const med = (xs, k) => { const v = xs.map(x => x[k]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)] }
const out = {}
for (const side of ['before', 'after']) out[side] = Object.fromEntries(['boot', 'cold', 'coldWall', 'warm', 'heapMB', 'nodes', 'errors'].map(k => [k, Math.round(med(runs[side], k) * 10) / 10]))
out.delta = Object.fromEntries(Object.keys(out.before).map(k => [k, Math.round((out.after[k] - out.before[k]) * 10) / 10]))
out.load = loadavg().map(x => Math.round(x * 10) / 10)
console.log(JSON.stringify(out, null, 1))
