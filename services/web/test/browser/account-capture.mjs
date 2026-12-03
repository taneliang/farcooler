#!/usr/bin/env node
// Captures the Account sheet (ov-1549, ov-1561) at 320, 768 and 1280 px wide,
// in light and dark: twelve devices, this browser's with a 120-character name
// (the most the relay lists, account-web.ts `listed`) and another with one
// long unbroken word, plus installs and runners. Each width is shot with the
// sheet as it opens and with this browser's Remove asking to confirm. The
// sheet is grown to its whole height, and the run fails if anything in it is
// wider than the sheet or the page scrolls sideways.
//
//   ACCOUNT_VIEW_BIN=<target>/debug/examples/account_view_bin node test/browser/account-capture.mjs OUT_DIR
//
// ACCOUNT_VIEW_BIN is crates/client's `account_view_bin` example
// (cargo build -p farcooler-client --example account_view_bin). Chromium
// comes from playwright-core (PLAYWRIGHT_BROWSERS_PATH, or CHROME_PATH).

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { harnessHtml, styles } from '../../scripts/styles.mjs'

const out = resolve(process.argv[2] ?? 'account-shots')
mkdirSync(out, { recursive: true })
const bin = process.env.ACCOUNT_VIEW_BIN
if (!bin) throw new Error('Set ACCOUNT_VIEW_BIN to crates/client’s built account_view_bin example')

const NOW = 1_795_000_000_000
const KEY = 'sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNhLXNoYTItbmlzdHAyNTZAb3BlbnNzaC5jb20= farcooler-web'
const here = `SHA256:${createHash('sha256').update(Buffer.from(KEY.split(' ')[1], 'base64')).digest('base64').replace(/=+$/, '')}`
const LONG = 'Kim’s extremely long-named Chromebook Pro on the third floor of the studio, by the window that looks out over the yard'.slice(0, 120)
const UNBROKEN = 'build-agent-0123456789abcdef0123456789abcdef0123456789abcdef-us-west'
const kinds = ['browser', 'phone', 'mac']
const names = ['Safari on the iMac', 'Kim’s iPhone', 'Studio Mac app', 'Firefox at home', 'Pixel 9', 'Mac mini app', 'Edge on the work laptop', 'iPad Pro', 'MacBook Air app', 'Arc on the MacBook Pro']
const devices = [
  { id: 'd-here', label: LONG, kind: 'browser', fingerprint: here, addedAt: 0, lastSeenAt: NOW - 30_000 },
  { id: 'd-unbroken', label: UNBROKEN, kind: 'phone', fingerprint: 'SHA256:unbroken', addedAt: 0, lastSeenAt: null },
  ...names.map((label, i) => ({ id: `d-${i}`, label, kind: kinds[i % 3], fingerprint: `SHA256:d${i}`, addedAt: 0, lastSeenAt: NOW - (i + 1) * 7_200_000 })),
]
if (devices.length !== 12) throw new Error(`expected 12 devices, have ${devices.length}`)
const overview = {
  email: 'kim.example-with-a-long-address@studio-of-long-names.example.com',
  devices,
  installs: [
    { id: 'i-1', label: 'Kim’s iPhone', kind: 'apple', lastSeenAt: NOW - 3 * 3_600_000 },
    { id: 'i-2', label: 'Pixel 9', kind: 'android', lastSeenAt: NOW - 86_400_000 },
  ],
  runners: [
    { id: 'r-own', label: 'Studio', team: null, lastSeenAt: NOW - 120_000, removable: true, invites: false, pairing: false },
    { id: 'r-team', label: 'Build farm with a rather long name for a runner', team: 'Acme Robotics Platform Team', lastSeenAt: NOW - 600_000, removable: false, invites: true, pairing: false },
    { id: 'p-1', label: 'Old Mac mini', team: null, lastSeenAt: null, removable: true, invites: false, pairing: true },
  ],
}
const view = request => JSON.parse(execFileSync(bin, [], { input: JSON.stringify(request) }).toString())
const views = { loading: view({ overview: null, here: '', now: NOW }), full: view({ overview, here, now: NOW }) }

