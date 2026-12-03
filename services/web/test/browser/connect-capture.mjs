#!/usr/bin/env node
// Captures Connect a Runner and Add Runner (ov-1612) at 320, 768 and 1280 px
// wide, in light and dark: the code field empty, the runner asking (an
// 80-character name with an unbroken word, from another country than this
// browser), Connect Runner done, a wrong code, and Add Runner's two steps
// with long-named runners not set up here. The run fails if anything is wider
// than the page, or the page scrolls sideways.
//
//   WEB_WASM_DIR=<built crates/web wasm directory> node test/browser/connect-capture.mjs OUT_DIR
//
// The words are Rust's (crates/client `enroll_view`), drawn by the real wasm
// module, so a long name is measured in the sentences the page will show.
//
// Chromium comes from playwright-core (PLAYWRIGHT_BROWSERS_PATH, or CHROME_PATH).

import { mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { harnessHtml, styles } from '../../scripts/styles.mjs'

const out = resolve(process.argv[2] ?? 'connect-shots')
mkdirSync(out, { recursive: true })

const NOW = 1_795_000_000_000
// nameOf's most: 80 characters, one of them an unbroken run.
const LONG = 'kims-extremely-long-named-build-machine-0123456789abcdef in the studio basement'.padEnd(80, 'x').slice(0, 80)
const look = { status: 200, body: { name: LONG, place: 'Frankfurt am Main, DE', country: 'DE', createdAt: NOW - 3 * 60_000, expiresAt: NOW + 7 * 60_000, here: 'SG' } }
const confirm = { status: 200, body: { ok: true, name: LONG } }
const wrong = { status: 404, body: { error: 'not found' } }
const unenrolled = [
  { name: LONG, lastSeenAt: NOW - 3 * 3_600_000, connectedFrom: 'Frankfurt am Main, DE' },
  { name: 'studio', lastSeenAt: null, connectedFrom: null },
]
const joinCommand = `farcooler-canary join ${'fcj1'.padEnd(420, 'Ab3x')}`

const wasmDir = process.env.WEB_WASM_DIR
if (!wasmDir) throw new Error('Set WEB_WASM_DIR to the built crates/web wasm directory')
const wasm = readFileSync(join(wasmDir, 'farcooler_web.wasm'))
const bundle = await build({ alias: { 'fc-web': resolve(wasmDir, 'farcooler_web.js') }, entryPoints: ['test/browser/connect-harness.ts'], bundle: true, write: false, format: 'esm', target: 'es2022', logLevel: 'error' })
const origin = 'https://connect.test'
const html = harnessHtml()
  .replace(/<link rel="stylesheet" href="\{\{app\.css\}\}"[^>]*>/, () => `<style>${styles().toString()}</style>`)
  .replace(/<script type="module" src="\{\{app\.js\}\}"[^>]*><\/script>/, '')
  .replace('</body>', () => `<script type="module">${bundle.outputFiles[0].text}</script></body>`)
if (html.includes('{{app.css}}') || html.includes('{{app.js}}')) throw new Error('index.html’s stylesheet or script link changed: the harness would draw unstyled')

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const problems = []
const wants = {
  empty: ['Connect a Runner', 'farcooler-canary runner connect'],
  asking: [LONG, 'Requested 3 minutes ago from Frankfurt am Main, DE.', 'You’re in SG, not DE', 'will be able to send notifications', 'Connect Runner'],
  done: [`Now answer y on ${LONG}`, 'doesn’t let any browser in', 'Add This Browser'],
  refused: ['That code didn’t work.', 'farcooler-canary runner connect'],
  'add-runner': ['1. Connect It to Your Account', '2. Open It From This Browser', 'farcooler-canary runner connect', 'Connected from Frankfurt am Main, DE', LONG],
}
async function shoot(stage, colorScheme, width) {
  const name = `connect-${stage}-${width}-${colorScheme}`
  const mobile = width < 500
  const context = await browser.newContext({ colorScheme, viewport: { width, height: 900 }, deviceScaleFactor: 2, hasTouch: mobile, isMobile: mobile })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const answers = stage === 'refused' ? { look: wrong, confirm } : { look, confirm }
  const head = `window.stage = ${JSON.stringify(stage)}; window.look = ${JSON.stringify(answers.look)}; window.confirm = ${JSON.stringify(answers.confirm)}; window.now = ${NOW}; window.unenrolled = ${JSON.stringify(unenrolled)}; window.joinCommand = ${JSON.stringify(joinCommand)};`
  await context.route(origin + '/**', route => {
    if (new URL(route.request().url()).pathname === '/farcooler_web.wasm') return route.fulfill({ contentType: 'application/wasm', body: wasm })
    return route.fulfill({ contentType: 'text/html', body: html.replace('<head>', () => `<head><script>${head}</script>`) })
  })
  await page.goto(origin + '/')
  await page.waitForFunction(() => window.done === true)
  if (errors.length) throw new Error(`${name}: ${errors.join('\n')}`)
  const section = stage === 'add-runner' ? '#runner-add' : '#connect'
  const drawn = await page.locator(section).innerText()
  for (const want of wants[stage]) if (!drawn.includes(want)) problems.push(`${name}: doesn’t show “${want}”`)
  if (stage === 'empty' && (await page.locator('#connect-code').inputValue()) !== '') problems.push(`${name}: the code field isn’t empty`)
  if (stage === 'asking' && !(await page.locator('#connect-origin').evaluate(e => e.classList.contains('warn')))) problems.push(`${name}: another country isn’t a warning`)
  const tall = await page.evaluate(s => document.querySelector(s).scrollHeight + 120, section)
  await page.setViewportSize({ width, height: Math.max(900, tall) })
  const wide = await page.evaluate(s => {
    const found = []
    if (document.documentElement.scrollWidth > innerWidth) found.push(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${innerWidth})`)
    for (const node of document.querySelector(s).querySelectorAll('*')) {
      const r = node.getBoundingClientRect()
      if (r.width && (r.right > innerWidth + 0.5 || r.left < -0.5)) found.push(`${node.tagName.toLowerCase()}#${node.id}.${node.className} “${node.textContent.slice(0, 40)}” spans ${Math.round(r.left)}–${Math.round(r.right)}`)
      if (node.scrollWidth > node.clientWidth + 1 && !['visible', 'auto', 'scroll'].includes(getComputedStyle(node).overflowX)) found.push(`${node.tagName.toLowerCase()}#${node.id} clips its text`)
    }
    return found
  }, section)
  for (const p of wide) problems.push(`${name}: ${p}`)
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true })
  console.log(name, wide.length ? 'OVERFLOW' : 'no overflow')
  await context.close()
}
for (const stage of Object.keys(wants)) for (const width of [320, 768, 1280]) for (const scheme of ['light', 'dark']) await shoot(stage, scheme, width)
await browser.close()
if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
