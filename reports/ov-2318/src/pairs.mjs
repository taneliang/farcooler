#!/usr/bin/env node
// Puts shots.mjs's pictures beside each other, now on the left and proposed on the right, as the JPEGs the report shows, and keeps
// facts.json's numbers without the words that were counted.
//
//   node reports/ov-2318/src/pairs.mjs SHOTS OUT
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
const { chromium } = createRequire(resolve(import.meta.dirname, '../../../services/web/package.json'))('playwright-core')
const from = resolve(process.argv[2]), out = resolve(process.argv[3])
mkdirSync(out, { recursive: true })
const names = readdirSync(from).filter(name => name.endsWith('.png')).map(name => name.slice(0, -4))
const sets = names.filter(name => name.endsWith('-now')).map(name => [name.slice(0, -4), [[name, 'Now: the app’s own components, in its web export'], [name.replace(/now$/, 'proposed'), 'Proposed: drawn']]])
  .concat(names.filter(name => /proposed-/.test(name)).map(name => [name, [[name, 'Proposed: drawn']]]))
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
const page = await browser.newPage({ deviceScaleFactor: 1 })
for (const [name, shots] of sets) {
  const width = name.startsWith('duo') ? 760 : name.startsWith('mac-1728') ? 1150 : 960
  await page.setViewportSize({ width: shots.length * (width + 12) + 12, height: 400 })
  await page.setContent(`<body style="margin:0;padding:8px 12px 12px;display:flex;gap:12px;background:#8a8a8e;font:600 14px sans-serif;color:#fff">${shots.map(([shot, words]) => `<div><div style="padding-bottom:6px">${words}</div><img width="${width}" src="data:image/png;base64,${readFileSync(join(from, `${shot}.png`)).toString('base64')}"></div>`).join('')}`)
  await page.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth))
  await page.screenshot({ path: join(out, `${name}.jpg`), type: 'jpeg', quality: 80, fullPage: true })
}
await browser.close()
writeFileSync(join(out, 'facts.json'), JSON.stringify(JSON.parse(readFileSync(join(from, 'facts.json'), 'utf8')), (key, value) => key === 'said' || key === 'pressed' ? undefined : value, 1) + '\n')
