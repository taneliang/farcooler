// Draws every mockup: node render.mjs [direction] with MOCK_NPM and CHROME set (README.md).
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { base, DEVICES, files } from './kit.mjs'

const { chromium } = await import(pathToFileURL(join(process.env.MOCK_NPM, 'playwright-core_1.64.1/package/index.mjs')))
const OUT = process.env.MOCK_OUT ?? new URL('..', import.meta.url).pathname
const only = process.argv[2]
const face = (name, file, w = '100 900') => `@font-face{font-family:'${name}';font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(file).toString('base64')})}`
const fonts = face('Inter', files.inter) + face('Roboto', files.roboto) + face('Figtree', files.figtree) + face('Plex', files.plex) + face('PlexMono', files.plexmono)
const SCREENS = ['home', 'needs', 'ticket', 'board', 'orch']
const DARK = ['needs', 'orch']
const browser = await chromium.launch({ executablePath: process.env.CHROME,
  // Without a GPU path the headless browser skips the blur behind rounded glass.
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
let bad = 0
await Promise.all(['floe', 'signal', 'instrument'].filter(d => !only || only === d).map(async (d, at) => {
  const dir = await import(`./${d}.mjs`)
  const jobs = [
    ...['iphone', 'android', 'web'].flatMap(p => [...SCREENS.map(s => [p, s, 'light']), ...DARK.map(s => [p, s, 'dark'])]),
    ...['ipad', 'atab'].flatMap(p => [[p, 'needs', 'light'], [p, 'needs', 'dark']]),
  ]
  const out = join(OUT, d)
  mkdirSync(out, { recursive: true })
  const page = await browser.newPage({ deviceScaleFactor: 2 })
  for (const [p, s, mode] of jobs) {
    const { w, h } = DEVICES[p]
    await page.setViewportSize({ width: w, height: h })
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${fonts}${base}${dir.css}</style><div class="screen ${d} ${p} ${mode} s-${s}" style="width:${w}px;height:${h}px">${dir.screen(p, s)}</div>`)
    await page.evaluate(() => document.fonts.ready)
    // Nothing may run past its box, no word may be cut, and every word has 4.5:1 on what is behind it (3:1 at 24 px).
    const wrong = await page.evaluate(() => {
      const out = [], say = (why, e) => out.push(`${why} ${e.className || e.tagName}: ${e.textContent.trim().slice(0, 30)}`)
      for (const e of document.querySelectorAll('.btn,.tab,.it,.seg span,.tabs > span,.steps span,.st,.t,.b,h1,h2,h3,.m')) if (e.scrollWidth > e.clientWidth + 1 && !e.matches('.cut') && !e.querySelector('.cut') && getComputedStyle(e).display !== 'inline') say('cut', e)
      for (const e of document.querySelectorAll('.screen *')) if (!e.closest('svg,.homebar') && e.parentElement && e.getBoundingClientRect().right > e.parentElement.getBoundingClientRect().right + 1 && !e.closest('.ti,.cut') && getComputedStyle(e).position !== 'absolute') say('past', e)
      const parse = c => { const m = c.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m[3] ?? 1] }
      const behind = e => { const stack = []; for (; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c[3]) stack.push(c); if (c[3] === 1) break } return stack.reverse().reduce((u, c) => u ? [0, 1, 2].map(i => c[i] * c[3] + u[i] * (1 - c[3])) : c, null) }
      const lum = c => [0.2126, 0.7152, 0.0722].reduce((n, k, i) => { const v = c[i] / 255; return n + k * (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) }, 0)
      const walk = document.createTreeWalker(document.querySelector('.screen'), NodeFilter.SHOW_TEXT)
      while (walk.nextNode()) {
        const e = walk.currentNode.parentElement, bg = behind(e)
        if (!walk.currentNode.textContent.trim() || e.closest('.os') || !bg) continue
        const [x, y] = [lum(parse(getComputedStyle(e).color)), lum(bg)], ratio = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
        if (ratio < (parseFloat(getComputedStyle(e).fontSize) >= 24 ? 3 : 4.5)) say(ratio.toFixed(1), e)
      }
      return [...new Set(out)]
    })
    if (wrong.length) { bad++; console.log(d, p, s, mode, wrong.join(' | ')) }
    await page.screenshot({ path: join(out, `${s}-${p}-${mode}.png`) })
  }
}))
await browser.close()
console.log(bad ? `${bad} screens to fix` : 'every word fits, and reads at 4.5:1')
