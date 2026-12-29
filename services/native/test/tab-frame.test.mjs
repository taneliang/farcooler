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
/// An open foldable: two columns, with the tabs at the foot. An iPad's, a tablet's and the Duo's of these widths are the same (ov-2216).
const FOLD = { width: 673, height: 841, insets: { top: 24, right: 0, bottom: 24, left: 0 } }
const twoColumns = size => size === DUO || size === FOLD || size === TABLET
const page = [{ type: 'to a page', into: 'Needs' }, { scroll: 'Needs', to: 700 }]
/// With two columns the orchestrator is on show only while nothing is open beside the list (ov-2216). Its link closes the
/// ticket there, and folded it is still what shows. And the display opened on it leaves it on show, over the ticket its
/// tab before had open, unless a link opens one meanwhile.
const asksFor = (open, phone) => [
  { first: open, steps: [{ type: 'half a thought' }, { ticket: 't-1' }, { go: 'orchestrator' }, { turn: phone }] },
  { first: phone, steps: [{ ticket: 't-1' }, { tap: 'bar-Orchestrator' }, { type: 'half a thought' }, { turn: open }, { turn: phone }] },
  { first: phone, steps: [{ type: 'half a thought' }, { ticket: 't-1' }, { tap: 'bar-Orchestrator' }, { turn: open, link: 't-2' }] },
]
const ASKED_FOR = [
  [['NeedsTab', 'Needs'], ['NeedsTab', 'Needs'], ['NeedsTab', 'Needs,Ticket'], ['NeedsTab', 'Needs'], ['Orchestrator', '']],
  [['Orchestrator', ''], ['BoardTab', 'Ticket'], ['Orchestrator', ''], ['Orchestrator', ''], ['BoardTab', 'Board'], ['Orchestrator', '']],
  [['Orchestrator', ''], ['Orchestrator', ''], ['BoardTab', 'Ticket'], ['Orchestrator', ''], ['BoardTab', 'Board,Ticket']],
]
/// The same with a question, or a landing, opened in its list on the phone, which would go on beside the list.
const HELD = ['needs', 'landings'].map(name => ({ first: IPHONE, places: true, questions: true, steps: [
  { tap: name === 'needs' ? 'bar-NeedsTab' : 'bar-LandingsTab' }, { list: name, to: 325 }, { press: name, under: 100 }, { tap: 'bar-Orchestrator' }, { turn: DUO },
] }))
const ANDROID = [
  { first: PHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-BoardTab' }, { tap: 'bar-Orchestrator' }, { turn: PHONE_TURNED }, { turn: PHONE }] },
  { first: PHONE, steps: [{ type: 'half a thought' }, { turn: PHONE_TURNED }, { tap: 'nav-Board' }, { back: true }, { back: true }, { tap: 'nav-Board' }, { turn: PHONE }] },
  { first: TABLET, steps: [{ type: 'half a thought' }, { tap: 'nav-Board' }, { turn: TABLET_TURNED }, { turn: TABLET }] },
  { first: FOLD, steps: [{ type: 'half a thought' }, { tap: 'nav-Board' }, { turn: PHONE }, { turn: FOLD }] },
  { first: PHONE, steps: [{ type: 'half a thought' }, { turn: PHONE_TURNED, link: 't-1' }, { turn: PHONE }] },
  ...asksFor(FOLD, PHONE),
]
/// Nothing tapped: opened on a phone, and docked then folded before any tab is chosen (ov-2117).
const UNTOUCHED = { android: [{ first: PHONE, unasked: true, steps: [] }, { first: FOLD, unasked: true, steps: [{ turn: PHONE }] }], ios: [{ first: IPHONE, unasked: true, steps: [] }, { first: DUO, unasked: true, steps: [{ turn: IPHONE }] }] }
const IOS = [
  { first: IPHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-BoardTab' }, { tap: 'bar-Orchestrator' }, { turn: IPHONE_TURNED }, { turn: IPHONE }] },
  { first: IPHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-NeedsTab' }, ...page, { tap: 'bar-BoardTab' }, { tap: 'bar-NeedsTab' }, { turn: IPHONE_TURNED }, { turn: IPHONE }] },
  { first: IPHONE, steps: [{ type: 'half a thought' }, { ticket: 't-1' }, { tap: 'bar-Orchestrator' }, { tap: 'bar-BoardTab' }] },
  { first: DUO, steps: [{ type: 'half a thought' }, { ticket: 't-1' }] },
  { first: IPHONE, steps: [{ type: 'half a thought' }, { turn: IPHONE_TURNED, link: 't-1' }, { turn: IPHONE }] },
  { first: DUO, steps: [{ type: 'half a thought' }, { turn: IPHONE, link: 't-1' }] },
  ...asksFor(DUO, IPHONE),
]
/// Two tickets with a question each, kept open on two tabs beside the docked orchestrator, and Back from each.
const [A, B] = ['t-1949', 't-1940']
const asks = (first, needs, board) => ({ first, asks: true, steps: [{ ticket: A }, { tap: board }, { ticket: B }, { tap: needs }, { tap: board }, { pop: true }, { tap: needs }, { pop: true }] })
const ASKS = { android: asks(TABLET_TURNED, 'nav-Needs', 'nav-Board'), ios: asks(DUO, 'bar-NeedsTab', 'bar-BoardTab') }
/// A ticket kept on the Board's tab, which an agent writes on while More shows.
const READ = { asks: true, steps: [{ ticket: A }, { tap: 'bar-HomeTab' }, { news: A }, { tap: 'bar-BoardTab' }] }
const READS = { android: { first: PHONE, ...READ }, ios: { first: IPHONE, ...READ } }
/// A ticket whose agent runs, with its Terminal open on the Board's tab: More and back, then the same terminal opened on
/// Needs you's tab too, closed there, and back.
const WORKED = 't-1951'
const TERMINAL = { asks: true, steps: [{ ticket: WORKED, on: 'terminal' }, { tap: 'bar-HomeTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-NeedsTab' }, { ticket: WORKED, on: 'terminal' }, { pop: true }, { tap: 'bar-BoardTab' }] }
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
  { ticket: WORKED }, { list: 'ticket', to: 300 }, { tap: 'bar-HomeTab' }, { arrives: true }, { tap: 'bar-LandingsTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-Orchestrator' },
  // Rows over the ones being read, on every list behind another tab or under a ticket (ov-2169).
  { arrives: ['needs', 'board', 'landings'] }, { tap: 'bar-NeedsTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-LandingsTab' }, { pop: true },
  // Twice in a row, as another place taken on the way would show.
  { tap: 'bar-NeedsTab' }, { arrives: ['landings', 'board'] }, { tap: 'bar-LandingsTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-NeedsTab' },
] }
/// On a tablet, docked: the pages alone, by the tabs at the side. The thread is always on show there.
const TABLET_PLACES = { places: true, steps: [
  { list: 'needs', to: 900 }, { tap: 'nav-Board' }, { list: 'board', to: 900 }, { tap: 'nav-Landings' }, { list: 'landings', to: 900 }, { arrives: ['needs', 'board'] },
  { tap: 'nav-Needs' }, { arrives: ['landings', 'board'] }, { tap: 'nav-Board' }, { tap: 'nav-Landings' }, { ticket: WORKED }, { list: 'ticket', to: 300 }, { tap: 'nav-Needs' }, { arrives: true }, { tap: 'nav-Landings' }, { tap: 'nav-Board' },
] }
const PLACED = { android: { first: PHONE, ...PLACES }, ios: { first: IPHONE, ...PLACES } }
/// The conversation, scrolled up past its questions, as scripts/parts-walk.mjs does on an emulator (ov-2170). On a phone the
/// Board is what first asks for them, so 28 cards arrive as the thread is hidden, and more come while it is hidden. Two
/// come while it is read, which move it, and from then on it comes back to where they left it.
const asked = (to, away, back, needs) => [{ list: 'thread', to }, { tap: away }, { tap: back }, { tap: needs }, { asked: 2 }, { tap: back }, { asked: 2 }, { tap: away }, { asked: 1 }, { tap: back }]
const QUESTIONS = { places: true, questions: true, steps: asked(1000, 'bar-BoardTab', 'bar-Orchestrator', 'bar-NeedsTab') }
const QUESTIONED = { android: { first: PHONE, ...QUESTIONS }, ios: { first: IPHONE, ...QUESTIONS } }
/// The same, docked: it is on show throughout, and its questions are lines beside Needs you and cards beside another tab. More
/// come beside each, and a message, and a ticket is opened over the Board. In the second of two columns they are cards
/// beside each list, and the ticket takes its place.
const beside = (first, tab, at) => ({ first, places: true, questions: true, steps: [
  ...at.map(to => ({ list: 'thread', to })), { tap: tab('Board') }, { asked: 2 }, { tap: tab('Landings') }, { asked: 1 }, { tap: tab('Needs') }, { asked: 1 }, { arrives: true }, { tap: tab('Board') }, { ticket: WORKED }, { tap: tab('Needs') },
] })
const BESIDE = { android: beside(TABLET_TURNED, name => `nav-${name}`, [3000]), ios: beside(DUO, name => `bar-${name}Tab`, [99999, 9200]) }
/// The conversation at its very start, where the top of the view is in the padding past its first message: 99999 is past any
/// end. On a phone the Board brings the questions, and more come while it is hidden. Docked, they change form, and more come.
const START = 99999
const begun = (first, tab, docked) => ({ first, places: true, questions: true, start: true, steps: docked
  ? [{ list: 'thread', to: START }, { tap: tab('Board') }, { asked: 2 }, { tap: tab('Landings') }, { tap: tab('Needs') }, { asked: 1 }]
  : [{ list: 'thread', to: START }, { tap: tab('Board') }, { tap: 'bar-Orchestrator' }, { tap: tab('Needs') }, { asked: 2 }, { tap: 'bar-Orchestrator' }] })
const BEGUN = {
  android: begun(PHONE, name => `bar-${name}Tab`), ios: begun(IPHONE, name => `bar-${name}Tab`), tablet: begun(TABLET, name => `nav-${name}`, true),
}
/// The Board being read, and the ticket at the top of it changes rank, then the next one there changes group. Then one that was being
/// read changes group behind another tab.
const moved = (first, under) => ({ first, places: true, steps: [{ tap: 'bar-BoardTab' }, { list: 'board', to: 900 }, { moves: 'rank', under }, { moves: 'group', under }, { tap: 'bar-NeedsTab' }, { tap: 'bar-BoardTab' }, { moves: 'rank', under }, { tap: 'bar-NeedsTab' }, { moves: 'group', under }, { tap: 'bar-BoardTab' }] })
/// How tall each system's header is there, the clock's strip included, and the docked orchestrator's own under the clock.
const HEADER = { android: 88, ios: 100 }, HEAD = { android: 64, ios: 44 }

const MOVED = { android: moved(PHONE, HEADER.android), ios: moved(IPHONE, HEADER.ios) }

/// The row that the top of the view cuts is pressed, which opens it, and pressed again: a landing, then one of Needs you, whose
/// open one far over it closes. Then the thread, with a message cut there, and each message is written on behind another tab (ov-2170).
const opened = (first, under) => ({ first, places: true, questions: true, steps: [
  { tap: 'bar-LandingsTab' }, { list: 'landings', to: 325 }, { press: 'landings', under }, { press: 'landings', under },
  { tap: 'bar-NeedsTab' }, { list: 'needs', to: 600 }, { press: 'needs', under },
  { tap: 'bar-Orchestrator' }, { list: 'thread', to: 5960, cutAt: under }, { tap: 'bar-HomeTab' }, { grows: true }, { tap: 'bar-Orchestrator' },
] })
const OPENED = { android: opened(PHONE, HEADER.android), ios: opened(IPHONE, HEADER.ios) }

/// The conversation past its 28 questions, in the middle of a message, as the window turns, or an iPhone Duo or a foldable opens,
/// and back, twice. Then further up, where a list that was lost among the questions stayed there (ov-2176).
const turned = (first, other, under, more = []) => ({ first, places: true, questions: true, steps: [
  { tap: 'bar-BoardTab' }, { tap: 'bar-Orchestrator' }, { list: 'thread', to: START }, ...[{ to: 5960, cutAt: under }, ...more].flatMap(at => [{ list: 'thread', ...at }, { turn: other }, { turn: first }, { turn: other }, { turn: first }]),
] })
const TURNED = {
  ios: [turned(IPHONE, IPHONE_TURNED, HEADER.ios, [{ to: 7300 }]), turned(IPHONE, DUO, HEADER.ios)],
  android: [turned(PHONE, PHONE_TURNED, HEADER.android), turned(PHONE, FOLD, HEADER.android)],
}

/// The same, with what else can come in a turn, in each order (ov-2180): a scroll of React Native's own before the list hears of its new
/// size, while it is held and after, and another turn, or a fold, before it is still.
const strayed = (first, other, under, third) => ({ first, places: true, questions: true, steps: [
  { tap: 'bar-BoardTab' }, { tap: 'bar-Orchestrator' }, { list: 'thread', to: START }, { list: 'thread', to: 5960, cutAt: under },
  ...[0, 100, 700].flatMap(apart => [{ turn: other, then: first, apart }, { turn: other, then: third, apart }, { turn: first }]),
  ...['early', 'held', 'late', 'twice'].flatMap(stray => [{ turn: other, stray }, { turn: first, stray }]),
  { turn: other, then: third, apart: 100, stray: 'late' }, { turn: first, stray: 'late' },
] })
const STRAYED = { ios: strayed(IPHONE, IPHONE_TURNED, HEADER.ios, DUO), android: strayed(PHONE, PHONE_TURNED, HEADER.android, FOLD) }

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('the tabs around the orchestrator, turned and tapped, on each system\'s rules', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-tab-frame-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/tab-frame/page.tsx', '--dev', 'true'], built, { share: true, env: { ...process.env, EXPO_OVERRIDE_METRO_CONFIG: 'test/tab-frame/metro.config.js' } })
  // A build for release would have the web's name for the system written into it, and page.tsx gives it another: hence `--dev true`.
  let pages = 0
  const seenOn = async (os, runs, slow) => {
    const page = join(built, `${os}-${++pages}.html`)
    writeFileSync(page, `<!doctype html><meta charset="utf-8"><title>${encodeURIComponent(JSON.stringify({ os, runs }))}</title><body><script src="page.js"></script>`)
    const seen = await openPage(page, { until: heard => heard.find(({ type }) => type === 'ran' || type === 'failed'), seconds: 240, slow })
    assert.ok(seen.runs, seen.why)
    return seen.runs
  }
  // On a phone so slow that the time a list is held for passes before the questions are laid out.
  const slowly = { ...BEGUN.android, steps: BEGUN.android.steps.slice(0, 3) }
  // Side by side, each in a browser of its own.
  const [android, ios, askedAndroid, askedIos, slow, turnedIos, turnedAndroid, strayedIos, strayedAndroid, held, ...placed] = await Promise.all([
    seenOn('android', [...ANDROID, RENAMES.android, TERMINALS.android, READS.android, ASKS.android]), seenOn('ios', [...IOS, RENAMES.ios, TERMINALS.ios, READS.ios, ASKS.ios]),
    seenOn('android', [QUESTIONED.android, { first: TABLET, ...TABLET_PLACES }, BEGUN.android, BEGUN.tablet, BESIDE.android]), seenOn('ios', [QUESTIONED.ios, BEGUN.ios, BESIDE.ios]), seenOn('android', [slowly], 12),
    seenOn('ios', TURNED.ios), seenOn('android', TURNED.android), seenOn('ios', [STRAYED.ios]), seenOn('android', [STRAYED.android]), seenOn('ios', HELD),
    seenOn('ios', [PLACED.ios, MOVED.ios, OPENED.ios]), seenOn('android', [PLACED.android, MOVED.android, OPENED.android]),
  ])
  for (const [os, runs] of [['android', await seenOn('android', UNTOUCHED.android)], ['ios', await seenOn('ios', UNTOUCHED.ios)]]) {
    assert.deepEqual(runs.map(run => [...run.map(seen => seen.tab)]), [['NeedsTab'], ['NeedsTab', 'NeedsTab']], `${os}: the app opens on Needs you`)
  }
  const questioned = [['android', askedAndroid], ['ios', askedIos]].flatMap(([os, all]) => [[os, QUESTIONED[os].steps, all[0]], [`${os}, docked`, BESIDE[os].steps, all.at(-1), true]])
  const starts = [['android', BEGUN.android, askedAndroid[2]], ['ios', BEGUN.ios, askedIos[1]], ['a tablet', BEGUN.tablet, askedAndroid[3], true], ['a slow phone', slowly, slow[0]]]
  questioned.push(...starts.map(([what, { steps }, run, docked]) => [`${what}, at the start`, steps, run, docked]))
  for (const [what, steps, run] of questioned) run.forEach(({ died, tab, made, said }, n) => t.diagnostic(`${what}, after ${n ? JSON.stringify(steps[n - 1]) : 'the first draw'}: ${died ?? tab}, made ${made}, ${JSON.stringify(said)}`))
  // A look taken while the list is still being put back says nothing of where it ends up (ov-2177).
  for (const [what, , run] of starts) assert.ok(run.every(({ settled }) => settled), `${what}: the page was still changing when it was looked at`)
  for (const [what, steps, run, docked] of questioned) conversation(what, steps, run, docked, what.endsWith('at the start') ? 20 : 28)
  // The oldest message is whole in view, with the padding over it.
  for (const [what, , run] of starts) {
    assert.equal(run[0].said.atEnd, false, what)
    for (const { said } of run.slice(1)) if (said) assert.ok(said.atEnd, `${what}: at the start of the conversation`)
  }
  // Docked, cards beside the Board, and lines beside Needs you: what is under the conversation did change its height.
  assert.ok(askedAndroid.at(-1)[2].said.cards > 20 && askedAndroid.at(-1)[6].said.cards === 0, 'docked: the questions change form')
  assert.ok([3, 7].every(n => askedIos.at(-1)[n].said.cards > 20), 'two columns: a list\'s questions are closed, and the conversation has them whole')
  for (const [i, os] of ['ios', 'android'].entries()) places(t, os, placed[i][0], PLACES.steps, PLACES_SEEN)
  places(t, 'a tablet', askedAndroid[1], TABLET_PLACES.steps, [[7, 'needs'], [9, 'board'], [10, 'landings'], [15, 'ticket'], [16, 'board']])
  for (const [i, os] of ['ios', 'android'].entries()) stays(t, os, placed[i][1])
  for (const [i, os] of ['ios', 'android'].entries()) opens(t, os, placed[i][2])
  for (const [os, all] of [['ios', turnedIos], ['android', turnedAndroid]]) all.forEach((run, i) => turns(t, `${os}, turned ${i}`, run, TURNED[os][i].steps))
  for (const [os, [run]] of [['ios', strayedIos], ['android', strayedAndroid]]) turns(t, `${os}, strayed`, run, STRAYED[os].steps)
  for (const run of held) {
    const { died, tab, pane, header } = run.at(-1)
    t.diagnostic(`iOS, opened in its list, then the orchestrator, then the display: ${JSON.stringify({ died, tab, pane, header })}`)
    assert.equal(died, null)
    assert.ok(pane && header.includes('Orchestrator'), 'the display opens on the orchestrator')
  }
  // Docked, the page beside the orchestrator is the tab last chosen.
  check(t, 'android', ANDROID, android, [
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'Orchestrator', 'BoardTab', 'Orchestrator'],
    ['Orchestrator', 'Orchestrator', 'NeedsTab', 'BoardTab', 'NeedsTab', 'NeedsTab', 'BoardTab', 'BoardTab'],
    ['NeedsTab', 'NeedsTab', 'BoardTab', 'BoardTab', 'BoardTab'],
    ['NeedsTab', 'NeedsTab', 'BoardTab', 'BoardTab', 'BoardTab'],
    // A ticket's link as the window turns stays on show: the turn doesn't move the app after it.
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'BoardTab'],
    ...ASKED_FOR.map(run => run.map(([tab]) => tab)),
  ], runs => {
    assert.deepEqual(runs.slice(5, 8).map(run => run.map(({ tab, page }) => [tab, page])), ASKED_FOR)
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
    ...ASKED_FOR.map(run => run.map(([tab]) => tab)),
  ], runs => {
    assert.deepEqual(runs.slice(6, 9).map(run => run.map(({ tab, page }) => [tab, page])), ASKED_FOR)
    assert.deepEqual([runs[4], runs[5]].map(run => run.at(-1).page), ['Ticket', 'Ticket'])
    // Another tab and back, then docked and undocked: the page has its words and its place.
    for (const at of [4, 6, 7, 8]) assert.deepEqual(runs[1][at].kept, ['to a page', 700], `iOS, after step ${at}`)
    // A ticket opened from the thread is over the Board, and still there after the orchestrator.
    assert.deepEqual(runs[2].map(seen => seen.page), ['', '', 'Ticket', '', 'Ticket'])
    // Its list is still beside it.
    assert.deepEqual(runs[3].at(-1).page, 'Needs,Ticket')
    // iPhone Duo's column is at the right: the list has the left, and the second column ends at the system's. A ticket takes the pane's place.
    assert.deepEqual(runs[3].map(({ pane }) => pane && [pane[0], pane[2]]), [[280, 585], [280, 585], null])
  })
  // A terminal is held only by the page on show. Behind another tab it is as the desktop had it, and anyone may type.
  for (const [os, run] of [['android', android.at(-3)], ['ios', ios.at(-3)]]) {
    const held = attached => ({ streams: 1, attached, writer: true, size: 'phone' }), free = attached => ({ streams: 0, attached, writer: false, size: 'desktop' })
    t.diagnostic(`${os}, terminal: ${JSON.stringify(run.map(({ tab, terminal }) => [tab, terminal]))}`)
    assert.deepEqual(run.map(({ died, tab, terminal }) => [died, tab, terminal]), [
      [null, 'Orchestrator', free(0)], [null, 'BoardTab', held(1)], [null, 'HomeTab', free(1)], [null, 'BoardTab', held(2)],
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
      [null, 'Orchestrator', []], [null, 'BoardTab', [opened]], [null, 'HomeTab', [opened]], [null, 'HomeTab', [opened]], [null, 'BoardTab', [opened, `${A} news`]],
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
      const docked = size.width >= 744 || twoColumns(size)
      /// What was opened has the second column.
      const open = twoColumns(size) && seen.page.endsWith('Ticket')
      assert.equal(seen.died, null, said)
      assert.equal(seen.tab, tabs[i][n], said)
      assert.equal(seen.typed, n > steps.findIndex(each => each.type && !each.into) ? 'half a thought' : '', said)
      assert.equal(seen.made, 1, said)
      // Docked, Android's bar is ours, at the side. iOS keeps the system's.
      const ours = docked && os === 'android'
      assert.deepEqual([seen.bar !== null, seen.rail !== null], [!ours, ours], said)
      // Each tab has its name, five at most, and the orchestrator's goes while it is docked.
      const names = seen.tabs.map(name => name.replace(/, \d+$/, ''))
      assert.deepEqual(names, [...docked ? [] : ['Orchestrator'], 'Home', 'Needs you', 'Board', 'Landings'], said)
      // One header at a time says where this is, and the docked pane's own.
      assert.equal(seen.header.length, docked ? 2 : 1, said)
      assert.equal(seen.header.includes('Orchestrator'), (docked && !open) || seen.tab === 'Orchestrator', said)
      if (open || (!docked && seen.tab !== 'Orchestrator')) return assert.equal(seen.box, null, said)
      // All of the box is inside the system's edges, and over none of the bar.
      const [left, , right, bottom] = seen.box
      const foot = !docked || size === DUO ? seen.bar[1] : size === FOLD ? seen.rail[1] - 4 : size.height - size.insets.bottom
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
function places(t, os, run, steps, seen) {
  const left = {}
  run.forEach(({ died, tab, made, lists }, n) => {
    const step = steps[n - 1]
    const said = `${os}, places, after ${n ? JSON.stringify(step) : 'the first draw'}: ${tab}, ${JSON.stringify(lists)}`
    t.diagnostic(said)
    assert.deepEqual([died, made], [null, 1], said)
    if (step?.list) {
      assert.notEqual(lists[step.list], run[n - 1].lists[step.list], `it scrolled: ${said}`)
      left[step.list] = lists[step.list]
    }
    for (const [name, line] of Object.entries(lists)) if (left[name]) assert.equal(line, left[name], said)
  })
  assert.deepEqual(Object.keys(left).filter(name => name !== 'thread'), ['needs', 'board', 'landings', 'ticket'])
  for (const [n, name] of seen) assert.equal(run[n].lists[name], left[name], `${os}, after step ${n}`)
}
/// Where each was seen again after it was left.
const PLACES_SEEN = [[3, 'thread'], [11, 'thread'], [12, 'needs'], [13, 'board'], [14, 'landings'], [19, 'ticket'], [20, 'board'], [21, 'thread'],
    [23, 'needs'], [24, 'board'], [25, 'ticket'], [26, 'landings'], [27, 'needs'], [29, 'landings'], [30, 'board'], [31, 'needs']]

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

/// A row that opens doesn't scroll its list, and one that grew behind another tab did so under what was read of it.
function opens(t, os, run) {
  run.forEach(({ died, made, tab, pressed, said }, n) => {
    t.diagnostic(`${os}, opened, after ${n ? JSON.stringify(OPENED[os].steps[n - 1]) : 'the first draw'}: ${tab}, ${JSON.stringify(pressed)}, ${JSON.stringify(said)}`)
    assert.deepEqual([died, made], [null, 1])
  })
  const landing = [run[3].pressed, run[4].pressed]
  assert.ok(landing[0].tall > 200 && landing[1].tall < 60, `${os}: a landing opened, and closed`)
  for (const { offset, from, titleAt } of landing) assert.deepEqual([offset, titleAt], [325, from], `${os}: a landing opens and closes where it is`)
  const need = run[7].pressed
  assert.ok(need.tall > 200 && need.offset === 600, `${os}: an item opens and the list isn't scrolled: ${JSON.stringify(need)}`)
  const [was, now] = [run[9].said.lines, run[12].said.lines]
  assert.ok(Number(was[0].split(' @ ')[1]) < HEADER[os], `${os}: a message is cut by the top of the view: ${was[0]}`)
  assert.deepEqual([now[0], /one more paragraph/.test(now[1])], [was[0], true], `${os}: a message grows at its end, and what was read of it stays`)
}

/// Every line of the conversation is where it was, whatever its questions did under it while another tab showed. An older row
/// drawn since, over them all, is no move: a line that moved is, and so is one that went (ov-2177). More than `drawn`
/// questions are there: from the start of a long conversation React Native draws only the nearest of them.
function conversation(what, steps, run, docked, drawn) {
  // Where it was scrolled to last.
  const from = steps.findLastIndex(step => step.list) + 1
  let was = run[from].said.lines
  assert.ok(was.length > 3 && was.every(line => !line.includes('Approve')), `${what}: the conversation, and no question: ${was.join('\n')}`)
  assert.notDeepEqual(was, run[0].said.lines, `${what}: it scrolled`)
  run.slice(from).forEach(({ died, made, said }, i) => {
    const n = from + i - 1
    assert.deepEqual([died, made], [null, 1], what)
    // On a phone nothing holds it while it is read: it is where they put it that it comes back to. Docked, it is held.
    if (!docked && said && steps[n].asked) was = said.lines
    const ticket = what === 'ios, docked' && steps[n].ticket
    assert.ok(ticket ? !said : said || !docked, `${what}: docked, it is on show`)
    if (said) assert.deepEqual(said.lines.slice(-was.length), was, `${what}, after ${JSON.stringify(steps[n])}`)
  })
  assert.ok(run.at(-1).said.questions > drawn, `${what}: the questions are there: ${run.at(-1).said.questions}`)
}

/// Whatever its rows wrap to, the message at the top of the view is there in each shape, and back in the first every line is where it was.
function turns(t, what, run, steps) {
  let upright = null, message = ''
  run.forEach(({ died, made, lists, said }, n) => {
    const step = steps[n - 1], after = `${what}, after ${n ? JSON.stringify(step) : 'the first draw'}: ${JSON.stringify(said?.lines.slice(0, 3))}`
    t.diagnostic(after)
    assert.deepEqual([died, made], [null, 1], after)
    if (step?.list) [upright, message] = [said.lines, lists.thread.split(',')[0]]
    if (!step?.turn) return
    assert.equal(lists.thread.split(',')[0], message, after)
    if ((step.then ?? step.turn) === steps.findLast(each => each.turn).turn) assert.deepEqual(said.lines, upright, after)
  })
}

/// A question is whole once in the window, on the page where its ticket shows, and one answer is filled, whichever
/// tickets the other tabs keep.
function questions(t, os, run) {
  const needs = { pane: [`${A} Open on Needs you`, `${B} Open on Needs you`], page: [] }
  const onA = { pane: [`${A} On the ticket`, `${B} whole`], page: [`${A} filled`] }
  const onB = { pane: [`${A} whole`, `${B} On the ticket`], page: [`${B} filled`] }
  const board = { pane: [`${A} whole`, `${B} filled`], page: [] }
  // In two columns a ticket is where the conversation was, and a list's questions are closed.
  const ask = id => ({ pane: [], page: [`${id} filled`] })
  const tabs = ['NeedsTab', 'NeedsTab', 'BoardTab', 'BoardTab', 'NeedsTab', 'BoardTab', 'BoardTab', 'NeedsTab', 'NeedsTab']
  ;(os === 'ios' ? [board, ask(A), board, ask(B), ask(A), ask(B), board, ask(A), board] : [needs, onA, board, onB, onA, onB, board, onA, needs]).forEach((asks, n) => {
    const { died, tab, asks: drawn } = run[n]
    const said = `${os}, two tickets, after ${n ? JSON.stringify(ASKS[os].steps[n - 1]) : 'the first draw'}`
    t.diagnostic(`${said}: ${JSON.stringify(drawn)}`)
    assert.deepEqual({ died, tab, asks: drawn }, { died: null, tab: tabs[n], asks }, said)
  })
}
