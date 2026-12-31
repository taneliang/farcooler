// A table in a conversation as the app draws it, in Chrome (ov-2268; test/table/page.tsx), at an iPhone Duo's sizes:
// rows and columns, no word cut, the page never wider than the window, and each cell read with its column's name, with a
// picture of each, light and dark. How wide the columns are is test/table.test.mjs's, which `npm test` runs. This one
// needs the web's playwright-core (`npm ci` in ../web), as duo-shots.mjs does:
//
//   node --test scripts/table-shots.mjs              FC_SHOTS=DIR keeps the pictures, CHROME_PATH names a Chrome
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { expoExport } from './one-export.mjs'

/// The folded Duo's width is its 466 less the system's 84 at the side.
const SIZES = { folded: { width: 382, height: 678 }, open: { width: 669, height: 951 } }
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')

test('a conversation\'s tables in Chrome', async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-table-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/table/page.tsx', '--dev', 'false'], built, { share: true })
  const file = join(built, 'page.html')
  // The icons' font, which the app loads as it starts.
  const icons = readFileSync(new URL('../src/icons/material-400.ttf', import.meta.url)).toString('base64')
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>body { font-family: system-ui } @font-face { font-family: fc-icons-400; src: url(data:font/ttf;base64,${icons}) }</style><body><script src="page.js"></script>`)
  const shots = process.env.FC_SHOTS && resolve(process.env.FC_SHOTS)
  if (shots) mkdirSync(shots, { recursive: true })
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
  t.after(() => browser.close())

  for (const [name, viewport] of Object.entries(SIZES)) for (const colorScheme of ['light', 'dark']) for (const what of ['owner', 'parts']) {
    await t.test(`${what}, ${name}, ${colorScheme}`, async () => {
      const page = await browser.newPage({ viewport, colorScheme, deviceScaleFactor: 2 }), errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(`${pathToFileURL(file)}${what === 'parts' ? '#parts' : ''}`)
      await page.getByTestId('column').waitFor()
      if (shots) await page.screenshot({ path: join(shots, `${what}-${name}-${colorScheme}.png`), fullPage: true })
      const seen = await page.evaluate(() => {
        const cut = []
        for (const table of document.querySelectorAll('[data-testid="table"]')) {
          const walk = document.createTreeWalker(table, NodeFilter.SHOW_TEXT)
          for (let node = walk.nextNode(); node; node = walk.nextNode()) for (const word of node.textContent.matchAll(/\S+/g)) {
            const range = document.createRange()
            range.setStart(node, word.index)
            range.setEnd(node, word.index + word[0].length)
            if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) cut.push(word[0])
          }
        }
        return {
          cut,
          over: document.documentElement.scrollWidth - innerWidth,
          tables: [...document.querySelectorAll('[data-testid="table"]')].map(table => {
            const scroll = table.querySelector('[data-testid="table-scroll"]')
            return { scrolls: !!scroll && scroll.scrollWidth > scroll.clientWidth, past: table.getBoundingClientRect().right - innerWidth }
          }),
          labels: [...document.querySelectorAll('[data-testid="table"] [aria-label]')].map(each => each.getAttribute('aria-label')),
          headers: document.querySelectorAll('[data-testid="table"] [role="heading"], [data-testid="table"] h1').length,
          unselectable: [...document.querySelectorAll('[data-testid="table"] [dir]')].filter(each => getComputedStyle(each).userSelect === 'none').length,
          text: document.body.innerText,
        }
      })
      assert.deepEqual(errors, [])
      assert.ok(seen.over <= 0, `the page is ${seen.over} past the window`)
      assert.deepEqual(seen.cut, [])
      assert.ok(seen.tables.every(table => table.past <= 0))
      assert.equal(seen.unselectable, 0)
      assert.doesNotMatch(seen.text, /\|---|\*\*|~~|- \[[ x]\]|^#|```/m)
      if (what === 'owner') {
        assert.deepEqual(seen.tables.map(table => table.scrolls), [false], 'three columns of sentences fit')
        assert.ok(seen.labels.includes('TestFlight: Waits for Apple to process each build'), seen.labels.join('\n'))
        assert.ok(seen.labels.includes('Sparkle: Never expires'))
      } else {
        if (name === 'folded') assert.equal(seen.tables[0].scrolls, true, 'six columns scroll by themselves')
        assert.ok(seen.labels.includes('Where it is: In progress, on its branch'))
      }
      await page.close()
    })
  }
})
