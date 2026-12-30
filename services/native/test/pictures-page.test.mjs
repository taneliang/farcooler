// The pictures of a conversation as the app draws them, in Chrome (ov-2205; test/pictures/page.tsx): read only near the
// screen, with the list still as each arrives, one that can't be read tried again, the whole screen with its zoom and its
// way back, a photo that waits to be sent, and nothing loaded from an address in a message. The rest is pictures.test.mjs's.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { CHROME, openPage } from './chrome-page.mjs'

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('a conversation\'s pictures in Chrome', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-pictures-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/pictures/page.tsx', '--dev', 'false'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, '<!doctype html><style>body { margin: 0 }</style><body><script src="page.js"></script>')
  const { said, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'walked' || type === 'failed'), seconds: 120 })
  assert.ok(said, why)
  t.diagnostic(JSON.stringify(said))

  await t.test('only those near the screen are read, and a large one only when it is asked for', () => {
    assert.ok(said.first.length >= 3 && said.first.length <= 8, `${said.first.length} read of ${said.made} rows made`)
    assert.ok(said.made > said.first.length + 3, 'the list makes rows far past those, so this can tell')
    assert.ok(!said.first.includes('file r38#0'))
    assert.match(said.asking, /shot-38\.png\s+Load Image \(9 KB\)/)
    assert.ok(said.asked < 25, `${said.asked} after one jump`)
    assert.deepEqual(said.twice, ['file r39#0'], 'and once each, but for the one tried again')
  })
  await t.test('one that can\'t be read says so, with Try again', () => assert.match(said.failed, /the screen\s+Couldn’t load this file\.\s+Try again/))
  await t.test('nothing on the screen moves as they arrive', () => assert.equal(said.moved, false))
  await t.test('it opens whole, zooms, moves with a finger and goes back', () => {
    assert.match(said.label, /^Open .+ at full size$/)
    assert.equal(said.whole, true)
    assert.ok([1290, 1600, 400].includes(said.actual), `${said.actual} wide`)
    assert.ok(said.dragged <= 0 && said.dragged >= -60, `${said.dragged}`)
  })
  await t.test('a photo that waits is a small picture, and one that can\'t be drawn is its name', () => {
    assert.deepEqual([said.waiting, said.names], [['IMG_1.png'], ['notes.txt', 'not-one.png']])
  })
  await t.test('an address in a message is its alt text, and is never loaded', () => {
    assert.match(said.text, /nobody's/)
    assert.deepEqual(said.loads, [])
  })
})
