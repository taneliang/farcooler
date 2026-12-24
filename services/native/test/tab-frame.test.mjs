// The app's tabs (src/wiring/shell.tsx, ov-2091) keep the orchestrator when an
// Android phone turns, and keep its message box out from under the system's bar
// on a tablet (ov-2120). Those are what native.yml's first run on an emulator
// found, in ov-2088's check of a tab bar. Each tab keeps its page, what is typed
// there and how far it is scrolled. On both systems the pane fills the room between the clock and the bar,
// and the thread in it is drawn (ov-2121). No device here: the frame and the
// app's own pane run in Chrome, over a stand-in for the system's tabs with that
// system's rules. What a device does is native.yml's run.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { CHROME, openPage } from './chrome-page.mjs'

// native.yml's emulators, in dp, with the 48 dp of Android's three buttons: at the foot, or at a turned phone's side.
const PHONE = { width: 411, height: 914, insets: { top: 24, right: 0, bottom: 48, left: 0 } }
const PHONE_TURNED = { width: 914, height: 411, insets: { top: 24, right: 48, bottom: 0, left: 0 } }
const TABLET = { width: 800, height: 1280, insets: { top: 24, right: 0, bottom: 48, left: 0 } }
const TABLET_TURNED = { width: 1280, height: 800, insets: { top: 24, right: 0, bottom: 48, left: 0 } }
const IPHONE = { width: 402, height: 874, insets: { top: 62, right: 0, bottom: 34, left: 0 } }
const IPHONE_TURNED = { width: 874, height: 402, insets: { top: 0, right: 62, bottom: 20, left: 62 } }
const DUO = { width: 669, height: 951, insets: { top: 0, right: 84, bottom: 21, left: 0 } }
/// An open foldable: docked, with the tabs at the foot.
const FOLD = { width: 673, height: 841, insets: { top: 24, right: 0, bottom: 24, left: 0 } }
const page = [{ type: 'to a page', into: 'Needs' }, { scroll: 'Needs', to: 700 }]
const ANDROID = [
  { first: PHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-BoardTab' }, { tap: 'bar-Orchestrator' }, { turn: PHONE_TURNED }, { turn: PHONE }] },
  { first: PHONE, steps: [{ type: 'half a thought' }, { turn: PHONE_TURNED }, { tap: 'nav-Board' }, { back: true }, { back: true }, { tap: 'nav-Board' }, { turn: PHONE }] },
  { first: TABLET, steps: [{ type: 'half a thought' }, { tap: 'nav-Board' }, { turn: TABLET_TURNED }, { turn: TABLET }] },
  { first: FOLD, steps: [{ type: 'half a thought' }, { tap: 'nav-Board' }, { turn: PHONE }, { turn: FOLD }] },
  { first: PHONE, steps: [{ type: 'half a thought' }, { turn: PHONE_TURNED, link: 't-1' }, { turn: PHONE }] },
]
const IOS = [
  { first: IPHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-BoardTab' }, { tap: 'bar-Orchestrator' }, { turn: IPHONE_TURNED }, { turn: IPHONE }] },
  { first: IPHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-NeedsTab' }, ...page, { tap: 'bar-BoardTab' }, { tap: 'bar-NeedsTab' }, { turn: IPHONE_TURNED }, { turn: IPHONE }] },
  { first: IPHONE, steps: [{ type: 'half a thought' }, { ticket: 't-1' }, { tap: 'bar-Orchestrator' }, { tap: 'bar-BoardTab' }] },
  { first: DUO, steps: [{ type: 'half a thought' }, { ticket: 't-1' }] },
  { first: IPHONE, steps: [{ type: 'half a thought' }, { turn: IPHONE_TURNED, link: 't-1' }, { turn: IPHONE }] },
  { first: DUO, steps: [{ type: 'half a thought' }, { turn: IPHONE, link: 't-1' }] },
]
/// Two tickets with a question each, kept open on two tabs beside the docked orchestrator, and Back from each.
const [A, B] = ['t-1949', 't-1940']
const asks = (first, needs, board) => ({ first, asks: true, steps: [{ ticket: A }, { tap: board }, { ticket: B }, { tap: needs }, { tap: board }, { pop: true }, { tap: needs }, { pop: true }] })
const ASKS = { android: asks(TABLET, 'nav-Needs', 'nav-Board'), ios: asks(DUO, 'bar-NeedsTab', 'bar-BoardTab') }
/// A ticket kept on the Board's tab, which an agent writes on while More shows.
const READ = { asks: true, steps: [{ ticket: A }, { tap: 'bar-MoreTab' }, { news: A }, { tap: 'bar-BoardTab' }] }
const READS = { android: { first: PHONE, ...READ }, ios: { first: IPHONE, ...READ } }
/// How tall each system's header is there, the clock's strip included, and the docked orchestrator's own under the clock.
const HEADER = { android: 88, ios: 100 }, HEAD = { android: 64, ios: 44 }

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('the tabs around the orchestrator, turned and tapped, on each system\'s rules', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-tab-frame-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/tab-frame/page.tsx', '--dev', 'true'], built, { share: true, env: { ...process.env, EXPO_OVERRIDE_METRO_CONFIG: 'test/tab-frame/metro.config.js' } })
  // A build for release would have the web's name for the system written into it, and page.tsx gives it another: hence `--dev true`.
  const seenOn = async (os, runs) => {
    const page = join(built, `${os}.html`)
    writeFileSync(page, `<!doctype html><title>${encodeURIComponent(JSON.stringify({ os, runs }))}</title><body><script src="page.js"></script>`)
    const seen = await openPage(page, { until: heard => heard.find(({ type }) => type === 'ran' || type === 'failed'), seconds: 120 })
    assert.ok(seen.runs, seen.why)
    return seen.runs
  }
  // Side by side, each in a browser of its own.
  const [android, ios] = await Promise.all([seenOn('android', [...ANDROID, READS.android, ASKS.android]), seenOn('ios', [...IOS, READS.ios, ASKS.ios])])
  // Docked, the page beside the orchestrator is the tab last chosen.
  check(t, 'android', ANDROID, android, [
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'Orchestrator', 'BoardTab', 'Orchestrator'],
    ['Orchestrator', 'Orchestrator', 'NeedsTab', 'BoardTab', 'NeedsTab', 'NeedsTab', 'BoardTab', 'BoardTab'],
    ['NeedsTab', 'NeedsTab', 'BoardTab', 'BoardTab', 'BoardTab'],
    ['NeedsTab', 'NeedsTab', 'BoardTab', 'BoardTab', 'BoardTab'],
    // A ticket's link as the window turns stays on show: the turn doesn't move the app after it.
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'BoardTab'],
  ], runs => {
    assert.deepEqual(runs[4].map(seen => seen.page), ['', '', 'Ticket', 'Ticket'])
    // Android's Back where the pane is docked: to the first tab, and from that out of the app.
    assert.deepEqual(runs[1].map(seen => seen.left), [0, 0, 0, 0, 0, 1, 1, 1])
  })
  check(t, 'ios', IOS, ios, [
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'Orchestrator', 'BoardTab', 'Orchestrator'],
    ['Orchestrator', 'Orchestrator', 'NeedsTab', 'NeedsTab', 'NeedsTab', 'BoardTab', 'NeedsTab', 'NeedsTab', 'NeedsTab'],
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'Orchestrator', 'BoardTab'],
    // Beside Needs you, the ticket opens there.
    ['NeedsTab', 'NeedsTab', 'NeedsTab'],
    // The link again, docking and undocking.
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'BoardTab'],
    ['NeedsTab', 'NeedsTab', 'BoardTab'],
  ], runs => {
    assert.deepEqual([runs[4], runs[5]].map(run => run.at(-1).page), ['Ticket', 'Ticket'])
    // Another tab and back, then docked and undocked: the page has its words and its place.
    for (const at of [4, 6, 7, 8]) assert.deepEqual(runs[1][at].kept, ['to a page', 700], `iOS, after step ${at}`)
    // A ticket opened from the thread is over the Board, and still there after the orchestrator.
    assert.deepEqual(runs[2].map(seen => seen.page), ['', '', 'Ticket', '', 'Ticket'])
    assert.deepEqual(runs[3].at(-1).page, 'Ticket')
    // iPhone Duo's column is at the right: the pane is at the left, and the tabs reach the column's edge.
    for (const { pane } of runs[3]) assert.deepEqual([pane[0], pane[2]], [0, 280])
  })
  // What arrives on a ticket's page is read once the page is on show, not while another tab is.
  for (const [os, run] of [['android', android.at(-2)], ['ios', ios.at(-2)]]) {
    t.diagnostic(`${os}, read: ${JSON.stringify(run.map(({ tab, read }) => [tab, read]))}`)
    const opened = `${A} opened`
    assert.deepEqual(run.map(({ died, tab, read }) => [died, tab, read]), [
      [null, 'Orchestrator', []], [null, 'BoardTab', [opened]], [null, 'MoreTab', [opened]], [null, 'MoreTab', [opened]], [null, 'BoardTab', [opened, `${A} news`]],
    ], os)
  }
  for (const [os, run] of [['android', android.at(-1)], ['ios', ios.at(-1)]]) questions(t, os, run)
})

