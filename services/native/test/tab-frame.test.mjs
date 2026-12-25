// The app's tabs (src/wiring/shell.tsx, ov-2091) keep the orchestrator when an
// Android phone turns, and keep its message box out from under the system's bar
// on a tablet (ov-2120). Those are what native.yml's first run on an emulator
// found, in ov-2088's check of a tab bar. Each tab keeps its page, what is typed
// there and how far it is scrolled, with what React Native doesn't tell a hidden list (ov-2168)
// and rows arriving over the ones being read (ov-2169). On both systems the pane fills the room between the clock and the bar,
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
/// A ticket whose agent runs, with its Terminal open on the Board's tab: More and back, then the same terminal opened on
/// Needs you's tab too, closed there, and back.
const WORKED = 't-1951'
const TERMINAL = { asks: true, steps: [{ ticket: WORKED, on: 'terminal' }, { tap: 'bar-MoreTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-NeedsTab' }, { ticket: WORKED, on: 'terminal' }, { pop: true }, { tap: 'bar-BoardTab' }] }
const TERMINALS = { android: { first: PHONE, ...TERMINAL }, ios: { first: IPHONE, ...TERMINAL } }
/// Its ⋯ menu, then Rename with a name typed, and a notification tapped meanwhile that opens Needs you. Back there, the
/// device turned and turned back, the sheet closed, and Rename again; then Close. Last, Rename closed by its route, as a swipe or Back closes it.
const rename = (first, turned) => ({ first, asks: true, steps: [
  { ticket: WORKED }, { tap: 'ticket-more' }, { pick: 'Rename' }, { type: 'a new name', into: 'sheet' }, { go: 'Needs' }, { tap: 'bar-BoardTab' }, { turn: turned }, { turn: first },
  { tap: 'ticket-ask-dismiss' }, { tap: 'ticket-more' }, { pick: 'Rename' }, { tap: 'ticket-ask-dismiss' }, { tap: 'ticket-more' }, { pick: 'Close' }, { tap: 'ticket-ask-dismiss' },
  { tap: 'ticket-more' }, { pick: 'Rename' }, { pop: true },
] })
const RENAMES = { android: rename(PHONE, PHONE_TURNED), ios: rename(IPHONE, IPHONE_TURNED) }
/// The app's own pages, each scrolled, left for another tab while agents write, and come back to (ov-2168).
const PLACES = { places: true, steps: [
  { list: 'thread', to: 1500 }, { tap: 'bar-NeedsTab' }, { tap: 'bar-Orchestrator' }, { tap: 'bar-NeedsTab' },
  { list: 'needs', to: 900 }, { tap: 'bar-BoardTab' }, { list: 'board', to: 900 }, { tap: 'bar-LandingsTab' }, { list: 'landings', to: 900 }, { arrives: true },
  { tap: 'bar-Orchestrator' }, { tap: 'bar-NeedsTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-LandingsTab' },
  { ticket: WORKED }, { list: 'ticket', to: 300 }, { tap: 'bar-MoreTab' }, { arrives: true }, { tap: 'bar-LandingsTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-Orchestrator' },
  // Rows over the ones being read, on every list behind another tab or under a ticket (ov-2169).
  { arrives: ['needs', 'board', 'landings'] }, { tap: 'bar-NeedsTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-LandingsTab' }, { pop: true },
  // Twice in a row, as another place taken on the way would show.
  { tap: 'bar-NeedsTab' }, { arrives: ['landings', 'board'] }, { tap: 'bar-LandingsTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-NeedsTab' },
] }
const PLACED = { android: { first: PHONE, ...PLACES }, ios: { first: IPHONE, ...PLACES } }
/// The conversation, scrolled up past its questions, as scripts/parts-walk.mjs does on an emulator (ov-2170). On a phone the
/// Board is what first asks for them, so 28 cards arrive as the thread is hidden, and more come while it is hidden and
/// while it is read. Docked, the thread stays on show, and each question is a line beside Needs you and a card beside the Board.
const asked = (to, away, back, needs) => [{ list: 'thread', to }, { tap: away }, { tap: back }, { tap: needs }, { asked: 2 }, { tap: back }, { asked: 2 }, { tap: away }, { asked: 1 }, { tap: back }]
const UNDOCKED = { places: true, questions: true, steps: asked(1000, 'bar-BoardTab', 'bar-Orchestrator', 'bar-NeedsTab') }
const DOCKED = (needs, board) => ({ places: true, questions: true, steps: [{ list: 'thread', to: 2000 }, { tap: board }, { asked: 2 }, { tap: needs }, { asked: 1 }, { tap: board }, { tap: needs }] })
const QUESTIONED = {
  android: [{ first: PHONE, ...UNDOCKED }, { first: TABLET, ...DOCKED('nav-Needs', 'nav-Board') }],
  ios: [{ first: IPHONE, ...UNDOCKED }, { first: DUO, ...DOCKED('bar-NeedsTab', 'bar-BoardTab') }],
}
/// The Board being read, and the ticket at the top of it changes rank, then the next one there changes group. Then one that was being
/// read changes group behind another tab.
const moved = (first, under) => ({ first, places: true, steps: [{ tap: 'bar-BoardTab' }, { list: 'board', to: 900 }, { moves: 'rank', under }, { moves: 'group', under }, { tap: 'bar-NeedsTab' }, { tap: 'bar-BoardTab' }, { moves: 'rank', under }, { tap: 'bar-NeedsTab' }, { moves: 'group', under }, { tap: 'bar-BoardTab' }] })
/// How tall each system's header is there, the clock's strip included, and the docked orchestrator's own under the clock.
const HEADER = { android: 88, ios: 100 }, HEAD = { android: 64, ios: 44 }

