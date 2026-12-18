// Draws every option at every size, light and dark, into ../options/. Run from services/web:
//   node ../../reports/ov-1910/src/capture-options.mjs --out ../../reports/ov-1910/options
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const here = new URL('.', import.meta.url)
const { page } = await import(new URL('mock.mjs', here))
const { DEVICES, OPTIONS, SCENES, specFor } = await import(new URL('layouts.mjs', here))
const { chromium } = await import(pathToFileURL(resolve('node_modules/playwright-core/index.mjs')).href)
const out = resolve(process.argv[process.argv.indexOf('--out') + 1])
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const manifest = {}
const done = new Map()
for (const theme of ['light', 'dark']) {
  for (const option of Object.keys(OPTIONS)) for (const scene of Object.keys(SCENES)) for (const [dev, d] of Object.entries(DEVICES)) {
    const spec = specFor(option, scene, dev)
    const key = createHash('sha1').update(JSON.stringify([spec, dev, theme])).digest('hex')
    let file = done.get(key)
    if (!file) {
      file = `${option}-${scene}-${dev}-${theme}.png`
      done.set(key, file)
      const ctx = await browser.newContext({ viewport: { width: d.w, height: d.h }, colorScheme: theme })
      const p = await ctx.newPage()
      await p.setContent(page(spec, theme))
      await p.screenshot({ path: join(out, file) })
      await ctx.close()
    }
    manifest[`${option}/${scene}/${dev}/${theme}`] = file
  }
}
await browser.close()
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 1))
console.log(`${done.size} images for ${Object.keys(manifest).length} cells`)
