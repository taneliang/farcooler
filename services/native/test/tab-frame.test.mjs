// The app's window (src/wiring/shell.tsx, ov-2091) keeps the chat with the orchestrator when an
// Android phone turns, and keeps its message box out from under the system's edges
// (ov-2120). Each tab keeps its page, what is typed
// there and how far it is scrolled, with what React Native doesn't tell a hidden list (ov-2168)
// and rows arriving over the ones being read (ov-2169). The chat is over all of it (ov-2243): put up by the strip and
// away again, both sides are as they were. No device here: the
// app's own frame, tabs and chat run in Chrome, over a stand-in for the system's tabs with that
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
const twoColumns = size => [DUO, FOLD, TABLET, TABLET_TURNED].includes(size)
const page = [{ type: 'to a page', into: 'Needs' }, { scroll: 'Needs', to: 700 }]
/// The chat's link, and the ticket's, whichever shows and however the window turns.
const asksFor = (open, phone) => [
  { first: open, steps: [{ type: 'half a thought' }, { ticket: 't-1' }, { go: 'chat' }, { turn: phone }] },
  { first: phone, steps: [{ ticket: 't-1' }, { chat: true }, { type: 'half a thought' }, { turn: open }, { turn: phone }, { work: true }] },
  { first: phone, steps: [{ type: 'half a thought' }, { ticket: 't-1' }, { chat: true }, { turn: open, link: 't-2' }] },
]
const ASKED_FOR = [
  [['Orchestrator', ''], ['Orchestrator', ''], ['BoardTab', 'Board,Ticket'], ['Orchestrator', ''], ['Orchestrator', '']],
  [['Orchestrator', ''], ['BoardTab', 'Ticket'], ['Orchestrator', ''], ['Orchestrator', ''], ['Orchestrator', ''], ['Orchestrator', ''], ['BoardTab', 'Ticket']],
  [['Orchestrator', ''], ['Orchestrator', ''], ['BoardTab', 'Ticket'], ['Orchestrator', ''], ['BoardTab', 'Board,Ticket']],
]
/// A question, or a landing, opened on the phone under the chat, as the display opens: it is beside its list once the chat is away.
const HELD = ['needs', 'landings'].map(name => ({ first: IPHONE, places: true, questions: true, steps: [
  { tap: name === 'needs' ? 'bar-NeedsTab' : 'bar-LandingsTab' }, { list: name, to: 325 }, { press: name, under: 100 }, { chat: true }, { turn: DUO }, { work: true },
] }))
const ANDROID = [
  { first: PHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-BoardTab' }, { chat: true }, { turn: PHONE_TURNED }, { turn: PHONE }] },
  { first: PHONE, steps: [{ type: 'half a thought' }, { turn: PHONE_TURNED }, { tap: 'nav-Board' }, { back: true }, { back: true }, { back: true }, { chat: true }, { tap: 'nav-Board' }, { turn: PHONE }] },
  { first: TABLET, steps: [{ type: 'half a thought' }, { tap: 'nav-Board' }, { turn: TABLET_TURNED }, { turn: TABLET }] },
  { first: FOLD, steps: [{ type: 'half a thought' }, { tap: 'bar-BoardTab' }, { turn: PHONE }, { turn: FOLD }] },
  { first: PHONE, steps: [{ type: 'half a thought' }, { turn: PHONE_TURNED, link: 't-1' }, { turn: PHONE }] },
  ...asksFor(FOLD, PHONE),
]
const IOS = [
  { first: IPHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-BoardTab' }, { chat: true }, { turn: IPHONE_TURNED }, { turn: IPHONE }] },
  { first: IPHONE, steps: [{ type: 'half a thought' }, { tap: 'bar-NeedsTab' }, ...page, { tap: 'bar-BoardTab' }, { tap: 'bar-NeedsTab' }, { turn: IPHONE_TURNED }, { turn: IPHONE }] },
  { first: IPHONE, steps: [{ type: 'half a thought' }, { ticket: 't-1' }, { chat: true }, { work: true }, { tap: 'bar-BoardTab' }] },
  { first: DUO, steps: [{ type: 'half a thought' }, { ticket: 't-1' }] },
  { first: IPHONE, steps: [{ type: 'half a thought' }, { turn: IPHONE_TURNED, link: 't-1' }, { turn: IPHONE }] },
  { first: DUO, steps: [{ type: 'half a thought' }, { turn: IPHONE, link: 't-1' }] },
  ...asksFor(DUO, IPHONE),
]
/// Two tickets with a question each, one opened for its question in Needs you and one on the Board, and the chat over both.
const [A, B] = ['t-1949', 't-1940']
const asks = (first, needs, board) => ({ first, asks: true, steps: [{ need: A }, { ticket: B }, { tap: needs }, { tap: board }, { chat: true }, { work: true }] })
const ASKS = { android: asks(TABLET_TURNED, 'nav-Needs', 'nav-Board'), ios: asks(DUO, 'bar-NeedsTab', 'bar-BoardTab') }
/// A ticket kept on the Board's tab, which an agent writes on while More shows.
const READ = { asks: true, steps: [{ ticket: A }, { tap: 'bar-HomeTab' }, { news: A }, { tap: 'bar-BoardTab' }] }
const READS = { android: { first: PHONE, ...READ }, ios: { first: IPHONE, ...READ } }
/// A ticket whose agent runs, with its Terminal open: Home and back, then the chat over it and away.
const WORKED = 't-1951'
const TERMINAL = { asks: true, steps: [{ ticket: WORKED, on: 'terminal' }, { tap: 'bar-HomeTab' }, { tap: 'bar-BoardTab' }, { chat: true }, { work: true }] }
const TERMINALS = { android: { first: PHONE, ...TERMINAL }, ios: { first: IPHONE, ...TERMINAL } }
/// Its ⋯ menu, then Rename with a name typed, and a notification tapped meanwhile that opens Needs you. Back there, the
/// device turned and turned back, the sheet closed, and Rename again; then Close. Last, Rename closed by its route, as a swipe or Back closes it.
const rename = (first, turned) => ({ first, asks: true, steps: [
  { ticket: WORKED }, { tap: 'ticket-more' }, { pick: 'Rename' }, { type: 'a new name', into: 'sheet' }, { go: 'needs' }, { tap: 'bar-BoardTab' }, { turn: turned }, { turn: first },
  { tap: 'ticket-ask-dismiss' }, { tap: 'ticket-more' }, { pick: 'Rename' }, { tap: 'ticket-ask-dismiss' }, { tap: 'ticket-more' }, { pick: 'Close' }, { tap: 'ticket-ask-dismiss' },
  { tap: 'ticket-more' }, { pick: 'Rename' }, { pop: true },
] })
const RENAMES = { android: rename(PHONE, PHONE_TURNED), ios: rename(IPHONE, IPHONE_TURNED) }
/// Each of the sheets that has no menu's button under it (ov-2373): a terminal's new name, why a landing is over, and the
/// question about words left in the agent's box. With each up, a notification leads to the chat. Android's Back goes from
/// there to Workspaces (ov-2246), so the way to the page again is the workspace's row, the chat put down and its tab.
/// iOS, with no Back, puts the chat down and taps the tab.
const OVER_CHAT = (first, back) => [
  { asks: true, tab: 'Board', steps: [{ ticket: WORKED }, { tap: 'ticket-more' }, { pick: 'Rename' }, { type: 'a new name', into: 'sheet' }] },
  { places: true, tab: 'Landings', steps: [{ tap: 'bar-LandingsTab' }, { fails: true }, { click: 'Landed, Landing 0, Why it took a while' }, { click: 'More' }, { pick: 'Close Landing' }, { type: 'done by hand', into: 'sheet' }] },
  { asks: true, tab: 'Board', steps: [{ ticket: WORKED }, { boxed: 'theirs' }, { type: 'mine', into: 'ticket' }, { tap: 'ticket-send' }, { click: 'Send Theirs First' }] },
].map(({ tab, ...run }) => ({ ...run, first, steps: [...run.steps, { go: 'chat' }, ...back(tab)] }))
const OVER_CHATS = { android: OVER_CHAT(PHONE, tab => [{ back: true }, { chat: true }, { work: true }, { tap: `bar-${tab}Tab` }]), ios: OVER_CHAT(IPHONE, tab => [{ work: true }, { tap: `bar-${tab}Tab` }]) }
/// The app's own pages, each scrolled, left for another tab or the chat while agents write, and come back to (ov-2168).
const PLACES = { places: true, steps: [
  { list: 'thread', to: 1500 }, { tap: 'bar-NeedsTab' }, { chat: true }, { tap: 'bar-NeedsTab' },
  { list: 'needs', to: 900 }, { tap: 'bar-BoardTab' }, { list: 'board', to: 900 }, { tap: 'bar-LandingsTab' }, { list: 'landings', to: 900 }, { arrives: true },
  { chat: true }, { tap: 'bar-NeedsTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-LandingsTab' },
  { ticket: WORKED }, { list: 'ticket', to: 300 }, { tap: 'bar-HomeTab' }, { arrives: true }, { tap: 'bar-LandingsTab' }, { tap: 'bar-BoardTab' }, { chat: true },
  // Rows over the ones being read, on every list behind another tab, under a ticket or under the chat (ov-2169).
  { arrives: ['needs', 'board', 'landings'] }, { tap: 'bar-NeedsTab' }, { tap: 'bar-BoardTab' }, { tap: 'bar-LandingsTab' }, { tap: 'bar-BoardTab' }, { pop: true },
  // Twice in a row, as another place taken on the way would show.
  { tap: 'bar-NeedsTab' }, { arrives: ['landings', 'board'] }, { tap: 'bar-LandingsTab' }, { tap: 'bar-BoardTab' }, { chat: true }, { arrives: ['board'] }, { work: true }, { tap: 'bar-NeedsTab' },
] }
/// On a tablet, with two columns: a list, and the ticket beside it.
const TABLET_PLACES = { places: true, steps: [
  { tap: 'nav-Needs' }, { list: 'needs', to: 900 }, { tap: 'nav-Board' }, { list: 'board', to: 900 }, { tap: 'nav-Landings' }, { list: 'landings', to: 900 }, { arrives: ['needs', 'board'] },
  { tap: 'nav-Needs' }, { arrives: ['landings', 'board'] }, { tap: 'nav-Board' }, { tap: 'nav-Landings' }, { ticket: WORKED }, { list: 'ticket', to: 300 }, { tap: 'nav-Needs' }, { arrives: true }, { tap: 'nav-Landings' }, { tap: 'nav-Board' }, { chat: true }, { work: true },
] }
const PLACED = { android: { first: PHONE, ...PLACES }, ios: { first: IPHONE, ...PLACES } }
/// The conversation, scrolled up past its questions, as scripts/parts-walk.mjs does on an emulator (ov-2170). The
/// Board is what first asks for them, so 28 lines arrive as the thread is hidden, and more come while it is hidden. Two
/// come while it is read, which move it, and from then on it comes back to where they left it.
const asked = (to, away, needs) => [{ list: 'thread', to }, { tap: away }, { chat: true }, { tap: needs }, { asked: 2 }, { chat: true }, { asked: 2 }, { tap: away }, { asked: 1 }, { chat: true }]
const questioned = (first, tab) => ({ first, places: true, questions: true, steps: asked(1900, tab('Board'), tab('Needs')) })
const bar = name => `bar-${name}Tab`, rail = name => `nav-${name}`
const QUESTIONED = { android: questioned(PHONE, bar), ios: questioned(IPHONE, bar) }
/// The same over two columns.
const BESIDE = { android: questioned(TABLET_TURNED, rail), ios: questioned(DUO, bar) }
/// The conversation at its very start, where the top of the view is in the padding past its first message: 99999 is past any
/// end. The Board brings the questions, and more come while it is hidden.
const START = 99999
const begun = (first, tab) => ({ first, places: true, questions: true, start: true, steps: [{ list: 'thread', to: START }, { tap: tab('Board') }, { chat: true }, { tap: tab('Needs') }, { asked: 2 }, { chat: true }] })
const BEGUN = { android: begun(PHONE, bar), ios: begun(IPHONE, bar), tablet: begun(TABLET, rail) }
/// The Board being read, and the ticket at the top of it changes rank, then the next one there changes group. Then one that was being
/// read changes group behind another tab.
const moved = (first, under) => ({ first, places: true, steps: [{ tap: 'bar-BoardTab' }, { list: 'board', to: 900 }, { moves: 'rank', under }, { moves: 'group', under }, { tap: 'bar-NeedsTab' }, { tap: 'bar-BoardTab' }, { moves: 'rank', under }, { tap: 'bar-NeedsTab' }, { moves: 'group', under }, { tap: 'bar-BoardTab' }] })
/// How tall each system's header is there, the clock's strip included, and the chat's own under the clock.
const HEADER = { android: 88, ios: 100 }

const MOVED = { android: moved(PHONE, HEADER.android), ios: moved(IPHONE, HEADER.ios) }

/// The row that the top of the view cuts is pressed, which opens its page, and Back: a landing, then one of Needs you.
/// Then the thread, with a message cut there, and each message is written on under another tab (ov-2170).
const opened = (first, under) => ({ first, places: true, questions: true, steps: [
  { tap: 'bar-LandingsTab' }, { list: 'landings', to: 325 }, { press: 'landings', under }, { pop: true },
  { tap: 'bar-NeedsTab' }, { list: 'needs', to: 600 }, { press: 'needs', under }, { pop: true },
  { chat: true }, { list: 'thread', to: 2000, cutAt: under }, { tap: 'bar-HomeTab' }, { grows: true }, { chat: true },
] })
const OPENED = { android: opened(PHONE, HEADER.android), ios: opened(IPHONE, HEADER.ios) }

/// The conversation past its 28 questions, in the middle of a message, as the window turns, or an iPhone Duo or a foldable opens,
/// and back, twice. Then further up, where a list that was lost among the questions stayed there (ov-2176).
const turned = (first, other, under, more = []) => ({ first, places: true, questions: true, steps: [
  { tap: 'bar-BoardTab' }, { chat: true }, { list: 'thread', to: START }, ...[{ to: 2000, cutAt: under }, ...more].flatMap(at => [{ list: 'thread', ...at }, { turn: other }, { turn: first }, { turn: other }, { turn: first }]),
] })
const TURNED = {
  ios: [turned(IPHONE, IPHONE_TURNED, HEADER.ios, [{ to: 3300 }]), turned(IPHONE, DUO, HEADER.ios)],
  android: [turned(PHONE, PHONE_TURNED, HEADER.android), turned(PHONE, FOLD, HEADER.android)],
}

/// Each tab's list read in the middle of a row, as the phone is turned and turned back, and as an iPhone Duo or a foldable
/// opens, is turned, and is folded (ov-2300).
const LISTS_TURNED = ['home', 'needs', 'board', 'landings']
const listTurned = (name, first, other, open, openOther) => ({ first, places: true, steps: [
  { tap: `bar-${{ home: 'Home', needs: 'Needs', board: 'Board', landings: 'Landings' }[name]}Tab` }, { list: name, to: name === 'board' ? 962 : 912 },
  { turn: other }, { turn: first }, { turn: open }, { turn: openOther }, { turn: open }, { turn: first },
] })
const DUO_TURNED = { width: 951, height: 669, insets: { top: 0, right: 84, bottom: 21, left: 0 } }
const FOLD_TURNED = { width: 841, height: 673, insets: { top: 24, right: 0, bottom: 24, left: 0 } }
const LIST_TURNS = {
  ios: LISTS_TURNED.map(name => listTurned(name, IPHONE, IPHONE_TURNED, DUO, DUO_TURNED)),
  android: LISTS_TURNED.map(name => listTurned(name, PHONE, PHONE_TURNED, FOLD, FOLD_TURNED)),
}

/// The same, with what else can come in a turn, in each order (ov-2180): a scroll of React Native's own before the list hears of its new
/// size, while it is held and after, and another turn, or a fold, before it is still.
const strayed = (first, other, under, third) => ({ first, places: true, questions: true, steps: [
  { tap: 'bar-BoardTab' }, { chat: true }, { list: 'thread', to: START }, { list: 'thread', to: 2000, cutAt: under },
  ...[0, 100, 700].flatMap(apart => [{ turn: other, then: first, apart }, { turn: other, then: third, apart }, { turn: first }]),
  ...['early', 'held', 'late', 'twice'].flatMap(stray => [{ turn: other, stray }, { turn: first, stray }]),
  { turn: other, then: third, apart: 100, stray: 'late' }, { turn: first, stray: 'late' },
] })
const STRAYED = { ios: strayed(IPHONE, IPHONE_TURNED, HEADER.ios, DUO), android: strayed(PHONE, PHONE_TURNED, HEADER.android, FOLD) }

/// A workspace made since the runner was dialed: a notification of its question is tapped, or its question comes. Then
/// a notification of a workspace that is gone, which leads to Workspaces, with nothing beside it (ov-2246).
const NEWER = [[{ follows: 'made-since' }], [{ asks: 'made-since' }], [{ follows: 'gone' }]].flatMap(steps => [PHONE, FOLD].map(first => ({ first, places: true, dials: true, steps })))

/// With two columns, each question and landing chosen beside one that was read part-way (ov-2285): on a page of its own, of a
/// ticket, of that ticket again, and of another. The first again at the end. Then that one read, folded and opened.
const BESIDE_READ = [['needs', 'nav-Needs', 'Need', 5], ['landings', 'nav-Landings', 'Landing', 4]].map(([list, tab, title, count]) => {
  const rows = [...Array(count).keys(), 0].map(i => ({ row: `${title} ${i}`, in: list }))
  return { first: TABLET_TURNED, places: true, chosen: true, steps: [{ tap: tab }, ...rows.flatMap(row => [row, { read: 400 }]), { turn: PHONE }, { turn: TABLET_TURNED }, { ...rows[2] }, { read: 400 }, { turn: PHONE }, { turn: TABLET_TURNED }] }
})

/// The same page and ticket, turned, folded and opened as the system does what it may at a moment of its own (ov-2348): a page's first
/// size comes later than any time it is held for, as on GitHub's busy machine, and it is scrolled to its start just before. Each, then both,
/// and both where the app is longer at drawing the turned window than a scroll has to have stood.
const STRAYED_READ = ['Need 0', 'Need 2'].map(row => ({ first: TABLET_TURNED, places: true, chosen: true, steps: [{ tap: 'nav-Needs' }, { row, in: 'needs' }, { read: 400 },
  ...[{ late: 1500 }, { jumps: 0 }, { jumps: 150 }, { jumps: 0, late: 1500 }, { jumps: 150, slow: 1200, late: 2700 }].flatMap(stray => [PHONE, TABLET_TURNED, TABLET, TABLET_TURNED].map(turn => ({ turn, ...stray }))),
] }))

/// With two columns, the tab on show pressed again: its list goes to its top, and the ticket beside it stays as it is read (ov-2335).
const SAME_TAB = { first: TABLET_TURNED, places: true, steps: [{ tap: 'nav-Board' }, { ticket: WORKED }, { list: 'board', to: 900 }, { list: 'ticket', to: 300 }, { tap: 'nav-Board' }] }

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('the chat over the tabs, turned and tapped, on each system\'s rules', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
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
  const [android, ios, askedAndroid, askedIos, slow, turnedIos, turnedAndroid, strayedIos, strayedAndroid, held, newer, listsIos, listsAndroid, besideRead, strayedRead, overAndroid, overIos, ...placed] = await Promise.all([
    seenOn('android', [...ANDROID, RENAMES.android, TERMINALS.android, READS.android, ASKS.android]), seenOn('ios', [...IOS, RENAMES.ios, TERMINALS.ios, READS.ios, ASKS.ios]),
    seenOn('android', [QUESTIONED.android, { first: TABLET, ...TABLET_PLACES }, BEGUN.android, BEGUN.tablet, BESIDE.android]), seenOn('ios', [QUESTIONED.ios, BEGUN.ios, BESIDE.ios]), seenOn('android', [slowly], 12),
    seenOn('ios', TURNED.ios), seenOn('android', TURNED.android), seenOn('ios', [STRAYED.ios]), seenOn('android', [STRAYED.android]), seenOn('ios', HELD), seenOn('android', NEWER),
    seenOn('ios', LIST_TURNS.ios), seenOn('android', LIST_TURNS.android), seenOn('android', [...BESIDE_READ, SAME_TAB]), Promise.all(STRAYED_READ.map(run => seenOn('android', [run]))),
    seenOn('android', OVER_CHATS.android), seenOn('ios', OVER_CHATS.ios),
    seenOn('ios', [PLACED.ios, MOVED.ios, OPENED.ios]), seenOn('android', [PLACED.android, MOVED.android, OPENED.android]),
  ])
  const questioned = [['android', askedAndroid], ['ios', askedIos]].flatMap(([os, all]) => [[os, QUESTIONED[os].steps, all[0]], [`${os}, over two columns`, BESIDE[os].steps, all.at(-1)]])
  const starts = [['android', BEGUN.android, askedAndroid[2]], ['ios', BEGUN.ios, askedIos[1]], ['a tablet', BEGUN.tablet, askedAndroid[3]], ['a slow phone', slowly, slow[0]]]
  questioned.push(...starts.map(([what, { steps }, run]) => [`${what}, at the start`, steps, run]))
  for (const [what, steps, run] of questioned) run.forEach(({ died, tab, made, said }, n) => t.diagnostic(`${what}, after ${n ? JSON.stringify(steps[n - 1]) : 'the first draw'}: ${died ?? tab}, made ${made}, ${JSON.stringify(said)}`))
  // A look taken while the list is still being put back says nothing of where it ends up (ov-2177).
  for (const [what, , run] of starts) assert.ok(run.every(({ settled }) => settled), `${what}: the page was still changing when it was looked at`)
  for (const [what, steps, run] of questioned) conversation(what, steps, run, what.endsWith('at the start') ? 20 : 28)
  // The oldest message is whole in view, with the padding over it.
  for (const [what, , run] of starts) {
    assert.equal(run[0].said.atEnd, false, what)
    for (const { said } of run.slice(1)) if (said) assert.ok(said.atEnd, `${what}: at the start of the conversation`)
  }
  // Every question but the orchestrator's own is a line in the chat, that opens it.
  for (const [what, , run] of questioned) for (const { said } of run) assert.ok(!said?.cards, `${what}: no question is asked in the chat`)
  for (const [i, os] of ['ios', 'android'].entries()) places(t, os, placed[i][0], PLACES.steps, PLACES_SEEN)
  places(t, 'a tablet', askedAndroid[1], TABLET_PLACES.steps, [[8, 'needs'], [10, 'board'], [11, 'landings'], [17, 'ticket'], [17, 'board'], [19, 'ticket'], [19, 'board']])
  for (const [i, os] of ['ios', 'android'].entries()) stays(t, os, placed[i][1])
  for (const [i, os] of ['ios', 'android'].entries()) opens(t, os, placed[i][2])
  for (const [os, all] of [['ios', turnedIos], ['android', turnedAndroid]]) all.forEach((run, i) => turns(t, `${os}, turned ${i}`, run, TURNED[os][i].steps))
  for (const [os, [run]] of [['ios', strayedIos], ['android', strayedAndroid]]) turns(t, `${os}, strayed`, run, STRAYED[os].steps)
  for (const [os, all] of [['ios', listsIos], ['android', listsAndroid]]) all.forEach((run, i) => listTurns(t, os, LISTS_TURNED[i], run, LIST_TURNS[os][i].steps))
  const [read, pressed] = besideRead.pop().slice(-2)
  t.diagnostic(`the same tab: ${JSON.stringify([read, pressed].map(({ died, lists }) => ({ died, lists })))}`)
  assert.equal(pressed.died, null)
  assert.notEqual(pressed.lists.board, read.lists.board, 'the same tab: its list is at its top')
  assert.equal(pressed.lists.ticket, read.lists.ticket, 'the same tab: the ticket beside it is read on')
  for (const [i, run] of besideRead.entries()) startsAnew(t, BESIDE_READ[i].steps, run)
  for (const [i, [run]] of strayedRead.entries()) startsAnew(t, STRAYED_READ[i].steps, run)
  for (const [i, run] of held.entries()) {
    t.diagnostic(`iOS, opened, then the chat, then the display: ${JSON.stringify(run.map(({ died, tab, over, header, lists }) => ({ died, tab, over, header, lists })))}`)
    assert.deepEqual(run.slice(-3).map(({ died, tab }) => [died, tab]), [[null, 'Orchestrator'], [null, 'Orchestrator'], [null, i ? 'LandingsTab' : 'NeedsTab']], 'the chat stays up as the display opens')
    assert.equal(run.at(-1).header.length, 2, 'and under it is the list, with what was opened beside it')
  }
  for (const [i, run] of newer.entries()) {
    const [{ died, tab, at, spaces, open }, { steps }] = [run.at(-1), NEWER[i]], both = ['w', 'made-since'], opened = 'follows' in steps[0] && i < 2
    t.diagnostic(`${JSON.stringify(steps)}: ${JSON.stringify({ died, tab, at, spaces, open })}`)
    assert.deepEqual(run[0].spaces, ['w'], 'as it was dialed')
    assert.deepEqual([died, spaces, tab, at, open?.id ?? null], opened ? [null, both, 'NeedsTab', 'made-since', 'n-made'] : 'follows' in steps[0] ? [null, both, run.at(-1).tab, null, null] : [null, both, 'Orchestrator', 'w', null])
  }
  check(t, 'android', ANDROID, android, [
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'Orchestrator', 'Orchestrator', 'Orchestrator'],
    ['Orchestrator', 'Orchestrator', 'Orchestrator', 'BoardTab', 'Orchestrator', '', '', 'Orchestrator', 'BoardTab', 'BoardTab'],
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'BoardTab', 'BoardTab'],
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'BoardTab', 'BoardTab'],
    // A ticket's link as the window turns stays on show: the turn doesn't move the app after it.
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'BoardTab'],
    ...ASKED_FOR.map(run => run.map(([tab]) => tab)),
  ], runs => {
    assert.deepEqual(runs.slice(5, 8).map(run => run.map(({ tab, page }) => [tab, page])), ASKED_FOR)
    assert.deepEqual(runs[4].map(seen => seen.page), ['', '', 'Ticket', 'Ticket'])
    // Android's Back: from the list to the chat, from that to Workspaces (ov-2246), and from there out of the app.
    assert.deepEqual(runs[1].map(seen => seen.left), [0, 0, 0, 0, 0, 0, 1, 1, 1, 1])
  })
  check(t, 'ios', IOS, ios, [
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'Orchestrator', 'Orchestrator', 'Orchestrator'],
    ['Orchestrator', 'Orchestrator', 'NeedsTab', 'NeedsTab', 'NeedsTab', 'BoardTab', 'NeedsTab', 'NeedsTab', 'NeedsTab'],
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'Orchestrator', 'BoardTab', 'BoardTab'],
    ['Orchestrator', 'Orchestrator', 'BoardTab'],
    // The link again, as the window turns.
    ['Orchestrator', 'Orchestrator', 'BoardTab', 'BoardTab'],
    ['Orchestrator', 'Orchestrator', 'BoardTab'],
    ...ASKED_FOR.map(run => run.map(([tab]) => tab)),
  ], runs => {
    assert.deepEqual(runs.slice(6, 9).map(run => run.map(({ tab, page }) => [tab, page])), ASKED_FOR)
    assert.deepEqual([runs[4], runs[5]].map(run => run.at(-1).page), ['Ticket', 'Ticket'])
    // Another tab and back, then turned and turned back: the page has its words and its place.
    for (const at of [4, 6, 7, 8]) assert.deepEqual(runs[1][at].kept, ['to a page', 700], `iOS, after step ${at}`)
    // A ticket opened from the thread is over the Board, and still there under the chat. Its tab again closes it, as iOS's bar does.
    assert.deepEqual(runs[2].map(seen => seen.page), ['', '', 'Ticket', '', 'Ticket', 'Board'])
    // Its list is beside it.
    assert.deepEqual(runs[3].at(-1).page, 'Board,Ticket')
    // The chat is as wide as is comfortable to read, or as the Duo leaves it beside its column.
    assert.deepEqual([runs[3][0].pane[0], runs[3][0].pane[2]], [0, 585])
  })
  // A terminal is held only by the page on show. Behind another tab it is as the desktop had it, and anyone may type.
  for (const [os, run] of [['android', android.at(-3)], ['ios', ios.at(-3)]]) {
    const held = attached => ({ streams: 1, attached, writer: true, size: 'phone' }), free = attached => ({ streams: 0, attached, writer: false, size: 'desktop' })
    t.diagnostic(`${os}, terminal: ${JSON.stringify(run.map(({ tab, terminal }) => [tab, terminal]))}`)
    assert.deepEqual(run.map(({ died, tab, terminal }) => [died, tab, terminal]), [
      [null, 'Orchestrator', free(0)], [null, 'BoardTab', held(1)], [null, 'HomeTab', free(1)], [null, 'BoardTab', held(2)],
      // The chat over it lets go of it too.
      [null, 'Orchestrator', free(2)], [null, 'BoardTab', held(3)],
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
  // No sheet is over the chat or Workspaces, and back on its page each is there with what was typed in it (ov-2373).
  const got = {}, want = {}
  for (const [os, all] of [['android', overAndroid], ['ios', overIos]]) all.forEach((run, i) => {
    const said = ['field: a new name', 'field: done by hand', 'question'][i], after = OVER_CHATS[os][i].steps.findIndex(step => step.go) + 1
    const seen = run.map(({ died, tab, sheets }) => [died, tab, ...sheets])
    t.diagnostic(`${os}, over the chat, ${said}: ${JSON.stringify(seen)}`)
    const [up, ...over] = run.slice(after - 1), back = over.pop()
    got[`${os}: ${said}`] = { up: up.sheets, over: over.map(({ sheets }) => sheets), back: back.sheets, died: back.died, chat: over[0].tab }
    want[`${os}: ${said}`] = { up: [said], over: over.map(() => []), back: [said], died: null, chat: 'Orchestrator' }
  })
  assert.deepEqual(got, want)
})

function check(t, os, all, runs, tabs, then) {
  all.forEach(({ first, steps }, i) => {
    let size = first
    runs[i].forEach((seen, n) => {
      const step = steps[n - 1]
      if (step?.turn) size = step.turn
      const said = `${os} run ${i}, after ${n ? JSON.stringify(step) : 'the first draw'}: ${JSON.stringify(seen)}`
      t.diagnostic(said)
      const chat = seen.tab === 'Orchestrator', open = twoColumns(size) && seen.page.endsWith('Ticket')
      assert.equal(seen.died, null, said)
      assert.equal(seen.tab, tabs[i][n], said)
      if (chat) assert.equal(seen.typed, n > steps.findIndex(each => each.type && !each.into) ? 'half a thought' : '', said)
      assert.equal(seen.made, 1, said)
      // Workspaces is over all of it, with its own title.
      if (!seen.tab) return assert.deepEqual([seen.header, seen.strip, seen.bar, seen.rail, seen.box], [['Workspaces'], null, null, null, null], said)
      if (!chat) {
        // Android's bar is ours where it is at the side. iOS keeps the system's. The chat is over it, and never on it.
        const ours = os === 'android' && size !== PHONE && size !== FOLD
        assert.deepEqual([seen.bar !== null, seen.rail !== null], [!ours, ours], said)
        assert.deepEqual(seen.tabs.map(name => name.replace(/, \d+$/, '')), ['Needs you', 'Board', 'Landings', 'Home'], said)
        // One header for each column that has a page, and none says it is the chat's.
        assert.equal(seen.header.length, open ? 2 : 1, said)
        assert.ok(!seen.header.includes('farcooler'), said)
        assert.deepEqual([seen.box, seen.pane], [null, null], said)
        // The strip is whole, over the bar and inside the system's edges.
        const [left, top, right, bottom] = seen.strip
        assert.ok(left >= size.insets.left && right <= size.width - size.insets.right && bottom - top >= 44 && bottom <= (ours ? size.height - size.insets.bottom : seen.bar[1]), said)
        return
      }
      // The chat is called what its workspace is (ov-2246).
      assert.deepEqual([seen.header, seen.strip, seen.bar, seen.rail], [['farcooler'], null, null, null], said)
      // All of the box is inside the system's edges. The thread runs from the window's top, behind the header, to behind the box (ov-2255).
      const [left, , right, bottom] = seen.box, foot = size.height - size.insets.bottom
      assert.ok(left >= size.insets.left && right <= size.width - size.insets.right && right - left <= 672, said)
      assert.ok(bottom <= foot && bottom >= foot - 16, said)
      assert.ok(seen.thread.lines > 0, said)
      assert.equal(seen.thread.box[1], 0, said)
      assert.ok(seen.thread.box[3] >= seen.box[3] && seen.thread.box[3] <= size.height + 1, said)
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
const PLACES_SEEN = [[3, 'thread'], [11, 'thread'], [12, 'needs'], [13, 'board'], [14, 'landings'], [19, 'landings'], [20, 'ticket'], [21, 'thread'],
  [23, 'needs'], [24, 'ticket'], [25, 'landings'], [27, 'board'], [28, 'needs'], [30, 'landings'], [31, 'board'], [32, 'thread'], [34, 'board'], [35, 'needs']]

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

/// A row that opens doesn't scroll its list, and one that grew under another tab did so under what was read of it.
function opens(t, os, run) {
  run.forEach(({ died, made, tab, pressed, said }, n) => {
    t.diagnostic(`${os}, opened, after ${n ? JSON.stringify(OPENED[os].steps[n - 1]) : 'the first draw'}: ${tab}, ${JSON.stringify(pressed)}, ${JSON.stringify(said)}`)
    assert.deepEqual([died, made], [null, 1])
  })
  for (const [n, at] of [[4, 325], [8, 600]]) {
    assert.equal(run[n - 1].pressed, null, `${os}: its page is over the list`)
    const { offset, from, titleAt } = run[n].pressed
    assert.deepEqual([offset, titleAt], [at, from], `${os}: the list is where it was, after ${n}`)
  }
  // The list runs behind the head (ov-2255): the top of what is read is the head's foot, and the last line to start over that is cut by it.
  const [was, now] = [run[10].said.lines, run[13].said.lines]
  const cut = was.findLast(line => Number(line.split(' @ ')[1]) < HEADER[os])
  assert.ok(cut, `${os}: a message is cut by the head: ${was.slice(0, 4)}`)
  const at = now.indexOf(cut)
  assert.deepEqual([at >= 0, /one more paragraph/.test(now[at + 1])], [true, true], `${os}: a message grows at its end, and what was read of it stays: ${cut} in ${now.slice(0, 6)}`)
}

/// Every line of the conversation is where it was, whatever its questions did under it while another tab showed. An older row
/// drawn since, over them all, is no move: a line that moved is, and so is one that went (ov-2177). More than `drawn`
/// questions are there: from the start of a long conversation React Native draws only the nearest of them.
function conversation(what, steps, run, drawn) {
  // Where it was scrolled to last.
  const from = steps.findLastIndex(step => step.list) + 1
  let was = run[from].said.lines
  assert.ok(was.length > 3 && was.every(line => !line.includes('Approve')), `${what}: the conversation, and no question: ${was.join('\n')}`)
  assert.notDeepEqual(was, run[0].said.lines, `${what}: it scrolled`)
  run.slice(from).forEach(({ died, made, said }, i) => {
    const n = from + i - 1
    assert.deepEqual([died, made], [null, 1], what)
    // Nothing holds it while it is read: it is where they put it that it comes back to.
    if (said && steps[n].asked) was = said.lines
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

/// The row at the top of a tab's list, under the header, is there in each shape, as far through; and back in the first, the list is where it was.
function listTurns(t, os, name, run, steps) {
  const read = run[2].held[name]
  assert.match(read.row, /\d/, `${os}, ${name}: a row is read`)
  assert.ok(read.at > 500, `${os}, ${name}: it scrolled to ${read.at}`)
  run.slice(3).forEach(({ died, held }, i) => {
    const said = `${os}, ${name}, after ${JSON.stringify(steps[i + 2])}: ${JSON.stringify(held[name])}, was ${JSON.stringify(read)}`
    t.diagnostic(said)
    assert.equal(died, null, said)
    assert.equal(held[name]?.row, read.row, said)
    assert.ok(Math.abs(held[name].through - read.through) <= 0.05, said)
    if (held[name].width === read.width) assert.ok(Math.abs(held[name].at - read.at) <= 1, said)
  })
  assert.ok(new Set(run.slice(2).map(({ held }) => held[name].width)).size > 1, `${os}, ${name}: its width changed`)
}

/// A question is whole on its ticket's page, once and with its one answer filled, whether the ticket was opened for it or
/// not, and in the chat it is a line.
function questions(t, os, run) {
  const chat = { pane: [`${A} On the ticket`, `${B} On the ticket`], page: [] }, ask = id => ({ pane: [], page: [`${id} filled`] })
  const tabs = ['Orchestrator', 'NeedsTab', 'BoardTab', 'NeedsTab', 'BoardTab', 'Orchestrator', 'BoardTab']
  ;[chat, ask(A), ask(B), ask(A), ask(B), chat, ask(B)].forEach((asks, n) => {
    const { died, tab, asks: drawn } = run[n]
    const said = `${os}, two tickets, after ${n ? JSON.stringify(ASKS[os].steps[n - 1]) : 'the first draw'}`
    t.diagnostic(`${said}: ${JSON.stringify(drawn)}`)
    assert.deepEqual({ died, tab, asks: drawn }, { died: null, tab: tabs[n], asks }, said)
  })
}

/// What is chosen beside the list is at its start, however far the one before it was read. The same one folded and opened is
/// still read from the same words, and back at its first width within a line of the same place.
function startsAnew(t, steps, run) {
  let was = null, read = 0
  run.slice(1).forEach(({ died, opened }, i) => {
    const step = steps[i], said = `two columns, after ${JSON.stringify(step)}: ${JSON.stringify(opened)}, was ${JSON.stringify(was)}`
    t.diagnostic(said)
    assert.equal(died, null, said)
    if (step.row) assert.equal(opened.at, 0, said)
    if (step.read) assert.equal(opened.at, read = step.read, said)
    if (step.turn) assert.ok(opened.page === was.page && (step.turn === PHONE ? opened.at > 200 : Math.abs(opened.at - read) < 20), said)
    was = opened
  })
}