const MOVED = { android: moved(PHONE, HEADER.android), ios: moved(IPHONE, HEADER.ios) }

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('the tabs around the orchestrator, turned and tapped, on each system\'s rules', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-tab-frame-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/tab-frame/page.tsx', '--dev', 'true'], built, { share: true, env: { ...process.env, EXPO_OVERRIDE_METRO_CONFIG: 'test/tab-frame/metro.config.js' } })
  // A build for release would have the web's name for the system written into it, and page.tsx gives it another: hence `--dev true`.
  let pages = 0
  const seenOn = async (os, runs) => {
    const page = join(built, `${os}-${++pages}.html`)
    writeFileSync(page, `<!doctype html><meta charset="utf-8"><title>${encodeURIComponent(JSON.stringify({ os, runs }))}</title><body><script src="page.js"></script>`)
    const seen = await openPage(page, { until: heard => heard.find(({ type }) => type === 'ran' || type === 'failed'), seconds: 120 })
    assert.ok(seen.runs, seen.why)
    return seen.runs
  }
  // Side by side, each in a browser of its own.
  const [android, ios, askedAndroid, askedIos, ...placed] = await Promise.all([
    seenOn('android', [...ANDROID, RENAMES.android, TERMINALS.android, READS.android, ASKS.android]), seenOn('ios', [...IOS, RENAMES.ios, TERMINALS.ios, READS.ios, ASKS.ios]),
    seenOn('android', QUESTIONED.android), seenOn('ios', QUESTIONED.ios),
    seenOn('ios', [PLACED.ios, MOVED.ios]), seenOn('android', [PLACED.android, MOVED.android]),
  ])
  const questioned = [['android', askedAndroid], ['ios', askedIos]].flatMap(([os, runs]) => runs.map((run, i) => [`${os}, ${QUESTIONED[os][i].first.width} wide`, QUESTIONED[os][i].steps, run]))
  for (const [what, steps, run] of questioned) run.forEach(({ died, tab, made, said }, n) => t.diagnostic(`${what}, after ${n ? JSON.stringify(steps[n - 1]) : 'the first draw'}: ${died ?? tab}, made ${made}, ${JSON.stringify(said)}`))
  for (const each of questioned) conversation(...each)
  for (const [i, os] of ['ios', 'android'].entries()) places(t, os, placed[i][0])
  for (const [i, os] of ['ios', 'android'].entries()) stays(t, os, placed[i][1])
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
  // A terminal is held only by the page on show. Behind another tab it is as the desktop had it, and anyone may type.
  for (const [os, run] of [['android', android.at(-3)], ['ios', ios.at(-3)]]) {
    const held = attached => ({ streams: 1, attached, writer: true, size: 'phone' }), free = attached => ({ streams: 0, attached, writer: false, size: 'desktop' })
    t.diagnostic(`${os}, terminal: ${JSON.stringify(run.map(({ tab, terminal }) => [tab, terminal]))}`)
    assert.deepEqual(run.map(({ died, tab, terminal }) => [died, tab, terminal]), [
      [null, 'Orchestrator', free(0)], [null, 'BoardTab', held(1)], [null, 'MoreTab', free(1)], [null, 'BoardTab', held(2)],
      [null, 'NeedsTab', free(2)], [null, 'NeedsTab', held(3)], [null, 'NeedsTab', free(3)], [null, 'BoardTab', held(4)],
    ], os)
  }
  // A page's sheet is over its own tab alone, and is as it was left once that is back. What is typed in it outlives
  // that, a turn and the sheet itself.
  for (const [os, run] of [['android', android.at(-4)], ['ios', ios.at(-4)]]) {
    const typed = 'field: a new name'
    t.diagnostic(`${os}, sheets: ${JSON.stringify(run.map(({ tab, sheets }) => [tab, sheets]))}`)
    assert.deepEqual(run.map(({ died, tab, sheets }) => [died, tab, ...sheets]), [
      [null, 'Orchestrator'], [null, 'BoardTab'], [null, 'BoardTab', 'menu'], [null, 'BoardTab', 'field: Claude · Opus'], [null, 'BoardTab', typed], [null, 'NeedsTab'], [null, 'BoardTab', typed], [null, 'BoardTab', typed], [null, 'BoardTab', typed],
      [null, 'BoardTab'], [null, 'BoardTab', 'menu'], [null, 'BoardTab', typed], [null, 'BoardTab'], [null, 'BoardTab', 'menu'], [null, 'BoardTab', 'question'], [null, 'BoardTab'],
      [null, 'BoardTab', 'menu'], [null, 'BoardTab', typed], [null, 'BoardTab'],
    ], os)
    // Closing one, by its button or by its route, never puts it back on the way: the end is right either way.
    t.diagnostic(`${os}, sheets drawn: ${JSON.stringify(run.map(({ drew }) => drew))}`)
    assert.deepEqual([9, 12, 15, 18].map(n => [RENAMES[os].steps[n - 1], run[n].drew]), [9, 12, 15, 18].map(n => [RENAMES[os].steps[n - 1], 0]), os)
    // Its menu's opening is counted. Rename then takes the menu's place in the same sheet.
    assert.ok(run[16].drew > 0, `${os}: opening one is seen`)
  }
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

/// Each list is where it was scrolled to whenever its tab shows again, whatever was written meanwhile.
function places(t, os, run) {
  const left = {}
  run.forEach(({ died, tab, made, lists }, n) => {
    const step = PLACES.steps[n - 1]
    const said = `${os}, places, after ${n ? JSON.stringify(step) : 'the first draw'}: ${tab}, ${JSON.stringify(lists)}`
    t.diagnostic(said)
    assert.deepEqual([died, made], [null, 1], said)
    if (step?.list) {
      assert.notEqual(lists[step.list], run[n - 1].lists[step.list], `it scrolled: ${said}`)
      left[step.list] = lists[step.list]
    }
    for (const [name, line] of Object.entries(lists)) if (left[name]) assert.equal(line, left[name], said)
  })
  assert.deepEqual(Object.keys(left), ['thread', 'needs', 'board', 'landings', 'ticket'])
  // Each was seen again after it was left.
  const seen = [[3, 'thread'], [11, 'thread'], [12, 'needs'], [13, 'board'], [14, 'landings'], [19, 'ticket'], [20, 'board'], [21, 'thread'],
    [23, 'needs'], [24, 'board'], [25, 'ticket'], [26, 'landings'], [27, 'needs'], [29, 'landings'], [30, 'board'], [31, 'needs']]
  for (const [n, name] of seen) assert.equal(run[n].lists[name], left[name], `${os}, after step ${n}`)
}

/// The Board stays at its offset as the ticket being read moves: the tickets round it are still there, and it isn't followed.
function stays(t, os, run) {
  const was = run[2].boardAt
  run.forEach(({ died, made, tab, reading, boardAt, lists }, n) => {
    const step = MOVED[os].steps[n - 1]
    const said = `${os}, moved, after ${n ? JSON.stringify(step) : 'the first draw'}: ${tab}, ticket ${reading}, at ${boardAt}, ${JSON.stringify(lists)}`
    t.diagnostic(said)
    assert.deepEqual([died, made], [null, 1], said)
    if (n > 1 && tab === 'BoardTab') assert.equal(boardAt, was, said)
    if (n > 1 && tab === 'BoardTab') assert.doesNotMatch(lists.board, new RegExp(`^Ticket ${reading},`), said)
  })
  assert.ok(was > 0 && new Set(run.map(({ reading }) => reading)).size > 3, `${os}: it scrolled, and one ticket after another moved`)
}

/// Every line of the conversation is where it was, whatever its questions did under it.
function conversation(what, steps, run) {
  const was = run[1].said.lines
  assert.ok(was.length > 3 && was.every(line => !line.includes('Approve')), `${what}: the conversation, and no question: ${was.join('\n')}`)
  assert.notDeepEqual(was, run[0].said.lines, `${what}: it scrolled`)
  run.slice(1).forEach(({ died, made, said }, n) => {
    assert.deepEqual([died, made], [null, 1], what)
    if (said) assert.deepEqual(said.lines, was, `${what}, after ${JSON.stringify(steps[n])}`)
  })
  assert.ok(run.at(-1).said.questions > 28, `${what}: the questions are there: ${run.at(-1).said.questions}`)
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
