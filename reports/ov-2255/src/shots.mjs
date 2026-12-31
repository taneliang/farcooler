// The before and after pictures of ov-2255, each with the lines that can be read counted: node shots.mjs BEFORE AFTER OUT, from
// services/native, on two exports made with export.sh.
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
const DEVICES = {
  'duo-open': { width: 951, height: 669, insets: { right: 84, bottom: 21 }, keyboard: 285, look: 'ios' },
  'duo-folded': { width: 466, height: 678, insets: { left: 84, bottom: 21 }, keyboard: 290, look: 'ios' },
  'small-iphone': { width: 375, height: 667, insets: { top: 20 }, keyboard: 260, look: 'ios' },
  'android-phone': { width: 411, height: 914, insets: { top: 32, bottom: 24 }, keyboard: 320, look: 'android' },
}
// Long, as an orchestrator's words are: lines all the way up, so that what is counted is the room, not where a gap falls.
const SAID = 'check the build, then say what is left to land before tonight and why it is waiting. '.repeat(16).trim()
async function shot(d, origin, scheme, up) {
  const { width, height, insets, keyboard, look } = d
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: true, isMobile: true, deviceScaleFactor: 1.5 })
  const page = await context.newPage(), cdp = await context.newCDPSession(page), errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(look => localStorage.setItem('fc.look', look), look)
  await page.goto(`${origin}/orchestrator`)
  await page.getByTestId('nav-Needs').waitFor({ state: 'attached', timeout: 60000 })
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0, ...insets } })
  await page.evaluate(k => localStorage.setItem('fc.keyboard', String(k)), keyboard)
  await page.setViewportSize({ width, height: height - 1 }); await page.setViewportSize({ width, height }); await page.waitForTimeout(500)
  await page.evaluate(tall => {
    for (const p of document.querySelectorAll('[data-testid="above-keyboard"]')) { p.style.paddingBottom = '0px'; p.style.paddingBottom = `${Math.max(0, tall - (innerHeight - p.getBoundingClientRect().bottom))}px` }
    document.body.insertAdjacentHTML('beforeend', `<div id="keyboard" style="position:fixed;left:0;right:0;bottom:0;height:${tall}px;background:#9aa0a8;z-index:99999"></div>`)
  }, keyboard)
  await page.waitForTimeout(500)
  const thread = page.getByTestId('pane-thread').filter({ visible: true })
  for (let n = 1; n <= 3; n++) {
    await page.getByTestId('pane-box').filter({ visible: true }).fill(`Message ${n}: ${SAID}`)
    await page.getByTestId('pane-send').filter({ visible: true }).tap()
    await thread.getByText('Delivered').first().waitFor()
    await page.waitForTimeout(400)
  }
  await page.evaluate(() => document.activeElement?.blur?.())
  await thread.evaluate(n => { n.scrollTop = 0 }); await page.waitForTimeout(400)
  // Further up, over a line's height of scrolling, as one place may cut a line at each end and the next none.
  const pngs = [], counts = []
  for (const by of up ? [95, 99, 103, 107, 111, 115] : [0]) {
    await thread.evaluate((n, by) => { n.scrollTop = -by; if (by && !n.scrollTop) n.scrollTop = by }, by); await page.waitForTimeout(300)
    const png = await page.screenshot()
    // A line's contrast, in the picture's own pixels: its letters against what is round them.
    const lines = await page.evaluate(async ([src, keyboard]) => {
      const image = new Image(); image.src = src; await image.decode()
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height
      const g = canvas.getContext('2d', { willReadFrequently: true }); g.drawImage(image, 0, 0)
      const k = image.width / innerWidth
      const lum = (r, gr, b) => [r, gr, b].map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0)
      const thread = [...document.querySelectorAll('[data-testid="pane-thread"]')].find(n => n.getClientRects().length)
      // What is drawn solid over the conversation: the head's plates (before, its words and button), and the box's.
      const solid = [], all = id => [...document.querySelectorAll(`[data-testid="${id}"]`)]
      for (const id of ['chat-whom', 'chat-button', 'pane-field', 'pane-attach']) solid.push(...all(id).map(n => n.getBoundingClientRect()))
      if (!all('chat-whom').length) solid.push(...all('chat-title').map(n => n.getBoundingClientRect()))
      const found = []
      const walk = document.createTreeWalker(thread, NodeFilter.SHOW_TEXT)
      while (walk.nextNode()) {
        const text = walk.currentNode; if (!text.textContent.trim()) continue
        const range = document.createRange(); range.selectNodeContents(text)
        const seenTops = []
        for (const r of range.getClientRects()) {
          if (r.width < 8 || seenTops.some(t => Math.abs(t - r.top) < 4)) continue
          seenTops.push(r.top)
          const mid = r.top + r.height / 2
          if (mid < 0 || mid > innerHeight - keyboard) continue
          // The longest part of it that nothing solid lies on.
          let clear = [[r.left, r.right]]
          for (const s of solid) if (s.width && r.top + 3 < s.bottom && r.bottom - 3 > s.top) clear = clear.flatMap(([a, b]) => [[a, Math.min(b, s.left)], [Math.max(a, s.right), b]].filter(([a, b]) => b > a))
          const [from, to] = clear.sort((a, b) => b[1] - b[0] - a[1] + a[0])[0] ?? [0, 0], share = (to - from) / r.width
          if (share < 0.5) continue
          const x = Math.round(from * k), y = Math.round((r.top + 2) * k), w = Math.round((to - from) * k), h = Math.round((r.height - 4) * k)
          if (y < 0 || y + h > (innerHeight - keyboard) * k || h < 4) continue
          const data = g.getImageData(x, y, w, h).data, l = []
          for (let i = 0; i < data.length; i += 4) l.push(lum(data[i], data[i + 1], data[i + 2]))
          l.sort((a, b) => a - b)
          const at = q => l[Math.floor(q * (l.length - 1))]
          if ((at(0.97) + 0.05) / (at(0.03) + 0.05) >= 2.5) found.push(share)
        }
      }
      return found
    }, [`data:image/png;base64,${png.toString('base64')}`, keyboard])
    pngs.push(png); counts.push(lines)
  }
  if (errors.length) throw new Error(errors.join(' '))
  await context.close()
  const mean = of => +(counts.reduce((sum, lines) => sum + of(lines), 0) / counts.length).toFixed(1)
  return { png: pngs[0], seen: mean(lines => lines.length), whole: mean(lines => lines.filter(share => share > 0.99).length) }
}
await Promise.all(Object.entries(DEVICES).map(async ([name, d]) => {
  const panels = [['before, at rest', before, 'light', false], ['before, further up', before, 'light', true], ['after, at rest', after, 'light', false], ['after, further up', after, 'light', true], ['after, further up, dark', after, 'dark', true]]
  const got = []
  for (const [label, from, scheme, up] of panels) {
    const s = await shot(d, from.origin, scheme, up)
    got.push({ label, ...s })
    console.log(`${name} | ${label}: ${s.seen} lines in view, ${s.whole} of them whole`)
  }
  const page = await browser.newPage({ viewport: { width: panels.length * (d.width + 16) - 16, height: d.height + 28 } })
  await page.setContent(`<body style="margin:0;background:#fff;display:flex;gap:16px;font:13px sans-serif">${got.map(g => `<div style="width:${d.width}px"><div style="height:28px;line-height:28px">${g.label}: ${g.seen} lines in view, ${g.whole} whole</div><img style="display:block;width:${d.width}px" src="data:image/png;base64,${g.png.toString('base64')}"></div>`).join('')}</body>`)
  await page.screenshot({ path: join(OUT, `${name}.png`) })
  await page.close()
}))
await browser.close(); before.server.close(); after.server.close()
