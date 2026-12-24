// The app's Board list holds ov-1754's limit, 120 rows at once, whatever its
// height (ov-2088), with no device: the sum that sizes its window
// (src/screens/list-window.ts) at every height, by react-native-web's own
// choice of rows, and the list itself (src/screens/board-kit.tsx) mounted and
// scrolled in Chrome at a phone's, an Android tablet's and an iPad's heights.
// What a device does is native.yml's run.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { rowHeight } from '@farcooler/glacier-core/select/layout'
import { expoExport } from '../scripts/one-export.mjs'
import { FIRST_ROWS, MOST_ROWS, viewsFor } from '../src/screens/list-window.ts'
import { CHROME, openPage } from './chrome-page.mjs'

const app = resolve(import.meta.dirname, '..')
const HEAD = 40

test('the limit is the web Board\'s own', () => {
  assert.equal(MOST_ROWS, JSON.parse(readFileSync(join(app, '../web/test/browser/budget.json'), 'utf8')).board.domRowsMax)
})

/// The most rows a FlatList may keep: those its window touches, those drawn first and the head held at the top.
const most = (height, least, views) => Math.ceil(height * views / least) + 1 + FIRST_ROWS + 1

test('a window of rows is within the limit at any height, and always more than the view', () => {
  for (const row of [rowHeight(true, true), rowHeight(false, true), 60, 90]) {
    const least = Math.min(row, HEAD)
    for (let height = 100; height <= 2400; height += 7) {
      const views = viewsFor(height, least)
      assert.ok(most(height, least, views) <= MOST_ROWS, `${height} px of ${least} px rows: ${most(height, least, views)}`)
      // Half a view past each end on the tallest iPad.
      if (height <= 1376) assert.ok(views >= 2, `${height} px: ${views} views`)
    }
  }
  assert.equal(viewsFor(300, 48), 7, 'a short list keeps no more than it did')
  assert.ok(viewsFor(0, 48) > 0, 'a list not laid out yet: React Native refuses 0')
  assert.ok(most(800, 48, 7) > MOST_ROWS, 'a fixed 7 views is too many on a tablet, so this can tell')
})

/// Heights of the list itself, and whether its page is narrow: 48 px rows, or a wide page's 44. A tablet's list is never as
/// tall as its window. The spike draws a narrow Board on every size (src/test-setup/Rows.tsx).
const SIZES = [
  ['a short phone', true, 432], ['a phone', true, 690], ['a tall phone', true, 800],
  ['an Android tablet, as the spike has it', true, 1100], ['an Android tablet', false, 1100], ['an Android tablet\'s whole window', false, 1280],
  ['an iPad mini', false, 1050], ['a 13-inch iPad, as the spike has it', true, 1250], ['a 13-inch iPad\'s whole window', false, 1376],
  ['a 13-inch iPad turned and turned back', false, 1250, 900, 1250],
]

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
/// iOS's list starts with the Board's tabs (ov-2091), which every row's place is counted from.
const UNDER_TABS = [[[690], rowHeight(true, true), HEAD, 96]]
test('the list itself, scrolled hard through 600 tickets in Chrome', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-board-list-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/board-list/page.tsx', '--dev', 'false'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, `<!doctype html><title>${encodeURIComponent(JSON.stringify(SIZES.map(([, narrow, ...heights]) => [heights, rowHeight(narrow, true), HEAD]).concat(UNDER_TABS)))}</title><body><script src="page.js"></script>`)
  const { all, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'measured' || type === 'failed'), seconds: 180 })
  assert.ok(all, why)
  all.forEach((found, i) => {
    const said = `${SIZES[i]?.[0] ?? 'an iPhone, under the tabs'}, ${found.heights.join(' then ')} px of ${found.rowHeight} px rows: ${JSON.stringify(found)}`
    t.diagnostic(said)
    assert.ok(found.most <= MOST_ROWS, said)
    assert.equal(found.first, FIRST_ROWS, said)
    assert.ok(found.reached >= 600, said)
    // The heads alone stick, with the tabs over the rows or not, and the one of the group being read is at the top.
    assert.ok(found.stuck.length && found.stuck.every(cell => cell.startsWith('head:')), said)
    assert.ok(found.atTop.some(cell => cell.startsWith('head:')), said)
  })
})
