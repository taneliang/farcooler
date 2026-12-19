#!/usr/bin/env node
// The built client in WebKit as an iPhone's Home Screen app, at 320 and 390 px,
// and in a desktop window:
//
// - the first open offers one Turn On Notifications step, which asks iOS from
//   the tap and not before (ov-1614);
// - the pages that need the passkey show their words first, and ask for a
//   touch only from their own button (ov-1616);
// - the browser registers itself as "Safari on iPhone" (ov-1615);
//
// with long runner names on the pages that name one, and nothing wider than
// the page.
//
//   ./build.sh --channel canary --build dev
//   node test/browser/phone-capture.mjs OUT_DIR
//
// WebKit comes from playwright-core. `navigator.standalone`, the push APIs and
// the passkey are stood in: Playwright has no Home Screen and no push, so what
// iOS itself shows is checked only on a phone.

import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'
import { devices, webkit } from 'playwright-core'

import { edit, passkeyParts, removeScratch, router, softPasskey, statusSays } from './walk-parts.mjs'

const out = resolve(process.argv[2] ?? 'phone-shots')
mkdirSync(out, { recursive: true })
const dist = resolve('dist')
const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
const origin = `https://${HOST}`

const scratch = mkdtempSync(join(tmpdir(), 'fc-phone-'))
const bundled = join(scratch, 'shell-server.mjs')
await build({ entryPoints: ['test/browser/shell-server.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'error' })
const { shellHandler } = await import(pathToFileURL(bundled).href)

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const LONG = 'kims-extremely-long-named-build-machine-0123456789abcdef in the studio basement'.padEnd(80, 'x').slice(0, 80)

/// What iOS gives a Home Screen app, as far as the page asks. Each ask for
/// permission records whether it came inside a tap.
function homeScreen() {
  Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
  globalThis.__asks = []
  let tapped = false
  addEventListener('click', () => { tapped = true; setTimeout(() => (tapped = false), 0) }, true)
  let subscription = null
  const registration = { pushManager: { getSubscription: async () => subscription, subscribe: async () => (subscription = { endpoint: 'https://web.push.apple.com/abc', unsubscribe: async () => true }) } }
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: async () => registration, getRegistration: async () => registration, ready: Promise.resolve(registration) } })
  globalThis.PushManager = function PushManager() {}
  globalThis.Notification = { permission: 'default', requestPermission: async () => { globalThis.__asks.push(tapped); return (globalThis.Notification.permission = 'granted') } }
}

const problems = []
const check = (ok, what) => ok || problems.push(what)
const browser = await webkit.launch()
const sizes = [
  { name: '320', viewport: { width: 320, height: 568 }, phone: true },
  { name: '390', viewport: { width: 390, height: 844 }, phone: true },
  { name: 'desktop', viewport: { width: 1280, height: 800 }, phone: false },
]
for (const size of sizes) {
  const labels = []
  const reports = { csp: [] }
  const handle = shellHandler(path => { try { return readFileSync(join(dist, path)) } catch { return null } }, reports)
  const relay = async request => {
    const path = new URL(request.url).pathname
    if (path === '/api/relay/account/web-push/key') return Response.json({ key: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U', enrolled: false })
    if (path === '/api/relay/account/web-push/add') return Response.json({ ok: true })
    if (path === '/api/relay/directory/devices/register') labels.push((await request.clone().json()).label)
    return handle(request)
  }
  const context = await browser.newContext(size.phone
    ? { ...devices['iPhone 14'], userAgent: IPHONE, viewport: size.viewport, screen: size.viewport }
    : { viewport: size.viewport })
  await context.route(`${origin}/**`, router(relay, brotliDecompressSync))
  await context.addInitScript(softPasskey, { ...(await passkeyParts()), origin, rpId: HOST })
  if (size.phone) await context.addInitScript(homeScreen)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const touches = () => page.evaluate(() => globalThis.__touches)
  const asks = () => page.evaluate(() => globalThis.__asks ?? [])
  const shot = async name => {
    const over = await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('.g-shell, .page, .page-body')].map(e => e.scrollWidth - e.clientWidth)])
    check(over.every(n => n <= 0), `${name} at ${size.name} is wider than the page: ${over}`)
    await page.screenshot({ path: join(out, `${name}-${size.name}.png`) })
  }
  const invite = page.locator('.ui-toast[data-notice="notify"]')

  await page.goto(origin)
  await statusSays(page, 'Make a passkey')
  if (size.phone) {
    await invite.waitFor({ state: 'visible', timeout: 10_000 })
    check((await asks()).length === 0, `${size.name}: permission was asked before any tap`)
    await shot('notify-step')
    const on = invite.locator('.ui-button', { hasText: 'Turn On Notifications' })
    const box = await on.boundingBox()
    check(box && box.height >= 44 && box.y + box.height <= size.viewport.height, `${size.name}: Turn On Notifications isn’t a full tap target on the first screen: ${JSON.stringify(box)}`)
    await on.click()
    await invite.waitFor({ state: 'hidden', timeout: 5_000 })
    check(JSON.stringify(await asks()) === '[true]', `${size.name}: the ask wasn’t made once, from the tap: ${JSON.stringify(await asks())}`)
  } else {
    await page.waitForTimeout(500)
    check(await invite.isHidden(), 'a desktop tab was offered the Home Screen step')
  }

  // Registering: the words, then nothing until the button.
  await page.click('#status-action')
  await statusSays(page, 'Select Register This Browser')
  await page.waitForTimeout(1500)
  check((await touches()) === 0, `${size.name}: the passkey was asked before Register This Browser`)
  await shot('register')
  await page.click('#status-action')
  await page.waitForSelector('#door:not([hidden]), #runners:not([hidden])', { timeout: 30_000 })
  check((await touches()) === 1, `${size.name}: registering cost ${await touches()} touches`)
  if (size.phone) check(labels.join() === 'Safari on iPhone', `${size.name}: registered as ${labels}`)

  // A long-named runner, on the page that offers to connect to it: no touch.
  await edit(page, { runners: [{ id: 'r1', label: LONG, user: 'u', host_key: 'SHA256:x', token: 't', why: '' }] })
  await page.reload()
  await statusSays(page, 'Connect to kims')
  await page.waitForTimeout(1500)
  check((await touches()) === 0, `${size.name}: the passkey was asked before Connect`)
  if (size.phone) check(await invite.isHidden(), `${size.name}: the notification step came back`)
  await shot('connect-to')

  // The comparison and join pages' words, drawn over the real markup and styles.
  for (const [screen, fill] of [
    ['compare', () => {
      document.getElementById('compare-title').textContent = 'Does your runner’s terminal show this code?'
      document.getElementById('compare-code').textContent = '482 913'
      document.getElementById('compare-passkey').hidden = false
    }],
    ['join', long => {
      document.getElementById('join-title').textContent = `Join Your Teammate’s Runner “${long}”?`
      document.getElementById('join-detail').textContent = 'This code says sam@example.com added this device to their runners.'
      document.getElementById('join-passkey').hidden = false
    }],
  ]) {
    await page.evaluate(id => {
      for (const s of ['status', 'compare', 'join']) document.getElementById(s).toggleAttribute('hidden', s !== id)
    }, screen)
    await page.evaluate(fill, LONG)
    await shot(screen)
  }
  check(errors.length === 0, `${size.name}: page errors: ${errors.join('; ')}`)
  await context.close()
}
await browser.close()
removeScratch(scratch)
if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log(`phone-capture: ok, screenshots in ${out}`)
