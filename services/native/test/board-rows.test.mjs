// The app's Board rows. In one column a phone's are all as tall as two lines of a title (ov-2305). With two, and on a Mac,
// the Board is a table (ov-2357): a row has one height, a ticket opened beside it moves none up or down, and closed it
// leaves the list where it was. The app's own screen and list in Chrome, with each look (board-rows/page.tsx).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { apple } from '../src/shared/theme-apple.ts'
import { CHROME, openPage } from './chrome-page.mjs'

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()

const why = !chrome && !process.env.CI && `no ${CHROME}`
const scratch = why ? null : mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-board-rows-'))
if (scratch) after(() => rmSync(scratch, { recursive: true, force: true }))
let built = null
const drawn = async look => {
  built ??= (async () => {
    const to = join(scratch, 'export')
    await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/board-rows/page.tsx', '--dev', 'false'], to, { share: true, env: { ...process.env, EXPO_OVERRIDE_METRO_CONFIG: 'test/board-rows/metro.config.js' } })
    return to
  })()
  const page = join(await built, `${look}.html`)
  writeFileSync(page, `<!doctype html><title>${look}</title><body style="margin: 0"><script src="page.js"></script>`)
  const { said, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'measured' || type === 'failed'), seconds: 60 })
  assert.ok(said, why)
  return said
}

test('a phone\'s Board rows all have room for two lines, one over the other', { skip: why }, async () => {
  const { list, type } = apple(true, 'monospace'), tall = Math.max(list.row, 2 * type.body.lineHeight + 16)
  assert.deepEqual((await drawn('phone')).phone, { apart: [tall, tall, tall], tall: [tall, tall, tall, tall] })
})

for (const [look, height, all, beside] of [['mac', 24, 'TicketTitleNowAgentSince', 'TicketTitleSince'], ['phone', 44, 'TicketTitleNowAgentSince', 'TitleSince']]) {
  test(`${look === 'mac' ? 'a Mac' : 'an iPad'}'s table has rows ${height} tall, and a ticket opened beside it moves none`, { skip: why }, async () => {
    const said = (await drawn(look)).table
    assert.deepEqual(Object.keys(said), ['android', 'android, searched', 'ios', 'ios, searched'])
    for (const [of, places] of Object.entries(said)) for (const [place, { table, beside: open, closed }] of Object.entries(places)) {
      const where = `${of}, ${place}`
      assert.ok(Object.keys(table.rows).length >= 8, `${where}: ${Object.keys(table.rows).length} rows`)
      assert.ok(place === 'top' ? table.scrolled === 0 : table.scrolled === 500, `${where}: scrolled ${table.scrolled}`)
      assert.deepEqual([table.wide, open.wide], [1100, 400])
      assert.deepEqual([...new Set(Object.values(table.rows).map(([, tall]) => tall))], [height], where)
      assert.deepEqual(open.rows, table.rows, `${where}: each row's top and height beside a ticket`)
      assert.deepEqual([open.scrolled, open.names.slice(1)], [table.scrolled, table.names.slice(1)], `${where}: the place and the names`)
      assert.deepEqual([table.names[0], open.names[0]], [all, beside])
      // In view however far the list has scrolled, and over no row.
      assert.deepEqual([table.names, table.over], [places.top.table.names, 0], `${where}: the names stay`)
      assert.ok(table.names[1] >= 0, `${where}: the names are ${table.names[1]} from the top`)
      assert.deepEqual(closed, table, `${where}: closed again`)
    }
  })
}
