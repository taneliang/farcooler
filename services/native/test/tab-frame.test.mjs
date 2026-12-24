// The tab bar check's frame (src/test-setup/TabFrame.tsx) keeps the pane when an
// Android phone turns, and keeps its message box out from under the system's bar
// on a tablet (ov-2120). Those are what native.yml's first run on an emulator
// found. No device here: the frame runs in Chrome, over a stand-in for the
// system's tabs with Android's rules. What a device does is native.yml's run.

import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { promisify } from 'node:util'

import { CHROME, openPage } from './chrome-page.mjs'

const app = resolve(import.meta.dirname, '..')
// native.yml's emulators, in dp, with the 48 dp of Android's three buttons: at the foot, or at a turned phone's side.
const PHONE = { width: 411, height: 914, insets: { top: 24, right: 0, bottom: 48, left: 0 } }
const PHONE_TURNED = { width: 914, height: 411, insets: { top: 24, right: 48, bottom: 0, left: 0 } }
const TABLET = { width: 800, height: 1280, insets: { top: 24, right: 0, bottom: 48, left: 0 } }
const TABLET_TURNED = { width: 1280, height: 800, insets: { top: 24, right: 0, bottom: 48, left: 0 } }
const RUNS = [
  { first: PHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-Board' }, { tap: 'bar-Orchestrator' }, { turn: PHONE_TURNED }, { turn: PHONE }] },
  { first: PHONE, steps: [{ type: 'half a thought' }, { turn: PHONE_TURNED }, { tap: 'nav-Board' }, { turn: PHONE }] },
  { first: TABLET, steps: [{ type: 'half a thought' }, { tap: 'nav-Board' }, { turn: TABLET_TURNED }, { turn: TABLET }] },
]

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('the tabs around the orchestrator, turned and tapped, on Android\'s rules', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-tab-frame-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  await promisify(execFile)('npx', ['expo', 'export:embed', '--platform', 'web', '--entry-file', 'test/tab-frame/page.tsx', '--bundle-output', join(scratch, 'page.js'), '--dev', 'false', '--max-workers', '2'], { cwd: app, maxBuffer: 1 << 26, env: { ...process.env, EXPO_OVERRIDE_METRO_CONFIG: 'test/tab-frame/metro.config.js' } })
  const page = join(scratch, 'page.html')
  writeFileSync(page, `<!doctype html><title>${encodeURIComponent(JSON.stringify(RUNS))}</title><body><script src="page.js"></script>`)
  const { runs, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'ran' || type === 'failed'), seconds: 120 })
  assert.ok(runs, why)
  const tabs = [
    ['Orchestrator', 'Orchestrator', 'Board', 'Orchestrator', 'Needs', 'Orchestrator'],
    ['Orchestrator', 'Orchestrator', 'Needs', 'Board', 'Board'],
    ['Needs', 'Needs', 'Board', 'Board', 'Board'],
  ]
  RUNS.forEach(({ first, steps }, i) => {
    let size = first
    runs[i].forEach((seen, n) => {
      const step = steps[n - 1]
      if (step?.turn) size = step.turn
      const said = `run ${i}, after ${n ? JSON.stringify(step) : 'the first draw'}: ${JSON.stringify(seen)}`
      t.diagnostic(said)
      const docked = size.width >= 744
      assert.equal(seen.died, null, said)
      assert.equal(seen.tab, tabs[i][n], said)
      assert.equal(seen.typed, n ? 'half a thought' : '', said)
      assert.equal(seen.made, 'made 1', said)
      // Docked, the bar is ours, at the side.
      assert.deepEqual([seen.bar !== null, seen.rail], [!docked, docked], said)
      if (!docked && seen.tab !== 'Orchestrator') return assert.equal(seen.box, null, said)
      // All of the box is inside the system's edges, and over none of the bar.
      const [, , right, bottom] = seen.box
      assert.ok(right <= size.width - size.insets.right, said)
      assert.ok(bottom <= (seen.bar ? seen.bar[1] : size.height - size.insets.bottom), said)
    })
  })
})
