// The devices on Account as the app draws them, in Chrome (ov-2206; test/devices/page.tsx): a press asks once, a row goes
// only when the runner has ended it, and a new key's notification marks its row. The rules are devices.test.mjs's.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { CHROME, openPage } from './chrome-page.mjs'

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('the devices in Chrome', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-devices-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/devices/page.tsx', '--dev', 'false'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, '<!doctype html><style>body { margin: 0 }</style><body><script src="page.js"></script>')
  const { said, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'walked' || type === 'failed'), seconds: 120 })
  assert.equal(why, undefined)
  assert.ok(said)

  await t.test('each row has its name, kind and last use, and this phone\'s own is marked with nothing to end it', () => {
    assert.deepEqual(said.first.rows, ['Lost', 'Mine', 'Laptop'])
    assert.match(said.first.lost, /Lost\s+iPhone or iPad · Last used 3 hours ago\s+Revoke/)
    assert.match(said.first.mine, /This phone/)
    assert.deepEqual([said.first.mineEnds, said.first.label], [false, 'Revoke Lost'])
  })
  await t.test('it asks once, with what stops working, and Cancel ends nothing', () => {
    assert.match(said.asks, /signed out of studio/)
    assert.deepEqual([said.beforeYes, said.afterCancel], [[], []])
  })
  await t.test('the row stays until the runner has done it, and stays when it hasn\'t', () => {
    assert.deepEqual(said.working, { rows: ['Lost', 'Mine', 'Laptop'], ended: ['Lost'] })
    assert.deepEqual(said.done.rows, ['Mine', 'Laptop'])
    assert.match(said.done.said, /attic/)
    assert.deepEqual(said.failed, { rows: ['Mine', 'Laptop'], inRow: true, overButton: true })
  })
  await t.test('what came of it is said in view: a failure in its row, and a success where the row was', () => {
    assert.deepEqual(said.place, { after: true, before: true })
  })
  await t.test('a row\'s words are 16 from its edge, as a runner\'s are, and its button\'s line is 16 below them', () => {
    assert.deepEqual(said.look, { inset: 16, gap: 16 })
  })
  await t.test('a new key isn\'t said to be gone by a list from before the tap: away, while it is read, or unread', () => {
    assert.deepEqual(said.stale, { away: '', silent: '', unread: '' })
  })
  await t.test('a new key\'s notification marks its row and goes to it once, or says it is gone or not known', () => {
    assert.equal(said.places, 1)
    assert.ok(said.y > 0)
    assert.match(said.gone, /isn’t on studio any more/)
    assert.match(said.unknown, /doesn’t say which/)
  })
  await t.test('with no connection nothing can be ended', () => assert.equal(said.away, 'true'))
  await t.test('the line that says so is clear of the list, and with no list nothing is said of one', () => {
    assert.ok(said.apart >= 16, `${said.apart}`)
    assert.deepEqual([said.listedAbout, said.bare], [true, { about: false, away: true }])
  })
})
