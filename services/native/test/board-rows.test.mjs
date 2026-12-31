// The app's Board rows (ov-2305): on a Mac as close as the other lists', a row as tall as its words, and on a phone all as
// tall as two lines of a title, as before. The app's own screen and list in Chrome, with each look (board-rows/page.tsx).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { apple, mac } from '../src/shared/theme-apple.ts'
import { CHROME, openPage } from './chrome-page.mjs'

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()

test('a Mac\'s Board rows are as tall as their words, and a phone\'s as they were', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-board-rows-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/board-rows/page.tsx', '--dev', 'false'], built, { share: true, env: { ...process.env, EXPO_OVERRIDE_METRO_CONFIG: 'test/board-rows/metro.config.js' } })
  const drawn = async look => {
    const page = join(built, `${look}.html`)
    writeFileSync(page, `<!doctype html><title>${look}</title><body style="margin: 0"><script src="page.js"></script>`)
    const { said, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'measured' || type === 'failed'), seconds: 60 })
    assert.ok(said, why)
    return said
  }
  // A Mac's row: the least the other lists' rows are, or its title's lines and the space over and under them.
  const { list, type } = mac('monospace')
  const one = Math.max(list.row, type.body.lineHeight + 2 * list.pad), two = 2 * type.body.lineHeight + 2 * list.pad
  assert.deepEqual(await drawn('mac'), { apart: [one, two, one], tall: [one, two, one, one] })
  // A phone's rows all have room for two lines, one over the other.
  const phone = await drawn('phone')
  const tall = Math.max(apple(true, 'monospace').list.row, 2 * apple(true, 'monospace').type.body.lineHeight + 16)
  assert.deepEqual(phone, { apart: [tall, tall, tall], tall: [tall, tall, tall, tall] })
})
