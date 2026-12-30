// The app's one list in Chrome (ov-2224; test/keptlist/page.tsx): read while its box gets taller, as a ticket's Activity
// is while iOS's large title shrinks, a list `fromStart` isn't moved.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { CHROME, openPage } from './chrome-page.mjs'

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('a list read while it gets taller, in Chrome', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-keptlist-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/keptlist/page.tsx', '--dev', 'false'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, '<!doctype html><style>body { margin: 0 }</style><body><script src="page.js"></script>')
  const { said, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'walked' || type === 'failed'), seconds: 60 })
  assert.equal(why, undefined)
  const [fromStart, byRow] = [0, 1].map(i => [said.read[i], said.taller[i], said.back[i]])

  await t.test('from its start, it stays where it is, also after another tab', () => assert.deepEqual(fromStart, [300, 300, 300]))
  await t.test('by its row, as every other list, it keeps the row at its top', () => assert.equal(byRow[1], 248))
})
