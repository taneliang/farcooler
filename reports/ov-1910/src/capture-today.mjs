// Today's Glacier at the widths of the devices (ov-1910): the real frame, stylesheets and
// screens of ov-1751's mock content, as services/web/test/browser/frame-harness.tsx draws
// them. Needs, Board, Landings, Plan and the phone's Home (the orchestrator), at each size,
// light and dark. Run from services/web:
//
//   node ../../reports/ov-1910/src/capture-today.mjs --out ../../reports/ov-1910/today
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const web = f => import(pathToFileURL(resolve(f)).href)
const { chromium } = await web('node_modules/playwright-core/index.mjs')
const { build } = await web('node_modules/esbuild/lib/main.js')
const { SPRITE } = await web('scripts/sprite.mjs')
const { styles } = await web('scripts/styles.mjs')

const out = resolve(process.argv[process.argv.indexOf('--out') + 1])
mkdirSync(out, { recursive: true })

// name, width, height (CSS px; iPhone Duo's are WebKit's, Safari 27.1 post; iPads' ios-resolution.com)
export const SIZES = [
  ['duo-outer-portrait', 382, 580], ['duo-outer-landscape', 594, 368], ['duo-inner-portrait', 669, 867],
  ['ipad-mini-portrait', 744, 1133], ['ipad-11-portrait', 834, 1210], ['duo-inner-landscape', 951, 585],
  ['ipad-mini-landscape', 1133, 744], ['ipad-11-landscape', 1210, 834], ['ipad-13-landscape', 1376, 1032],
]
const SCREENS = [['needs', '?view=needs&workspace=w'], ['board', '?view=board&workspace=w'], ['plan', '?view=plan&workspace=w'], ['landings', '?view=landings&workspace=w'], ['home', '?view=home&workspace=w']]

const bundle = await build({
  entryPoints: ['test/browser/frame-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://today.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }\n.g-composer { flex: none; padding: var(--sp-3); } .g-composer textarea { width: 100%; box-sizing: border-box; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/frame.js; style-src 'self'; img-src data:`

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const notes = []
for (const scheme of ['light', 'dark']) {
  for (const [size, width, height] of SIZES) {
    const touch = width < 1300
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, reducedMotion: 'reduce', deviceScaleFactor: 1, hasTouch: touch, isMobile: false })
    await context.route(origin + '/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/frame.js') return route.fulfill({ contentType: 'text/javascript', body: script })
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: css })
      return route.fulfill({ contentType: 'text/html', body: html, headers: { 'content-security-policy': csp } })
    })
    for (const [screen, query] of SCREENS) {
      const page = await context.newPage()
      await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'iPad' }))
      await page.goto(origin + '/' + query)
      await page.waitForFunction(() => window.__frame?.ready, undefined, { timeout: 60_000 })
      await page.waitForTimeout(700)
      const facts = await page.evaluate(() => ({
        sideways: document.documentElement.scrollWidth > innerWidth + 1,
        sidebar: document.querySelector('.g-sidebar')?.dataset.mode ?? 'none',
        pane: document.querySelector('.g-pane')?.dataset.mode ?? 'none',
        tabbar: !!document.querySelector('.g-tabbar'),
        page: Math.round(document.querySelector('.g-page')?.getBoundingClientRect().width ?? 0),
      }))
      notes.push({ scheme, size, width, height, screen, ...facts })
      await page.screenshot({ path: join(out, `${screen}-${size}-${scheme}.png`) })
      await page.close()
    }
    await context.close()
  }
}
await browser.close()
writeFileSync(join(out, 'facts.json'), JSON.stringify(notes, null, 1))
console.log(notes.filter(n => n.scheme === 'light' && n.screen === 'board').map(n => `${n.size} ${n.width}: sidebar ${n.sidebar}, pane ${n.pane}, tabbar ${n.tabbar}, page ${n.page}px, sideways ${n.sideways}`).join('\n'))
