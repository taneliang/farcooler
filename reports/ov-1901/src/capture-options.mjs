// Screenshots of options.html's screens at 1280 and phone width, light, and a
// dark copy of each. Fails if a screen scrolls sideways or has more than one
// filled button.  cd services/web && node ../../reports/ov-1901/src/capture-options.mjs --out DIR
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { OPTIONS } from './screens.mjs'

const { chromium } = await import(pathToFileURL(resolve('node_modules/playwright-core/index.mjs')).href)
const out = resolve(process.argv[process.argv.indexOf('--out') + 1])
mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const wrong = []
for (const [label, width, height] of [['1280', 1280, 800], ['phone', 390, 844]]) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: label === 'phone', hasTouch: label === 'phone' })
  const page = await context.newPage()
  for (const { id } of OPTIONS.flatMap(o => o.screens)) {
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: id.includes('-t-') ? 420 : height })
      await page.goto(`${new URL('../options.html', import.meta.url).href}?screen=${id}&theme=${theme}`)
      const seen = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, tall: document.documentElement.scrollHeight, filled: document.querySelectorAll('[data-variant="primary"]').length, high: innerHeight }))
      if (seen.wide > width) wrong.push(`${id} at ${label} is ${seen.wide} px wide`)
      if (seen.filled > 1) wrong.push(`${id} has ${seen.filled} filled buttons`)
      if (theme === 'light') console.log(`${id} ${label}: ${seen.tall} px tall in ${seen.high}`)
      await page.screenshot({ path: join(out, `${id}-${label}${theme === 'dark' ? '-dark' : ''}.png`), fullPage: true })
    }
  }
  await context.close()
}
await browser.close()
if (wrong.length) throw new Error(wrong.join('\n'))
