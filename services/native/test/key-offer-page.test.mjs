// The key offer and the Runner page as the app draws them, in Chrome (ov-2224; test/keyoffer/page.tsx): what one runner's
// renewal is doing, or why it failed, stays with that runner, and the runner's state is said as it changes.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { CHROME, openPage } from './chrome-page.mjs'

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('the key offer and the Runner page in Chrome', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-keyoffer-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/keyoffer/page.tsx', '--dev', 'false'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, '<!doctype html><style>body { margin: 0 }</style><body><script src="page.js"></script>')
  const { said, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'walked' || type === 'failed'), seconds: 60 })
  assert.equal(why, undefined)

  await t.test('a renewal at work doesn\'t disable the next runner\'s button', () => {
    assert.match(said.atWork.words, /cellar/)
    assert.equal(said.atWork.disabled, null)
  })
  await t.test('why one runner\'s key wasn\'t renewed isn\'t said under another\'s offer', () => {
    assert.match(said.failed.said, /closed the prompt/)
    assert.match(said.moved.words, /loft/)
    assert.equal(said.moved.said, null)
  })
  await t.test('a screen reader says the runner\'s state as it changes', () => assert.equal(said.live, 'polite'))
})
