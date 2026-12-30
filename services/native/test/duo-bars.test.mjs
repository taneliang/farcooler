// After an iPhone Duo folds, opens or turns, the bars and the message box are in their places (ov-2234), with no device:
// the app's own frame, tabs and pane in Chrome (duo-bars/page.tsx), under stand-ins for what the Duo's pictures showed of
// iOS: a tab's page takes the window's new size late and it is said of once, a badge stays at the index it was written
// at, and a keyboard may go unsaid. What keeps clear of the keyboard is React Native's own KeyboardAvoidingView, which
// has to animate up with every keyboard that comes.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { CHROME, openPage } from './chrome-page.mjs'

/// The Duo's two displays, with the system's edges as scripts/duo-shots.mjs has them.
const FOLDED = { width: 466, height: 678, insets: { top: 0, right: 0, bottom: 21, left: 84 } }
const OPEN = { width: 669, height: 951, insets: { top: 24, right: 0, bottom: 21, left: 0 } }
const SIDE = { width: 951, height: 669, insets: { top: 0, right: 84, bottom: 21, left: 0 } }
const to = size => ({ turn: size })
const RUNS = [
  // Folds, openings and turns, from each display.
  { first: FOLDED, steps: [to(OPEN), to(FOLDED), to(SIDE), to(OPEN), to(SIDE), to(FOLDED), { tap: 'Orchestrator' }, to(OPEN)] },
  // Another tab, and back after the display changed behind it.
  { first: OPEN, steps: [{ tap: 'HomeTab' }, to(SIDE), { tap: 'NeedsTab' }, to(FOLDED), { tap: 'HomeTab' }, to(OPEN), { tap: 'BoardTab' }] },
  // A keyboard that stays through a turn, and one that goes unsaid as the display folds.
  { first: OPEN, steps: [{ keyboard: 300 }, to(SIDE), { away: FOLDED }, { tap: 'Orchestrator' }, to(OPEN)] },
  // Opened from the Orchestrator's tab with a keyboard.
  { first: FOLDED, steps: [{ tap: 'Orchestrator' }, { keyboard: 300 }, { away: OPEN }] },
  // The box lets go after the fold or the turn, a moment after or at rest.
  { first: FOLDED, steps: [{ tap: 'Orchestrator' }, { keyboard: 300 }, { ...to(OPEN), then: 'blur' }, { keyboard: 300 }, to(SIDE), { blur: true }] },
  { first: OPEN, steps: [{ keyboard: 300 }, { ...to(SIDE), then: 'blur' }] },
  // Docked, a keyboard that closes with a tab change, with the box saying so or nothing.
  { first: OPEN, steps: [{ keyboard: 300 }, { tap: 'HomeTab', closes: 'blur' }, { keyboard: 300 }, { tap: 'BoardTab', closes: 'unsaid' }, { keyboard: 300 }, { tap: 'NeedsTab' }] },
  // Folded and opened again before anything is at rest.
  { first: OPEN, steps: [{ bounce: FOLDED }, to(SIDE), { bounce: FOLDED }] },
]

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('the badge, the conversation\'s title and the message box are in their places after folds, turns, tabs and a keyboard', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-duo-bars-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/duo-bars/page.tsx', '--dev', 'true'], built, { share: true, env: { ...process.env, EXPO_OVERRIDE_METRO_CONFIG: 'test/duo-bars/metro.config.js' } })
  const page = join(built, 'page.html')
  writeFileSync(page, `<!doctype html><meta charset="utf-8"><title>${encodeURIComponent(JSON.stringify({ os: 'ios', runs: RUNS }))}</title><body style="margin:0"><script src="page.js"></script>`)
  const { ran, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'ran' || type === 'failed'), seconds: 180 })
  assert.ok(ran, why)
  ran.forEach((seen, i) => {
    const { first, steps } = RUNS[i]
    let size = first, keyboard = 0
    seen.forEach(({ bar, typed, column, title, badges, animated }, n) => {
      const step = steps[n - 1]
      if (step?.turn) size = step.turn
      if (step?.away) { size = step.away; keyboard = 0 }
      if (step?.keyboard) keyboard = step.keyboard
      if (step?.then || step?.blur || step?.closes) keyboard = 0
      const said = `run ${i}, after ${n ? JSON.stringify(step) : 'the first draw'}: ${JSON.stringify(seen[n])}`
      t.diagnostic(said)
      assert.deepEqual(badges, ['NeedsTab:28'], said)
      // Up with the keyboard, not at once: the first time, and after one that was let go of or went unsaid.
      if (step?.keyboard) assert.ok(animated > seen[n - 1].animated, said)
      const open = size !== FOLDED
      if (!typed) return assert.ok(!open, `no message box, ${said}`)
      // Over the tabs, and as much higher as the room made for a keyboard that is up.
      const foot = bar[1] - keyboard
      assert.ok(typed[3] <= foot && foot - typed[3] < 32, said)
      if (open) assert.ok(title && column && title[0] >= column[0] && title[2] <= column[2], said)
    })
  })
})
