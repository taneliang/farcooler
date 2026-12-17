// ov-1897: how long the palette takes over the ov-1883 large board. Run from services/web:
//   node ../../reports/ov-1897/measure.mjs ROWS.json WASM_DIR
// ROWS.json is seed_dump.rs's output; WASM_DIR holds crates/web/build.sh's module, whose `glacierBoard` projects the
// rows as the app does. The page is the frame harness the walks use (test/browser/frame-harness.tsx).

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [rowsFile, wasmDir] = process.argv.slice(2).map(path => resolve(path))
const web = process.cwd()
const require = createRequire(join(web, 'package.json'))
const { build } = require('esbuild')
const load = path => import(pathToFileURL(join(web, path)))
const { openChromium } = await load('test/browser/journey.mjs')
const { SPRITE } = await load('scripts/sprite.mjs')
const { styles } = await load('scripts/styles.mjs')

const core = await import(pathToFileURL(join(wasmDir, 'farcooler_web.js')))
core.initSync({ module: readFileSync(join(wasmDir, 'farcooler_web.wasm')) })
const text = readFileSync(rowsFile, 'utf8')
const summaries = JSON.parse(text)
let from = performance.now()
const { changes } = JSON.parse(core.glacierBoard(JSON.stringify({ today: Date.now(), workspace: 'w', summaries, drop: [] })))
console.log(`${summaries.length} rows, ${text.length} bytes of JSON; core projection ${(performance.now() - from).toFixed(1)} ms`)

const bundle = await build({
  entryPoints: ['test/browser/frame-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const origin = 'https://measure.test'
const html = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script>`
const browser = await openChromium()
for (let run = 1; run <= 3; run++) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/frame.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: styles() })
    return route.fulfill({ contentType: 'text/html', body: html })
  })
  await page.goto(`${origin}/?view=board&workspace=w`)
  await page.waitForFunction(() => window.__frame?.ready)
  // In place of the harness's own tickets.
  await page.evaluate(put => {
    const held = [...window.__frame.runner.topics.get('search:w').entities.get('found').keys()]
    window.__frame.runner.push({ kind: 'search', workspace: 'w' }, { found: { put, drop: held } })
  }, changes.ticket.put)
  await page.waitForSelector('.g-board .g-ticket')
  const times = await page.evaluate(async () => {
    const drawn = () => new Promise(done => requestAnimationFrame(() => setTimeout(done, 0)))
    let from = performance.now()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, metaKey: navigator.platform.startsWith('Mac'), bubbles: true }))
    while (!document.querySelector('.ui-palette-input') || document.querySelector('.ui-palette-list[aria-busy]')) await drawn()
    const open = performance.now() - from
    const input = document.querySelector('.ui-palette-input')
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    const keys = []
    for (const query of ['r', 're', 're-', 're-4', 're-42', 're-421', 're-4217', 'rev', 'revision 4999', 'board rev', 'zzzz', 'run']) {
      from = performance.now()
      set.call(input, query)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await drawn()
      keys.push({ query, ms: performance.now() - from, rows: document.querySelectorAll('.ui-palette-item').length })
    }
    return { open, keys }
  })
  const sorted = times.keys.map(k => k.ms).sort((a, b) => a - b)
  console.log(`run ${run}: open until the tickets are searchable ${times.open.toFixed(0)} ms; a keystroke, drawn: median ${sorted[6].toFixed(1)} ms, worst ${sorted.at(-1).toFixed(1)} ms`)
  console.log('  ' + times.keys.map(k => `${k.query}:${k.rows}`).join(' '))
  await page.close()
}
await browser.close()
// journey.mjs keeps the process up for its walks.
process.exit(0)
