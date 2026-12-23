// The sheets made of the mockups: one overview per direction, its phone screens, and the choice. Run after render.mjs.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { files } from './kit.mjs'

const { chromium } = await import(pathToFileURL(join(process.env.MOCK_NPM, 'playwright-core_1.64.1/package/index.mjs')))
const OUT = process.env.MOCK_OUT ?? new URL('..', import.meta.url).pathname
const img = (d, f, w, r, label = '') => `<figure style="width:${w}px"><img style="border-radius:${r}px" src="data:image/png;base64,${readFileSync(join(OUT, d, `${f}.png`)).toString('base64')}">${label ? `<figcaption>${label}</figcaption>` : ''}</figure>`
const DIRS = [['floe', '1 · Floe', 'Soft grouped surfaces. The bars float in each platform’s own material.'], ['signal', '2 · Signal', 'Colour is the state. The same bold shapes on every platform.'], ['instrument', '3 · Instrument', 'Dense and exact. Every row shows how far its ticket has got.']]
const css = `@font-face{font-family:I;font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync(files.inter).toString('base64')})}
*{margin:0;box-sizing:border-box}body{width:1200px;padding:44px 40px 40px;background:#C9D0D6;font:500 24px/1.3 I;color:#101820}h1{font-size:60px;letter-spacing:-.03em;line-height:1.1}h1+p{font-size:29px;margin:8px 0 30px}
.r{display:flex;gap:26px;align-items:flex-start;margin-bottom:30px}figure{flex:none}img{display:block;width:100%;box-shadow:0 0 0 7px #14181c,0 14px 34px rgba(20,35,50,.3)}figcaption{margin-top:18px;font-weight:600;font-size:26px}`
const browser = await chromium.launch({ executablePath: process.env.CHROME })
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
const sheet = async (name, html) => { await page.setContent(`<style>${css}</style>${html}`); await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map(i => i.decode())])); await page.screenshot({ path: join(OUT, name), fullPage: true }) }
for (const [d, title, line] of DIRS) {
  await sheet(`${d}-overview.png`, `<h1>${title}</h1><p>${line}</p>
    <div class="r">${img(d, 'needs-iphone-light', 330, 44, 'iPhone')}${img(d, 'needs-android-light', 323, 34, 'Android phone')}${img(d, 'needs-atab-light', 415, 20, 'Android tablet')}</div>
    <div class="r">${img(d, 'needs-ipad-light', 1120, 26, 'iPad, beside the orchestrator')}</div><div class="r" style="margin:0">${img(d, 'needs-web-light', 1120, 14, 'Web at 1280 px')}</div>`)
  const three = (names, p, m) => `<div class="r">${names.map(([s, l]) => img(d, `${s}-${p}-${m}`, 356, p === 'iphone' ? 46 : 36, l)).join('')}</div>`
  for (const [p, l] of [['iphone', 'iPhone'], ['android', 'Android']])
    await sheet(`${d}-${p}.png`, `<h1>${title}</h1><p>${l}: the five screens, and Needs you in dark</p>${three([['home', 'Home'], ['needs', 'Needs you'], ['ticket', 'A ticket']], p, 'light')}<div class="r">${img(d, `board-${p}-light`, 356, 40, 'Board')}${img(d, `orch-${p}-light`, 356, 40, 'Orchestrator')}${img(d, `needs-${p}-dark`, 356, 40, 'Needs you, dark')}</div>`)
}
await sheet('choose.png', `<h1>Which one?</h1><p>Needs you on an iPhone, in each direction</p><div class="r">${DIRS.map(([d, t]) => img(d, 'needs-iphone-light', 356, 46, t)).join('')}</div><div class="r">${DIRS.map(([d, t]) => img(d, 'orch-iphone-dark', 356, 46, 'Orchestrator, dark')).join('')}</div>`)
// Today's screens, from native.yml run 51361242073's ios-simulator artifact, when its shell-shots folder is given.
if (process.env.MOCK_TODAY) {
  const now = (f, w, r, l) => `<figure style="width:${w}px"><img style="border-radius:${r}px" src="data:image/png;base64,${readFileSync(join(process.env.MOCK_TODAY, `ios-${f}.png`)).toString('base64')}"><figcaption>${l}</figcaption></figure>`
  await sheet('today.png', `<h1>Today</h1><p>Our build on an iPhone Simulator, Dec 22, with sample data</p><div class="r" style="margin:0">${now('phone-needs-light', 356, 46, 'Needs you')}${now('phone-board-light', 356, 46, 'Board')}${now('phone-orchestrator-light', 356, 46, 'Orchestrator')}</div>`)
}
await browser.close()
