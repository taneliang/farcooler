// The Board's large title and its tabs are never in one place (ov-2233), with no device: the app's own Board in Chrome, under
// a stand-in for iOS's header (title-apart/page.tsx). In the first pictures from an iPhone Duo Simulator the list was 52
// points up after the display folded or turned, with Active, Backlog and Done under the title. A phone that turns has the same.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { CHROME, openPage } from './chrome-page.mjs'

/// Each window, and how tall its header is with a large title: the Duo's as in the pictures.
const FOLDED = { width: 382, height: 678, header: 82 }, FOLDED_SIDE = { width: 594, height: 466, header: 82 }
const OPEN = { width: 300, height: 951, header: 134 }, OPEN_SIDE = { width: 455, height: 669, header: 134 }
const PHONE = { width: 402, height: 874, header: 168 }, PHONE_TURNED = { width: 750, height: 402, header: 106 }
const between = (one, other) => ['after', 'before'].flatMap(heard => [{ turn: other, heard }, { turn: one, heard }])
/// Scrolled a little and to the start, then far, and there turned, left for another tab and turned meanwhile, and to the start.
const read = (one, other) => [{ finger: 30 }, { finger: -1 }, { finger: 900 }, { turn: other }, { turn: one }, { away: true }, { away: true, turn: other }, { finger: -1 }, { away: true, turn: one }]
const RUNS = [[OPEN, FOLDED], [OPEN_SIDE, FOLDED_SIDE], [FOLDED, FOLDED_SIDE], [PHONE, PHONE_TURNED]].map(([one, other]) => ({ first: one, steps: [...between(one, other), ...read(one, other)] }))

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('the Board\'s title and its tabs stay apart, turned, scrolled and come back to', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-title-apart-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/title-apart/page.tsx', '--dev', 'true'], built, { share: true, env: { ...process.env, EXPO_OVERRIDE_METRO_CONFIG: 'test/tab-frame/metro.config.js' } })
  const ran = await Promise.all(RUNS.map(async (run, i) => {
    const page = join(built, `page-${i}.html`)
    writeFileSync(page, `<!doctype html><meta charset="utf-8"><title>${encodeURIComponent(JSON.stringify({ os: 'ios', runs: [run] }))}</title><body style="margin:0"><script src="page.js"></script>`)
    const { ran, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'ran' || type === 'failed'), seconds: 120 })
    assert.ok(ran, why)
    return ran[0]
  }))
  ran.forEach((seen, i) => {
    const { steps } = RUNS[i]
    let reading = null
    seen.forEach(({ large, header, title, tabs, first }, n) => {
      const step = steps[n - 1], said = `run ${i}, after ${n ? JSON.stringify(step) : 'the first draw'}: ${JSON.stringify(seen[n])}`
      t.diagnostic(said)
      // A list that was read far down keeps its line; every other one is at rest, its tabs right under the header.
      if (step?.finger === 900) reading = first
      else if (step?.finger) reading = null
      if (reading) return assert.equal(first, reading, said)
      if (step?.finger === 30) return assert.ok(!large, said)
      assert.ok(tabs[0] >= title[1] && tabs[0] - header < 12, said)
      assert.equal(first, seen[0].first, said)
    })
  })
})
