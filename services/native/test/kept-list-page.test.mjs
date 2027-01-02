// The app's one list in Chrome (ov-2224; test/keptlist/page.tsx): read while its box gets taller, as a ticket's Activity
// is while iOS's large title shrinks, a list `fromStart` isn't moved. At rest under a header while its window is made
// wider and taller, as a Mac's is (ov-2305; test/keptlist/rest.tsx), it is at rest still.
// In two workspaces' places (ov-2246; test/keptlist/spaces.tsx), each has its own.
// Made again with its row moved (ov-2351; test/keptlist/again.tsx), it is on show.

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

test('a list at rest under a header while its window grows, in Chrome', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-keptrest-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/keptlist/rest.tsx', '--dev', 'true'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, '<!doctype html><style>body { margin: 0 }</style><body><script src="page.js"></script>')
  const { said, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'walked' || type === 'failed'), seconds: 60 })
  assert.equal(why, undefined)
  // Wider, then taller: back at its start both times. What the person scrolls after that stays.
  assert.deepEqual(said.read, [0, 0, 300])
})

test('a list in two workspaces\' places, in Chrome', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-keptspaces-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/keptlist/spaces.tsx', '--dev', 'false'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, '<!doctype html><style>body { margin: 0 }</style><body><script src="page.js"></script>')
  const { said, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'walked' || type === 'failed'), seconds: 60 })
  assert.equal(why, undefined)

  await t.test('each is where it was left, and none where another was', () => assert.deepEqual(said.switched, [820, 0, 300]))
  await t.test('what the system scrolled as it turned isn\'t kept as its place', () => assert.deepEqual(said.turned, [300, { line: 'a 7', into: 0.5 }]))
  // The quarter of row 10 that is under the top of the view: 410 of the content, less the view's 400.
  await t.test('an inverted one is as far into its row as it was', () => assert.equal(said.inverted, 10))
})

test('an inverted list made again, in Chrome', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-keptagain-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/keptlist/again.tsx', '--dev', 'false'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, '<!doctype html><style>body { margin: 0 }</style><body><script src="page.js"></script>')
  const { said, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'walked' || type === 'failed'), seconds: 90 })
  assert.equal(why, undefined)
  // 80 into row 34, and then into the next one, which stands for it where it moved or went.
  const to = { same: 1040, newer: 1140, older: 1040, gone: 1040 }
  for (const [name, y] of Object.entries(to)) await t.test(`its row ${name}: at its place, and on show`, () => assert.deepEqual(said.read[name], { from: 1040, to: y, seen: '1' }))
})