const bundle = await build({ entryPoints: ['test/browser/account-harness.ts'], bundle: true, write: false, format: 'esm', target: 'es2022', logLevel: 'error' })
const html = harnessHtml()
  .replace(/<link rel="stylesheet" href="\{\{app\.css\}\}"[^>]*>/, () => `<style>${styles().toString()}</style>`)
  .replace(/<script type="module" src="\{\{app\.js\}\}"[^>]*><\/script>/, '')
  // A function, so the bundle's own `$&` and `$'` stay as written.
  .replace('</body>', () => `<script type="module">${bundle.outputFiles[0].text}</script></body>`)

if (html.includes('{{app.css}}') || html.includes('{{app.js}}')) throw new Error('index.html’s stylesheet or script link changed: the harness would draw unstyled')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const problems = []
async function shoot(name, { colorScheme, width, confirm }) {
  const mobile = width < 500
  const context = await browser.newContext({ colorScheme, viewport: { width, height: 900 }, deviceScaleFactor: 2, hasTouch: mobile, isMobile: mobile })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const head = `window.overview = ${JSON.stringify(overview)}; window.views = ${JSON.stringify(views)}; window.keyLine = ${JSON.stringify(KEY)}; window.now = ${NOW}; window.confirm = ${confirm};`
  await page.setContent(html.replace('<head>', () => `<head><script>${head}</script>`))
  await page.waitForFunction(() => window.done === true)
  if (errors.length) throw new Error(`${name}: ${errors.join('\n')}`)
  const drawn = await page.locator('#account').innerText()
  for (const want of [LONG, UNBROKEN, 'This browser', ...(confirm ? ['sign out and back in here'] : [])]) {
    if (!drawn.includes(want)) throw new Error(`${name}: the sheet doesn’t show “${want}”`)
  }
  if ((await page.locator('#account li .account-row-words strong').count()) < 12 + 2 + 3) throw new Error(`${name}: fewer rows than the overview lists`)
  // The whole sheet, in one shot.
  const tall = await page.evaluate(() => document.getElementById('account').scrollHeight + 64)
  await page.setViewportSize({ width, height: Math.max(900, tall) })
  const wide = await page.evaluate(() => {
    const sheet = document.getElementById('account')
    const box = sheet.getBoundingClientRect()
    const found = []
    if (document.documentElement.scrollWidth > innerWidth) found.push(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${innerWidth})`)
    if (sheet.scrollWidth > sheet.clientWidth) found.push(`the sheet scrolls sideways (${sheet.scrollWidth} > ${sheet.clientWidth})`)
    for (const node of sheet.querySelectorAll('*')) {
      const r = node.getBoundingClientRect()
      if (r.width && (r.right > box.right + 0.5 || r.left < box.left - 0.5)) found.push(`${node.tagName.toLowerCase()}.${node.className} “${node.textContent.slice(0, 40)}” spans ${Math.round(r.left)}–${Math.round(r.right)}, sheet ${Math.round(box.left)}–${Math.round(box.right)}`)
      if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible') found.push(`${node.tagName.toLowerCase()}.${node.className} clips its text`)
    }
    return found
  })
  for (const p of wide) problems.push(`${name}: ${p}`)
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: false })
  console.log(name, `${width}×${Math.max(900, tall)}`, wide.length ? 'OVERFLOW' : 'no overflow')
  await context.close()
}
for (const width of [320, 768, 1280]) {
  for (const colorScheme of ['light', 'dark']) {
    await shoot(`account-${width}-${colorScheme}`, { colorScheme, width, confirm: false })
    await shoot(`account-${width}-${colorScheme}-confirm`, { colorScheme, width, confirm: true })
  }
}
await browser.close()
if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
