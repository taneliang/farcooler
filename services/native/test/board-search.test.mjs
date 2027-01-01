// Finding a ticket from the Board (ov-2208): the app's own screen and list in Chrome, with words in the search field.
// The field itself is the system's (react-native-screens), which only a device shows. A stand-in for it says whether the
// page gives it each workspace's words (ov-2246).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { CHROME, openPage } from './chrome-page.mjs'

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()

test('words typed give way to the tickets they find, closed ones too, and each workspace has its own in the field', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-board-search-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/board-search/page.tsx', '--dev', 'false'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, `<!doctype html><title>${encodeURIComponent(JSON.stringify(['', '2167', 'OV-21', 'invoice', 'nothing like it', '']))}</title><body><script src="page.js"></script>`)
  const { all, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'searched' || type === 'failed'), seconds: 120 })
  assert.ok(all, why)
  const [board, number, key, title, none, cleared, field] = all
  assert.deepEqual(board.rows, ['Plan the board · 1d', 'Keep the invoice · 1d'], 'a phone\'s Board, with no ids')
  assert.ok(board.text.startsWith('Up next2'), board.text)
  assert.deepEqual(number.rows, ['ov-2167 · Export an invoice · 1d'], 'a closed ticket by its number, with its key said')
  assert.ok(!number.text.includes('Up next'), number.text)
  assert.deepEqual(key.rows.map(row => row.split(' · ')[0]), ['ov-21', 'ov-2167', 'ov-2170'], 'the whole key first')
  assert.deepEqual(title.rows.map(row => row.split(' · ')[0]), ['ov-2170', 'ov-2167'], 'titles, the latest first')
  // As much room over the first result as the app's other lists have, with no tabs to give it (space['2']).
  assert.deepEqual([number.over, key.over, title.over], [8, 8, 8])
  assert.deepEqual(none.rows, [])
  // With the empty note's symbol before it.
  assert.ok(none.text.endsWith('No ticket has that.'), none.text)
  assert.deepEqual(cleared.rows, board.rows, 'the Board again')

  assert.deepEqual(field.typed, { holds: 'invoice', rows: 2, w: 'invoice', x: '' })
  assert.deepEqual(field.other, { holds: '', rows: 1, w: 'invoice', x: '' }, 'nothing is searched in the other')
  assert.deepEqual(field.typedThere, { holds: 'board', rows: 1, w: 'invoice', x: 'board' })
  assert.deepEqual(field.back, { holds: 'invoice', rows: 2, w: 'invoice', x: 'board' })
  assert.deepEqual(field.again, { holds: 'board', rows: 1, w: 'invoice', x: 'board' })
  assert.deepEqual(field.opened, { holds: 'board', rows: 1, w: 'invoice', x: 'board' }, 'the app closed and opened')
  assert.deepEqual(field.android, { holds: 'invoice', rows: 2, w: 'invoice', x: 'board' }, 'a field made late has them as it opens')
  assert.deepEqual(field.cancelled, { holds: '', rows: 2, w: '', x: 'board' })
  assert.deepEqual(field.kept, { holds: 'board', rows: 1, w: '', x: 'board' })
})
