#!/usr/bin/env node
// Every screen and state of the app that no CI picture has (ov-2283), at each device's size, light and dark: the app's own
// web export on its sample data, in headless Chromium. Not a device: the system's bars, glass and menus are stand-ins.
//
//   cd services/native && npm ci && ../../crates/web/test-module.sh WASM && node scripts/core-module.mjs --from WASM
//   npx expo export --platform web --output-dir DIR
//   node ../../reports/ov-2283/src/shots.mjs DIR OUT [--only REGEX]
//
// Some states never come with sample data. They are asked for by changing the served bundle, not the app: nothing read yet
// (`loading`), a lost runner (`lost`, `waits`), and the Mac's first screen (`welcome`). It fails if a change finds nothing
// to change. rows.json has the height of every row of one line of words.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

const { chromium } = createRequire(new URL('../../../services/web/package.json', import.meta.url))('playwright-core')
const dir = resolve(process.argv[2]), out = resolve(process.argv[3])
const only = new RegExp(process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '')
mkdirSync(out, { recursive: true })

const CHANGES = [
  [/queueMicrotask\(\(\)=>this\.send\(/g, all => `window.__is==='loading'||${all}`],
  [/\.saidOf=function\((\w+)\)\{/g, (all) => `${all}if(window.__is==='lost')return{line:'No network path to the runner. Trying again in 8\u00a0s.',waits:false,spins:false};if(window.__is==='waits')return{line:'This phone has no current key for the runner. Connect to use your passkey.',waits:true,spins:false};`],
  [/\(0,(\w+)\.welcomes\)\(/g, (_, from) => `(window.__is==='welcome'?()=>true:${from}.welcomes)(`],
]
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' }
const bodies = new Map(), changed = CHANGES.map(() => 0)
const body = path => {
  if (!bodies.has(path)) bodies.set(path, extname(path) !== '.js' ? readFileSync(path)
    : CHANGES.reduce((text, [what, to], i) => text.replace(what, (...all) => { changed[i]++; return to(...all) }), readFileSync(path, 'utf8')))
  return bodies.get(path)
}
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body(path))
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const origin = `http://127.0.0.1:${server.address().port}`

const SIZES = { phone: [402, 874], 'duo-folded': [466, 678], 'duo-open': [951, 669], 'ipad-11': [834, 1210], 'ipad-13': [1376, 1032], mac: [1280, 800] }
const tab = name => page => page.getByTestId(`ticket-tab-${name}`).first().tap()
const named = name => page => page.getByRole('button', { name }).first().tap({ timeout: 4000 })
/// Where it is, what is pressed there, and what is changed (`is`) or how little the sample data has (`quiet`).
const SCREENS = {
  home: { at: 'home' }, plan: { at: 'plan' }, needs: { at: 'needs' }, board: { at: 'board' }, landings: { at: 'landings' },
  runner: { at: 'runner' }, account: { at: 'account' }, chat: { at: 'orchestrator' },
  device: { at: 'home', press: page => page.getByTestId('home-Device').tap() },
  'landing-opened': { at: 'landings', press: named(/^Failed · ov-1958/) },
  activity: { at: 'ticket/t-1951' }, 'ticket-quiet': { at: 'ticket/t-1949', press: tab('terminal') },
  ...Object.fromEntries(['terminal', 'brief', 'changes'].map(name => [name, { at: 'ticket/t-1951', press: tab(name) }])),
  'ticket-menu': { at: 'ticket/t-1951', press: named(/^More/) },
  ...Object.fromEntries(['needs', 'board', 'landings', 'home'].map(at => [`${at}-empty`, { at, quiet: 'all' }])),
  ...Object.fromEntries(['needs', 'board', 'landings', 'plan', 'orchestrator', 'ticket/t-1951'].map(at => [`${at.split('/')[0]}-loading`, { at, is: 'loading' }])),
  'needs-lost': { at: 'needs', is: 'lost' }, 'board-waits': { at: 'board', is: 'waits' }, 'chat-lost': { at: 'orchestrator', is: 'lost' },
  welcome: { at: 'home', is: 'welcome' },
}

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
const rows = {}, failures = []
const jobs = Object.entries(SIZES).flatMap(([size, box]) => ['light', 'dark'].flatMap(look => Object.entries(SCREENS).map(([screen, how]) => ({ size, box, look, screen, ...how }))))
  .filter(({ size, look, screen }) => only.test(`${size}-${screen}-${look}`))
async function take({ size, box: [width, height], look, screen, at, press, is, quiet }) {
  const name = `${size}-${screen}-${look}`
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: look, hasTouch: true, isMobile: true, deviceScaleFactor: 1.5 })
  try {
    const page = await context.newPage()
    await page.addInitScript(([is, quiet]) => { window.__is = is; if (quiet) localStorage.setItem('fc.quiet', quiet) }, [is, quiet])
    await page.goto(`${origin}/${at}`)
    await page.waitForFunction(() => document.body.innerText.trim().length > 4, null, { timeout: 20_000 })
    // A lost connection is said once it has been lost for three seconds (src/connection.ts).
    await page.waitForTimeout(is === 'lost' || is === 'waits' ? 3800 : 500)
    if (press) { await press(page); await page.waitForTimeout(700) }
    await page.screenshot({ path: join(out, `${name}.png`) })
    // A row of one line: its words' box is one line high.
    rows[name] = await page.evaluate(() => [...document.querySelectorAll('[role="button"], [role="link"]')].filter(n => n.checkVisibility()).map(n => { const r = n.getBoundingClientRect(); return { words: n.textContent.slice(0, 30), h: Math.round(r.height * 10) / 10, w: Math.round(r.width) } }).filter(r => r.w > 200))
  } catch (error) { failures.push(`${name}: ${String(error.message).split('\n')[0]}`) } finally { await context.close() }
}
await Promise.all(Array.from({ length: 10 }, async () => { for (let job; (job = jobs.shift());) await take(job) }))
await browser.close()
server.close()
writeFileSync(join(out, 'rows.json'), JSON.stringify(rows, null, 1))
assert.ok(changed.every(Boolean), `a change found nothing to change: ${changed}`)
if (failures.length) { console.error(failures.join('\n')); process.exit(1) }
console.log(`ov-2283: ${Object.keys(rows).length} pictures`)
