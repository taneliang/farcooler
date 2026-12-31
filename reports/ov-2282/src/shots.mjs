// The before and after pictures of ov-2282, the chat's head at each size: node shots.mjs BEFORE AFTER OUT, from
// services/native, on two web exports of the app, each made as reports/ov-2255/src/export.sh makes one (a stand-in
// workspace name) and patched as large.py does (`localStorage['fc.big']` draws at 1.3, the most the head grows).
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'
const { chromium } = createRequire(join(process.cwd(), '../web/package.json'))('playwright-core')
const [BEFORE, AFTER, OUT] = process.argv.slice(2).map(p => resolve(p))
mkdirSync(OUT, { recursive: true })
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' }
const serve = async dir => {
  const server = createServer((req, res) => {
    let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
    if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
  }).listen(0, '127.0.0.1')
  await new Promise(done => server.once('listening', done))
  return { origin: `http://127.0.0.1:${server.address().port}`, server }
}
const before = await serve(BEFORE), after = await serve(AFTER)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' })
const SIZES = {
  'small-iphone': { width: 375, height: 667, insets: { top: 20 } },
  iphone: { width: 402, height: 874, insets: { top: 62, bottom: 34 } },
  'duo-folded': { width: 466, height: 678, insets: { left: 84, bottom: 21 } },
  'duo-open': { width: 669, height: 951, insets: { top: 24, bottom: 21 } },
  'duo-side': { width: 951, height: 669, insets: { right: 84, bottom: 21 } },
  ipad: { width: 834, height: 1194, insets: { top: 24, bottom: 20 } },
  'mac-window': { width: 1280, height: 832, insets: {} },
}
const ROWS = [['light', 'waiting'], ['dark', 'waiting'], ['light', 'none waiting'], ['dark', 'none waiting'], ['light', 'waiting, large text', true], ['light', 'none waiting, large text', true]]
async function shot({ width, height, insets }, origin, [scheme, what, big]) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  const page = await context.newPage(), cdp = await context.newCDPSession(page), errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(([quiet, big]) => {
    localStorage.setItem('fc.look', 'ios')
    if (quiet) localStorage.setItem('fc.quiet', 'needs')
    if (big) localStorage.setItem('fc.big', '1')
  }, [what.startsWith('none'), !!big])
  await page.goto(`${origin}/orchestrator`)
  await page.getByTestId('nav-Needs').waitFor({ state: 'attached', timeout: 60000 })
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0, ...insets } })
  await page.setViewportSize({ width, height: height - 1 }); await page.setViewportSize({ width, height }); await page.waitForTimeout(600)
  // Over the work, where it has its grabber: to the lists, and back up from the strip.
  await page.getByTestId('to-work').tap(); await page.waitForTimeout(600)
  await page.getByTestId('strip-chat').filter({ visible: true }).tap()
  await page.getByTestId('chat-grabber').waitFor(); await page.waitForTimeout(600)
  const head = await page.getByTestId('chat-head').boundingBox()
  // Where each part's middle is, and where its words sit: what one line shares.
  const at = await page.evaluate(() => {
    const find = id => document.querySelector(`[data-testid="${id}"]`)
    const box = n => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(v => +v.toFixed(1)) }
    const baseline = n => { const mark = document.createElement('span'); mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'; n.append(mark); const y = mark.getBoundingClientRect().top; mark.remove(); return +y.toFixed(1) }
    const words = id => [...find(id).querySelectorAll('[dir="auto"]')].filter(n => !n.parentElement.closest('[aria-hidden="true"]') && !n.hasAttribute('aria-hidden'))
    const [title, name] = words('chat-whom')
    return { title: title && baseline(title), name: name && baseline(name), count: find('to-work-count') && baseline(find('to-work-count')), whom: box(find('chat-whom')), button: box(find('chat-button')), grabber: find('chat-grabber') && box(find('chat-grabber').firstElementChild) }
  })
  const png = await page.screenshot({ clip: { x: 0, y: 0, width, height: head.height + 36 } })
  if (errors.length) throw new Error(errors.join(' '))
  await context.close()
  return { png, at, tall: head.height + 36 }
}
for (const [name, size] of Object.entries(SIZES)) {
  const rows = []
  for (const row of ROWS) {
    const [was, is] = [await shot(size, before.origin, row), await shot(size, after.origin, row)]
    rows.push({ label: `${row[0]}, ${row[1]}`, was, is })
    console.log(name, row[0], row[1], JSON.stringify(is.at))
  }
  const wide = size.width > 700
  const page = await browser.newPage({ viewport: { width: wide ? size.width : size.width * 2 + 16, height: 400 }, deviceScaleFactor: wide ? 1 : 1.5 })
  const img = (shot, label) => `<div style="width:${size.width}px"><div style="height:22px;line-height:22px">${label}</div><img style="display:block;width:${size.width}px;height:${shot.tall}px;outline:1px solid #ccc" src="data:image/png;base64,${shot.png.toString('base64')}"></div>`
  await page.setContent(`<body style="margin:0;background:#fff;font:13px sans-serif">${rows.map(r => `<div style="display:flex;flex-direction:${wide ? 'column' : 'row'};gap:${wide ? 2 : 16}px;margin-bottom:10px">${img(r.was, `before · ${r.label}`)}${img(r.is, `after · ${r.label}`)}</div>`).join('')}</body>`)
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true })
  await page.close()
}
await browser.close(); before.server.close(); after.server.close()