function check(t, os, all, runs, tabs, then) {
  all.forEach(({ first, steps }, i) => {
    let size = first
    runs[i].forEach((seen, n) => {
      const step = steps[n - 1]
      if (step?.turn) size = step.turn
      const said = `${os} run ${i}, after ${n ? JSON.stringify(step) : 'the first draw'}: ${JSON.stringify(seen)}`
      t.diagnostic(said)
      const docked = size.width >= 744 || size === DUO || size === FOLD
      assert.equal(seen.died, null, said)
      assert.equal(seen.tab, tabs[i][n], said)
      assert.equal(seen.typed, n ? 'half a thought' : '', said)
      assert.equal(seen.made, 1, said)
      // Docked, Android's bar is ours, at the side. iOS keeps the system's.
      const ours = docked && os === 'android'
      assert.deepEqual([seen.bar !== null, seen.rail !== null], [!ours, ours], said)
      // Each tab has its name, five at most, and the orchestrator's goes while it is docked.
      const names = seen.tabs.map(name => name.replace(/, \d+$/, ''))
      assert.deepEqual(names, [...docked ? [] : ['Home'], 'Needs you', 'Board', 'Landings', 'More'], said)
      // One header at a time says where this is, and the docked pane's own.
      assert.equal(seen.header.length, docked ? 2 : 1, said)
      assert.equal(seen.header.includes('Orchestrator'), docked || seen.tab === 'Orchestrator', said)
      if (!docked && seen.tab !== 'Orchestrator') return assert.equal(seen.box, null, said)
      // All of the box is inside the system's edges, and over none of the bar.
      const [left, , right, bottom] = seen.box
      const foot = !docked ? seen.bar[1] : size === FOLD ? seen.rail[1] - 4 : size.height - size.insets.bottom
      assert.ok(left >= size.insets.left && right <= size.width - size.insets.right, said)
      assert.ok(bottom <= foot, said)
      // And nothing is left between them: the thread starts under the header and has all the box doesn't.
      assert.ok(bottom >= foot - 16, said)
      assert.ok(seen.thread.lines > 0, said)
      assert.equal(seen.thread.box[1], docked ? size.insets.top + HEAD[os] : HEADER[os], said)
      assert.ok(seen.thread.box[3] <= seen.box[1] && seen.thread.box[3] >= seen.box[1] - 16, said)
    })
  })
  then(runs)
}

/// A question is whole once in the window, on the page where its ticket shows, and one answer is filled, whichever
/// tickets the other tabs keep.
function questions(t, os, run) {
  const needs = { pane: [`${A} Open on Needs you`, `${B} Open on Needs you`], page: [] }
  const onA = { pane: [`${A} On the ticket`, `${B} whole`], page: [`${A} filled`] }
  const onB = { pane: [`${A} whole`, `${B} On the ticket`], page: [`${B} filled`] }
  const board = { pane: [`${A} whole`, `${B} filled`], page: [] }
  const tabs = ['NeedsTab', 'NeedsTab', 'BoardTab', 'BoardTab', 'NeedsTab', 'BoardTab', 'BoardTab', 'NeedsTab', 'NeedsTab']
  ;[needs, onA, board, onB, onA, onB, board, onA, needs].forEach((asks, n) => {
    const { died, tab, asks: drawn } = run[n]
    const said = `${os}, two tickets, after ${n ? JSON.stringify(ASKS[os].steps[n - 1]) : 'the first draw'}`
    t.diagnostic(`${said}: ${JSON.stringify(drawn)}`)
    assert.deepEqual({ died, tab, asks: drawn }, { died: null, tab: tabs[n], asks }, said)
  })
}
