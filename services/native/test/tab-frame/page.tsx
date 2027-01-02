/// The app's own frame, tabs and places (src/wiring/shell.tsx, tabs.tsx, place.ts)
/// in a browser, for tab-frame.test.mjs (ov-2120, ov-2091): turned, with the
/// tabs tapped and the chat put up and away (ov-2243), at the sizes and system edges it is given. The system's bar is a
/// stand-in with Android's or iOS's rules (system-tabs.tsx), and the pages are
/// plain ones to scroll and type in. A run that `asks` has two tickets with a
/// question each, on the app's own ticket pages, and a ticket's Terminal is the
/// app's own too, over a stand-in runner (embedded.tsx). A run of `places` has the app's own Home, Needs you, Board and
/// Landings, with rows enough to scroll, and one of `questions` has 28 questions there and in the thread. The rest is the app's.

import { back, layout as sizes, os, runs } from './platform'

import { HeaderHeightContext } from '@react-navigation/elements'
import { DefaultTheme } from '@react-navigation/native'
import { Component, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ScrollView, Text, TextInput, View } from 'react-native'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { initialState } from '@farcooler/glacier-core/store/store'
import { chatRows } from '@farcooler/glacier-core/select/chats'
import { GlacierContext, useTopic } from '@farcooler/glacier-core/select/hooks'
import { appLayoutOf, edgesOf, type Insets } from '@farcooler/glacier-core/select/layout'
import { ORCHESTRATOR, orchestratorThread, WORKSPACE } from '../../src/fixture'
import { readRules } from '../../src/core/terminal-rules'
import { BUILDER, ticketPages } from '../../src/fixture-ticket'
import { nativeGlacier } from '../../src/glacier'
import type { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { fixtureRunner } from '../../src/runner'
import { connectRunner } from '../../src/runner/link'
import type { RunnerSource } from '../../src/runner/source'
import { conversationOf } from '../../src/wiring/chat'
import { usePlace } from '../../src/wiring/place'
import { useWorkspace } from '../../src/wiring/workspace'
import { boardScreen, useBoardTabs } from '../../src/wiring/screens/board'
import { homeScreen } from '../../src/wiring/screens/home'
import { landingScreen, landingsScreen } from '../../src/wiring/screens/landings'
import { needScreen, needsScreen, useNeedsClock } from '../../src/wiring/screens/needs'
import { sheetScreen } from '../../src/wiring/screens/sheet'
import { ticketScreen } from '../../src/wiring/screens/ticket'
import { Shell, type PageLayout } from '../../src/wiring/shell'
import { Stack, type Screens, type Wired } from '../../src/wiring/stack'
import type { TabPages } from '../../src/wiring/tabs'
import { plain } from '../plain-words'
import { terminalRunner } from './embedded'

interface Size { width: number; height: number; insets: Insets }
/// `link`: a ticket opened before anything the turn put off has run, as a link opens one.
/// `cutAt`: from there the thread goes on until its first long message in view is cut at this height, however tall the questions under it are.
/// `stray`: what React Native does by itself in a turn, at a moment of its choosing (ov-2180, `strays`). `then`: turned on to another
/// size `apart` ms later, before the list is still.
/// `row`: the row with that title is chosen, in Needs you or Landings. `read`: what is open is scrolled there.
/// `late`: no size is heard for so many ms from the turn. `jumps`: the system scrolls what is open to its start so many ms before the turn.
/// `slow`: the app is so many ms at drawing the turned window, in one go.
/// `asks`: a question comes from a workspace made since the runner was dialed. `follows`: a notification of one there is tapped.
/// `fails`: a landing failed, with repairs in its ⋯. `boxed`: words are left in the agent's box, and a message to it is refused.
/// `click`: the thing with that name to a screen reader is pressed.
type Step = { fails: true } | { boxed: string } | { click: string } | { asks: string } | { follows: string } | { turn: Size; link?: string; stray?: Stray; then?: Size; apart?: number; late?: number; jumps?: number; slow?: number } | { pop: true } | { tap: string } | { type: string; into?: string } | { scroll: string; to: number } | { ticket: string; on?: 'terminal' } | { need: string } | { chat: true } | { work: true } | { pick: string } | { go: 'chat' | 'needs' } | { back: true } | { news: string } | { list: ListName; to: number; cutAt?: number } | { arrives: true | ListName[] } | { asked: number } | { moves: 'rank' | 'group'; under: number } | { press: 'needs' | 'landings'; under: number } | { grows: true } | { row: string; in: 'needs' | 'landings' } | { read: number }

/// A scroll that nobody made, to the list's start. `early`: with the size the list had, once its rows have the new one. `held`: while the
/// list is held. `late`: once it has been let go, which is what an iPhone's list was lost by. `twice`: that, and again a moment later.
type Stray = 'early' | 'held' | 'late' | 'twice'

const words = { screens: { home: 'Home', needs: 'Needs you', board: 'Board', landings: 'Landings', plan: 'Plan' }, switchWorkspace: '', tabBar: 'Tabs', page: 'Page', pane: 'Orchestrator', orchestrator: 'Orchestrator' }
const nothing = (): void => {}

/// Each list of a run of `places`, by what it is on the page.
const LISTS = { thread: '[data-testid="pane-thread"]', needs: '[aria-label="Items"]', board: '[data-testid="board-list"]', landings: '[data-testid="landings-list"]', home: '[data-testid="home-list"]', ticket: '[data-testid="ticket-activity"]' }
type ListName = keyof typeof LISTS
const many = <T,>(make: (i: number) => T): T[] => Array.from({ length: 60 }, (_, i) => make(i))
const need = (i: number): object => ({
  id: `n${i}`, v: 1, runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: i, key: `ov-${i}`, title: `Need ${i}`, about: 'Decision', body: `Need ${i}`, since: 1, workspace: WORKSPACE, text: `Need ${i}`,
  counted: true, glyph: 'ask', answers: [],
})
const boardTicket = (i: number): object => ({ id: `b${i}`, v: 1, key: `ov-${i}`, title: `Ticket ${i}`, group: 'todo', since: 1, rank: i, workspace: WORKSPACE, glyph: 'todo', detail: 'To Do' })
const landing = (i: number): object => ({ id: `l${i}`, v: 1, workspace: WORKSPACE, group: 'day', groupTitle: 'Today', groupOrder: 1, rank: i, glyph: 'done', detail: 'Landed', key: `ov-${i}`, title: `Landing ${i}`, since: 1, note: 'Why it took a while',
  commits: [0, 1, 2].map(n => ({ task: `t-${i}-${n}`, key: `ov-${i}${n}`, title: `Commit ${n}`, sha: 'abc1234' })) })
/// Agents at work, with something to say that takes more lines in a narrow window.
const agent = (i: number): object => ({ id: `a${i}`, v: 1, terminal: `at-${i}`, label: `Agent ${i}`, glyph: 'run', rank: i + 1, workspace: WORKSPACE, doing: 'Building, and reading what the last run of the tests said of it' })
const PLACES = {
  needs: JSON.stringify({ changes: { need: { put: many(need) } } }),
  board: JSON.stringify({ changes: { group: { put: [{ id: 'todo', v: 1, title: 'To Do', tab: 'active', tabTitle: 'Active', order: 0 }, { id: 'doing', v: 1, title: 'Doing', tab: 'active', tabTitle: 'Active', order: 1 }] }, ticket: { put: many(boardTicket) } } }),
  landings: JSON.stringify({ changes: { landingRow: { put: many(landing) } } }),
}
/// The orchestrator's thread, each of the person's messages with its number: the fixture says the same four over and over, so
/// a thread that moved by just those would look as if it hadn't (ov-2177).
const TURNS = (orchestratorThread() as { id: string; kind: string; text: string }[]).filter(({ kind }) => kind === 'turn').map((row, i) => ({ ...row, v: 2, text: `${row.text} ${i + 1}` }))
/// Questions with an answer each, which the orchestrator's thread draws at its foot as cards, the newest last. As in the
/// app, nothing on a phone has asked for them until the Board or Needs you does (ov-2170).
const question = (i: number): object => ({
  ...need(i), since: i + 1, who: `ov-${i}`, text: `Approve the draft for ticket ${i}?`, detail: 'The orchestrator drafted this ticket from the plan. Approve to put it in To Do.',
  answers: [{ id: 'yes', title: 'Approve', marked: true, press: { how: 'decide', task: `t-${i}`, body: 'Approve' } }],
})
/// Questions and landings too long for their page (ov-2285): two of each on a page of their own, then two questions of one
/// ticket and one of another, and a landing of each of those tickets.
const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of what it says`).join('\n\n')
const CHOSEN = {
  ...PLACES,
  needs: JSON.stringify({ changes: { need: { put: [null, null, 't-1949', 't-1949', 't-1940'].map((task, i) => ({ ...question(i), body: LONG, ...(task && { task, ticket: task }) })) } } }),
  landings: JSON.stringify({ changes: { landingRow: { put: [null, null, 't-1949', 't-1940'].map((task, i) => {
    const row = landing(i) as { commits: object[] }
    return { ...row, note: LONG, ...(task && { commits: [{ ...row.commits[0], task }] }) }
  }) } } }),
}
const QUESTIONS = 28
const ASKING = { ...PLACES, needs: JSON.stringify({ changes: { need: { put: many(question).slice(0, QUESTIONS) } } }) }
/// More of them, each with a height of its own.
let asked = QUESTIONS
const ask = (count: number): void => runner.push({ kind: 'needs' }, { need: { put: Array.from({ length: count }, () => question(asked++)) } } as Changes)

/// What agents write while another tab shows: a line on each list, at its start, where it would push the others.
const arrive = (): void => {
  runner.push({ kind: 'thread', terminal: ORCHESTRATOR }, { row: { put: [{ id: 'late', v: 1, thread: ORCHESTRATOR, ord: 999, kind: 'prose', text: 'Written meanwhile, on a line that is long enough to wrap to a second one on a phone.' }] } } as Changes)
  runner.push({ kind: 'thread', terminal: BUILDER }, { row: { put: [{ id: 'late-b', v: 1, thread: BUILDER, ord: 9999, kind: 'prose', text: 'Written meanwhile' }] } } as Changes)
  runner.push({ kind: 'board', workspace: WORKSPACE }, { ticket: { put: [{ id: 'b0', v: 2, key: 'ov-0', title: 'Renamed meanwhile', group: 'todo', since: 1, rank: 0, workspace: WORKSPACE, glyph: 'run', detail: 'Running' }] } } as Changes)
}
/// Two new rows over each of these lists' others, which push them down by a height of their own.
let arrived = 0
const above = (names: ListName[]): void => {
  const ranks = [--arrived, --arrived]
  if (names.includes('needs')) runner.push({ kind: 'needs' }, { need: { put: ranks.map(need) } } as Changes)
  if (names.includes('board')) runner.push({ kind: 'board', workspace: WORKSPACE }, { ticket: { put: ranks.map(boardTicket) } } as Changes)
  if (names.includes('landings')) runner.push({ kind: 'landings', workspace: WORKSPACE }, { landingRow: { put: ranks.map(landing) } } as Changes)
}

/// The ticket being read goes to the end of its group, or to the group after it (ov-2170).
const move = (i: number, to: 'rank' | 'group'): void =>
  runner.push({ kind: 'board', workspace: WORKSPACE }, { ticket: { put: [{ ...boardTicket(i), v: 2, ...(to === 'rank' ? { rank: 100 + i } : { group: 'doing' }) }] } } as Changes)

/// What the orchestrator wrote grows at its end, every message of it, the one at the top of the view too.
const grow = (): void => {
  const wrote = (orchestratorThread() as { kind: string; text: string }[]).filter(({ kind }) => kind === 'prose')
  runner.push({ kind: 'thread', terminal: ORCHESTRATOR }, { row: { put: wrote.map(row => ({ ...row, v: 2, text: `${row.text}\n\nAnd one more paragraph.\n\nAnd another.` })) } } as Changes)
}

const thread = { quiet: { one: '{what}, {time}', many: '{n} {what}, {time}', mixed: 'updates' }, openOnNeeds: 'Open on Needs you', openOnTicket: 'On the ticket', reply: 'Reply', thread: 'Thread', composer: 'Message the orchestrator', send: 'Send', stop: 'Stop', attach: 'Attach files', attachFrom: { photos: 'Photos', camera: 'Camera', files: 'Files' }, refused: {}, firstRun: { asks: [] }, over: { first: 'Send Theirs First', aside: 'Set Aside', askFirst: 'Send what is in the box first?', askAside: 'Set aside what is in the box?', askHidden: 'Set it aside?', yesFirst: 'Send Both', yesAside: 'Set Aside and Send', cancel: 'Cancel' } } as never

const ticketWords = {
  tabs: 'Ticket', activity: 'Activity', stop: 'Stop', stopTip: 'Stop', loading: 'Loading', empty: '', message: '', note: 'Note on {key}', send: 'Send', notSent: '', retry: '', notAdded: '', output: '', refused: {},
  terminal: { none: '', unread: '', unsent: '', bar: '', typing: '' }, copied: '', menu: { worktree: '', files: 'Files', rename: 'Rename', close: 'Close', copy: '' }, dialog: { cancel: 'Cancel', dismiss: 'Close' }, rename: { title: 'Rename Terminal', save: 'Rename', label: 'Name' }, close: { title: 'Close Terminal', save: 'Close' }, done: 'Done', open: 'Open',
}
const rules = readRules({ inputChange: () => '{"changed":false,"flush":false,"discard":false}', keyAction: () => 'send' } as never, name => name)
const loaded = { words: { ...words, thread, chats: { title: 'Workspaces', label: 'Your workspaces', opening: '', empty: '', none: '', pin: '', unpin: '', pinned: '', read: '', markRead: '', unread: '', back: 'Workspaces', full: 'Full screen', nothing: '', yesterday: '', elsewhere: { one: '', many: '' } }, homePage: { label: 'Home', atWork: 'At work', idle: '', reading: '' }, needs: { refused: '', title: 'Needs you', label: 'Items', ages: { now: '', m: '', h: '', d: '' } } }, boardWords: { label: 'Tickets', tabs: 'Board', loading: '', emptyTitle: {}, empty: {} }, landingsWords: { label: 'Landings', menu: 'More', cancel: 'Cancel', keep: 'Keep', retry: 'Retry', retryHint: '', unconfirmed: '' }, ticketWords, rules } as unknown as Wired['loaded']

/// Two of the stand-in runner's tickets, each with a question that has a marked answer.
const ASKS = ['t-1949', 't-1940']
const asking = JSON.stringify({ changes: { need: { put: ASKS.map((task, i) => ({
  id: `n-${task}`, v: 1, kind: 'decision', runner: '', rank: i, key: task, title: 'Which way?', about: 'Decision', body: 'Which way?', ticket: task, task, ticketTitle: task,
  since: i + 1, workspace: WORKSPACE, who: task, text: 'Which way?', counted: true, glyph: 'ask',
  answers: ['Yes', 'No'].map(title => ({ id: title, title, primary: title === 'Yes', marked: title === 'Yes', press: { how: 'decide', task, body: title } })),
})) } } })

/// The runner's clock when an agent writes on a ticket that is open (`news`).
const NEWS = 4_000_000_000_000

/// A page to type in and scroll, by its name.
const page = (name: keyof Screens): ReactNode => (
  <Stack.Screen name={name as 'Needs'} options={{ title: name }}>
    {() => (
      <View testID={`page-${name}`} style={{ flex: 1 }}>
        <TextInput testID={`type-${name}`} />
        <ScrollView testID={`scroll-${name}`} style={{ height: 200, flexGrow: 0 }}><View style={{ height: 3000 }}><Text>{name}</Text></View></ScrollView>
      </View>
    )}
  </Stack.Screen>
)
const pagesWith = (ticket: ReactNode): TabPages => ({ HomeTab: page('Home'), NeedsTab: <>{page('Needs')}{ticket}</>, BoardTab: <>{page('Board')}{ticket}</>, LandingsTab: <>{page('Landings')}{ticket}</> })

/// The questions, read whatever page is up, as the app does for its notifications (notices/Watch.tsx).
function Asked(): null {
  useTopic({ kind: 'needs' })
  return null
}

let made = 0
/// Counts each time the pane is made: once, or it lost its place.
function Once({ children }: { children: ReactNode }): ReactNode {
  useEffect(() => { made++ }, [])
  return children
}

let turn: (size: Size) => void = nothing
/// How long the next drawing of the window takes, in ms.
let slow = 0
let runner: ReturnType<typeof fixtureRunner>
let embedded: ReturnType<typeof terminalRunner>
let at: ReturnType<typeof usePlace>
/// The stand-in runner, its thread numbered.
const numbered = (made: ReturnType<typeof fixtureRunner>): typeof made => {
  made.push({ kind: 'thread', terminal: ORCHESTRATOR }, { row: { put: TURNS } } as Changes)
  made.push({ kind: 'agents', workspace: WORKSPACE }, { agent: { put: many(agent) } } as Changes)
  return made
}
/// How much of a page's list iOS's header is over, by the page's name, as the page itself is told it.
const headers: Record<string, number> = {}
function Headed({ name, children }: { name: string; children: ReactNode }): ReactNode {
  const height = useContext(HeaderHeightContext) ?? 0
  useEffect(() => { headers[name] = height }, [name, height])
  return children
}
const headed: PageLayout = ({ route, children }) => <Headed name={route.name}>{children}</Headed>
/// A connection to a runner that had one workspace when it was dialed, and has made another since.
const dialed = (): RunnerSource => connectRunner({
  core: { call: async call => call === 'linkSpaces' ? JSON.stringify([{ id: WORKSPACE }, { id: MADE }]) : 'null' }, connect: nothing, after: () => nothing,
  dial: async () => ({ link: 1, workspaces: [{ id: WORKSPACE }] }),
}) as unknown as RunnerSource
const MADE = 'made-since'

/// The workspaces that the connection names.
const useListed = (source: RunnerSource | null): readonly string[] => {
  const named = useSyncExternalStore(source?.onStatus ?? (() => nothing), () => source?.workspaces.map(({ id }) => id).join(' ') ?? WORKSPACE)
  return useMemo(() => named.split(' ').filter(Boolean), [named])
}
/// One workspace, whose chat has the whole display: Workspaces beside it is the walk's (scripts/nav-walk.mjs).
const KEPT = { full: true, spaces: {} }, SPACES = { rows: chatRows(initialState(), [{ id: WORKSPACE, label: 'farcooler' }], []), pin: nothing, read: nothing }
function Window({ first, asks, places, questions, dials, chosen }: { first: Size; asks: boolean; places: boolean; questions: boolean; dials: boolean; chosen: boolean }): ReactNode {
  // One for each run: what is typed is in its store.
  const [glacier] = useState(() => (embedded = terminalRunner(), nativeGlacier(runner = numbered(fixtureRunner(chosen ? CHOSEN : questions ? ASKING : places ? PLACES : { needs: asks ? asking : '{}', board: '{}', landings: '{}' })))))
  const [{ width, height, insets }, setSize] = useState(first)
  turn = setSize
  for (const end = performance.now() + slow; performance.now() < end;);
  slow = 0
  const layout = appLayoutOf(width, height, insets)
  const columns = layout.list !== undefined
  const [source] = useState(() => dials ? dialed() : null)
  const place = usePlace({ source, glacier, workspace: useWorkspace(source), listed: useListed(source), kept: KEPT, columns, first: 'chat' })
  at = place
  // What useFrame says, for a window that isn't the browser's.
  const frame = { width, height, insets, fold: null, beside: null, fits: false, onBeside() {}, onNav() {}, layout, columns, edges: os === 'ios' ? { left: 0, right: 0, bottom: 0 } : edgesOf(layout, insets), narrow: true }
  const boardTabs = useBoardTabs({})
  const clock = useNeedsClock(glacier)
  const app = { loaded, address: null, runner: { phone: null }, connection: { at: null, source: null }, pages: embedded.pages, workspace: place.workspace, spaces: SPACES, frame, place, clock, boardTabs } as unknown as Wired
  // Each tab's ticket page, and the sheet over it, as App.tsx has them.
  const asked = <>{ticketScreen(app)}{sheetScreen(app)}</>
  return (
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width, height }}><SafeAreaInsetsContext.Provider value={insets}><GlacierContext.Provider value={glacier}>
      {asks && <Asked />}
      <View testID="window" style={{ position: 'absolute', top: 0, left: 0, width, height }}>
        <Shell app={app} colors={DefaultTheme} pageLayout={headed} pages={places ? {
          HomeTab: homeScreen(app), NeedsTab: <>{needsScreen(app)}{needScreen(app)}{asked}</>, BoardTab: <>{boardScreen(app)}{asked}</>, LandingsTab: <>{landingsScreen(app)}{landingScreen(app)}{asked}</>,
        } : pagesWith(asks ? asked : page('Ticket'))}>
          <Once>{conversationOf(app)}</Once>
        </Shell>
      </View>
    </GlacierContext.Provider></SafeAreaInsetsContext.Provider></SafeAreaFrameContext.Provider>
  )
}

let died: string | null = null
class Died extends Component<{ children: ReactNode }> {
  state = { gone: false }
  static getDerivedStateFromError(): object { return { gone: true } }
  componentDidCatch(e: Error): void { died = e.message }
  render(): ReactNode { return this.state.gone ? null : this.props.children }
}

/// Waits until what `look` sees has stopped changing and `whole` says all is there, `most` ms at most, and answers it, and whether it
/// had. A browser says how tall a row is only as it draws a frame, and a busy machine may draw none in a while: a list is then where a
/// guess put it, so each look is after a frame. With `still` looks the same it is also past the 0.6 s for which a list is held as it comes
/// back (kept-list.tsx, ov-2170).
async function settle(look: () => object, still: number, whole = (): boolean => true, most = 10_000): Promise<object> {
  let was = '', same = 0
  const settled = (): boolean => same >= still && whole()
  for (const end = Date.now() + most; !settled() && Date.now() < end;) {
    await new Promise(done => setTimeout(() => requestAnimationFrame(() => setTimeout(done, 0)), 100))
    const now = JSON.stringify(look())
    same = now === was ? same + 1 : 0
    was = now
  }
  return { ...look(), settled: settled() }
}
/// For a run at the thread's `start`, on a phone so slow that its 28 questions take more than ten seconds to be laid out (ov-2177).
const SLOW_MS = 40_000

/// The frame through `steps`, and what is on the screen after the first draw and after each.
async function run({ first, steps, asks = false, places = false, questions = false, start = false, dials = false, chosen = false }: { first: Size; steps: Step[]; asks?: boolean; places?: boolean; questions?: boolean; start?: boolean; dials?: boolean; chosen?: boolean }): Promise<object[]> {
  const host = document.body.appendChild(document.createElement('div'))
  // A scrollbar that takes room, as no device's here does, makes a page narrower than its view: its place is then not read.
  if (chosen) document.head.appendChild(document.createElement('style')).textContent = '::-webkit-scrollbar { display: none }'
  /// On show to a person: the work under the chat, and the chat once it is away, are kept and are not.
  const onShow = (each: Element): boolean => !each.closest('[aria-hidden="true"]')
  const find = (id: string): HTMLElement | null => { const all = [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]; return all.find(each => onShow(each) && each.getClientRects().length) ?? all[0] ?? null }
  const shows = (id: string): boolean => { const it = find(id); return !!it && onShow(it) && it.getClientRects().length > 0 }
  /// Back to the lists as they were: over them the chat is put down, which no press does in a browser. From the chat that
  /// has no list under it, its button.
  const toLists = (): void => { if (shows('chat-grabber')) at.down(); else find('to-work')?.click() }
  const box = (id: string): number[] | null => {
    if (!shows(id)) return null
    const { left, top, right, bottom } = find(id)!.getBoundingClientRect()
    return [left, top, right, bottom].map(Math.round)
  }
  /// The list's own box, and how many lines it drew.
  const threadBox = (): object | null => {
    const list = host.querySelector('[aria-label="Thread"]')
    if (!list || !onShow(list)) return null
    const { left, top, right, bottom } = list.getBoundingClientRect()
    return { box: [left, top, right, bottom].map(Math.round), lines: list.querySelectorAll('[dir="auto"]').length }
  }
  /// How each question is drawn in the chat and on the page: whole, its answer filled or not, or as its line, with what that says.
  /// A button's fill is on the box round it, which clips Android's ripple to its shape (shared/Action.tsx).
  const fill = (button: HTMLElement): string => getComputedStyle(button.parentElement!).backgroundColor
  const drawn = (): object => {
    const pane = find('chat')
    const all = [...host.querySelectorAll<HTMLElement>('*')].filter(each => each.checkVisibility() && onShow(each))
    const out: Record<string, string[]> = { pane: [], page: [] }
    for (const each of all) {
      // On its ticket's page a question is in the conversation, or over the tabs where the ticket was opened for it.
      const task = ASKS.find(id => each.getAttribute('aria-label') === id || (each.dataset.testid === 'ticket-top' && each.innerText.includes(id)) || (each.getAttribute('role') === 'button' && each.innerText.startsWith(`${id}:`)))
      if (!task) continue
      const [yes, no] = ['Yes', 'No'].map(title => [...each.querySelectorAll<HTMLElement>('[role="button"]')].find(button => button.innerText === title))
      const how = yes && no ? (fill(yes) === fill(no) ? 'whole' : 'filled') : each.innerText.split('\n').at(-1)
      out[pane?.contains(each) ? 'pane' : 'page'].push(`${task} ${how}`)
    }
    // The thread is drawn from its foot up.
    out.pane.sort((a, b) => ASKS.indexOf(a.split(' ')[0]) - ASKS.indexOf(b.split(' ')[0]))
    return out
  }
  /// Every line of the thread in view and where it is, as scripts/parts-walk.mjs reads them on an emulator, whether that is its very start, how many questions the thread has, and how many of them are cards.
  const said = (): object | null => {
    const list = listOf('thread')
    if (!list) return null
    const { top, bottom } = list.getBoundingClientRect()
    const all = [...list.querySelectorAll('[dir="auto"]')].filter(each => !each.parentElement!.closest('[dir="auto"]')).map(each => ({ text: plain(each.textContent!).slice(0, 40), box: each.getBoundingClientRect() }))
    return {
      lines: all.filter(({ box }) => box.height && box.bottom > top && box.top < bottom).sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left).map(({ text, box }) => `${text} @ ${Math.round(box.top)}`),
      // Scrolled as far up as it goes: its list is drawn from the foot.
      atEnd: Math.abs(list.scrollTop + list.clientHeight - list.scrollHeight) <= 1,
      questions: all.filter(({ text }) => /Approve the draft/.test(text)).length,
      cards: all.filter(({ text }) => text === 'Approve').length,
    }
  }
  const listOf = (name: ListName): Element | undefined => [...host.querySelectorAll(LISTS[name])].find(each => each.getClientRects().length && onShow(each))
  /// The Board's first ticket that is read: at the top of its list, or at `under` on the screen, where a header over the list ends.
  let reading = -1
  const readingAt = (header: number): number => {
    const under = Math.max(header, listOf('board')!.getBoundingClientRect().top)
    const text = (row: Element): string | undefined => [...row.querySelectorAll('[dir="auto"]')].map(each => plain(each.textContent!)).find(each => /^Ticket \d/.test(each))
    const row = [...listOf('board')!.firstElementChild!.children].find(each => { const { top, bottom } = each.getBoundingClientRect(); return top <= under && bottom > under && text(each) })
    return Number(text(row!)!.slice('Ticket '.length))
  }
  /// The row that was pressed last: how tall it is, where its title is and was before the press, and its list's offset.
  let pressed: { list: ListName; title: string; from: number } | null = null
  const rowOf = (list: Element, title: string): HTMLElement | undefined => [...list.firstElementChild!.children].find(row => [...row.querySelectorAll('[dir="auto"]')].some(each => plain(each.textContent!) === title)) as HTMLElement | undefined
  const titleAt = (row: Element, title: string): number => Math.round([...row.querySelectorAll('[dir="auto"]')].find(each => plain(each.textContent!) === title)!.getBoundingClientRect().top)
  const pressedAt = (): object | null => {
    const list = pressed && listOf(pressed.list), row = list && rowOf(list, pressed!.title)
    if (!row) return null
    return { title: pressed!.title, tall: Math.round(row.getBoundingClientRect().height), from: pressed!.from, titleAt: titleAt(row, pressed!.title), offset: Math.round(list!.scrollTop) }
  }
  /// Presses the row that the top of the view cuts, or that a header over the list does.
  const press = (name: ListName, header: number): void => {
    const list = listOf(name)!
    const under = Math.max(header, list.getBoundingClientRect().top)
    const row = [...list.firstElementChild!.children].find(each => { const { top, bottom } = each.getBoundingClientRect(); return top < under && bottom > under })!
    const title = [...row.querySelectorAll('[dir="auto"]')].map(each => plain(each.textContent!)).find(text => /^(Need|Landing) \d+$/.test(text))!
    pressed = { list: name, title, from: titleAt(row, title) }
    row.querySelector<HTMLElement>('[role="button"]')!.click()
  }
  /// The thread's list goes to its start, as the system may put it there, and says so.
  const strays = async (stray: Stray, width: number): Promise<void> => {
    const list = listOf('thread') as HTMLElement
    const jump = (): void => { list.scrollTop = 0; list.dispatchEvent(new Event('scroll')) }
    const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
    if (stray === 'early') {
      Object.defineProperty(list, 'offsetWidth', { configurable: true, value: width })
      jump()
      delete (list as { offsetWidth?: number }).offsetWidth
    } else if (stray === 'held') {
      await wait(200)
      jump()
    } else {
      // Held for 0.6 s after the last row is laid out (kept-list.tsx), then let go. Not a count of looks: a busy machine's are slow.
      await settle(look, 2)
      await wait(600)
      jump()
      if (stray === 'twice') { await wait(300); jump() }
    }
  }
  /// Each list on show: the row at the top of its view, under a group's head that stays there (the thread has none), and how far it is from the top.
  const lists = (): object => Object.fromEntries((Object.keys(LISTS) as ListName[]).flatMap(name => {
    const list = listOf(name)
    if (!list) return []
    // The thread runs behind the chat's head (ov-2255): what is read starts at the head's foot.
    const top = name === 'thread' ? Math.max(list.getBoundingClientRect().top, find('chat-head')?.getBoundingClientRect().bottom ?? 0) : list.getBoundingClientRect().top
    const [first] = [...list.querySelectorAll('[dir="auto"]')].map(each => ({ text: plain(each.textContent!), box: each.getBoundingClientRect() }))
      .filter(({ text, box }) => box.height && text.trim() && box.bottom > top + (name === 'thread' ? 8 : 40) && (name === 'thread' || name === 'ticket' ? text : /^(Need|Ticket|Landing) \d/.test(text))).sort((a, b) => a.box.top - b.box.top)
    return [[name, first ? `${first.text.slice(0, 30)}, ${Math.round(first.box.top - top)}` : 'nothing']]
  }))
  /// The row under the line that each list is held by, right under what a header covers, how far through it that is, and
  /// how far the list is scrolled. The thread's is `said`.
  const held = (): object => Object.fromEntries((['home', 'needs', 'board', 'landings'] as const).flatMap(name => {
    const list = listOf(name)
    if (!list) return []
    const line = list.getBoundingClientRect().top + (os === 'ios' ? headers[{ home: 'Home', needs: 'Needs', board: 'Board', landings: 'Landings' }[name]] : 0)
    for (const row of list.firstElementChild!.children) {
      const { top, bottom, height } = row.getBoundingClientRect()
      const title = [...row.querySelectorAll('[dir="auto"]')].map(each => plain(each.textContent!)).find(text => /^(Agent|Need|Ticket|Landing) \d+/.test(text))
      // A group's head that sticks is over the row at the line.
      if (title && top <= line && bottom > line) return [[name, { row: title, through: Math.round((line - top) / height * 100) / 100, at: Math.round(list.scrollTop), width: Math.round(list.clientWidth) }]]
    }
    return [[name, null]]
  }))
  /// The page of what is open, or its ticket's, which starts with it: how far it is scrolled.
  const opened = (): HTMLElement | null => [find('item-page'), find('ticket-top')?.closest<HTMLElement>('[data-testid="ticket-activity"]') ?? null].find(each => each && onShow(each) && each.getClientRects().length) ?? null
  const openAt = (): object | null => {
    const page = opened()
    return page && { page: page.dataset.testid, at: Math.round(page.scrollTop) }
  }
  died = null
  made = 0
  arrived = 0
  asked = QUESTIONS
  back.left = 0
  /// How many dialogs were put on the screen since the last step, those gone again too.
  let drew = 0
  const dialogs = new MutationObserver(all => {
    for (const { addedNodes } of all) for (const each of addedNodes) if (each instanceof Element) drew += +each.matches('[role="dialog"]') + each.querySelectorAll('[role="dialog"]').length
  })
  dialogs.observe(document.body, { childList: true, subtree: true })
  const look = (): object => ({
    died, box: box('pane-field'), pane: box('chat-column'), strip: box('strip'), over: shows('chat-grabber'), thread: threadBox(), typed: (find('pane-box') as HTMLTextAreaElement | null)?.value ?? null, made, left: back.left,
    tab: shows('chat') ? 'Orchestrator' : ['HomeTab', 'NeedsTab', 'BoardTab', 'LandingsTab'].filter(name => shows(`tab-${name}`)).join(), bar: box('system-bar'), rail: box('nav-Needs'),
    ...(asks && { asks: drawn(), read: runner.writes.flatMap(write => write.action === 'seen' ? [`${write.ticket} ${write.through === NEWS ? 'news' : 'opened'}`] : []) }),
    terminal: { ...embedded.terminal }, drew, sheets: [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].filter(each => each.checkVisibility()).map(each => { const field = each.querySelector<HTMLInputElement>('input, textarea'); return field ? `field: ${field.value}` : each.querySelector('[role="menuitem"]') ? 'menu' : 'question' }),
    ...(dials && { at: at.nav.at, spaces: at.nav.order, open: at.open?.item }),
    ...(places && { held: held(), lists: lists(), pressed: pressedAt(), reading, boardAt: Math.round(listOf('board')?.scrollTop ?? -1) }), ...(questions && { said: said() }), ...(chosen && { opened: openAt() }),
    // What is on the tab, its header's words, and what a page has kept.
    page: ['Needs', 'Board', 'Landings', 'Home', 'Ticket'].filter(name => shows(`page-${name}`)).join(),
    header: [...host.querySelectorAll<HTMLElement>('[role="heading"]')].filter(each => each.checkVisibility() && onShow(each)).map(each => plain(each.textContent!)),
    tabs: [...host.querySelectorAll<HTMLElement>('[role="tab"]')].filter(each => each.checkVisibility() && onShow(each) && /^(bar|nav)-/.test(each.dataset.testid ?? '')).map(each => each.getAttribute('aria-label')),
    kept: ['Needs', 'Board'].filter(name => shows(`page-${name}`)).map(name => [(find(`type-${name}`) as HTMLInputElement).value, find(`scroll-${name}`)!.scrollTop]).flat(),
  })
  // At the thread's start its older messages are all near enough to be drawn, once the phone has got to them.
  let step: Step | undefined
  const whole = (): boolean => {
    if (!start) return true
    const list = listOf('thread')
    // It was asked for a moment ago, and a slow phone hasn't shown it yet.
    if (!list) return !(step && 'chat' in step)
    return TURNS.every(({ text }) => [...list.querySelectorAll('[dir="auto"]')].some(each => plain(each.textContent!) === text))
  }
  const root = createRoot(host)
  flushSync(() => root.render(<Died><Window first={first} asks={asks} places={places} questions={questions} dials={dials} chosen={chosen} /></Died>))
  // The app opens on the chat.
  for (const end = Date.now() + 10_000; !died && !shows('pane-box') && Date.now() < end;) await new Promise(done => setTimeout(done, 50))
  const seen = [await settle(look, places ? 7 : 3, whole, start ? SLOW_MS : undefined)]
  let turned = false
  for (step of steps) {
    drew = 0
    if ('turn' in step) {
      const width = (listOf('thread') as HTMLElement | undefined)?.offsetWidth ?? 0
      if (step.jumps !== undefined) {
        const page = opened()!
        page.scrollTop = 0
        page.dispatchEvent(new Event('scroll'))
        if (step.jumps) await new Promise(done => setTimeout(done, step.jumps))
      }
      if (step.late) sizes.lateUntil = performance.now() + step.late
      slow = step.slow ?? 0
      flushSync(() => turn(step.turn))
      if (step.late) await new Promise(done => setTimeout(done, step.late))
      if (step.then) {
        await new Promise(done => setTimeout(done, step.apart))
        flushSync(() => turn(step.then!))
      }
      if (step.stray) {
        for (const end = Date.now() + 5_000; !listOf('thread') && Date.now() < end;) await new Promise(done => setTimeout(done, 0))
        await strays(step.stray, width)
      }
      if (step.link) flushSync(() => at.link({ kind: 'ticket', id: step.link! }))
      turned = true
    } else if ('pop' in step) at.container.goBack()
    else if ('chat' in step) find(shows('workspaces-list') ? `workspace-${WORKSPACE}` : 'strip-chat')?.click()
    else if ('work' in step) toLists()
    else if ('tap' in step) {
      // A tab is reached from the chat by the work, and one that is there then needs no tap.
      const [, tab] = /^(?:bar|nav)-(\w+?)(?:Tab)?$/.exec(step.tap) ?? [], over = tab !== undefined && shows('chat')
      if (over) flushSync(toLists)
      if (!over || !shows(`tab-${tab}Tab`)) find(step.tap)?.click()
    }
    else if ('scroll' in step) find(`scroll-${step.scroll}`)!.scrollTop = step.to
    else if ('list' in step) {
      // It is scrolled here with no finger, which a list doesn't believe for 2 s from a turn (kept-list.tsx).
      if (turned) await new Promise(done => setTimeout(done, 3000))
      turned = false
      if (!listOf(step.list)) throw new Error(`no list to scroll: ${JSON.stringify(step)} ${JSON.stringify(look())}`)
      listOf(step.list)!.scrollTop = step.to
      if (step.cutAt !== undefined) {
        await settle(look, 3)
        const list = listOf(step.list)!
        const [long] = [...list.querySelectorAll('[dir="auto"]')].map(each => each.getBoundingClientRect()).filter(({ height, top }) => height > 60 && top >= list.getBoundingClientRect().top).sort((a, b) => a.top - b.top)
        // Drawn from the foot up: a greater offset moves the messages down.
        list.scrollTop += step.cutAt - 24 - long.top
      }
    }
    else if ('arrives' in step) step.arrives === true ? arrive() : above(step.arrives)
    else if ('asked' in step) ask(step.asked)
    else if ('moves' in step) {
      // Behind another tab, the one that was read there last.
      if (listOf('board')) reading = readingAt(step.under)
      move(reading, step.moves)
    }
    else if ('press' in step) press(step.press, step.under)
    else if ('grows' in step) grow()
    else if ('row' in step) rowOf(listOf(step.in)!, step.row)!.querySelector<HTMLElement>('[role="button"]')!.click()
    else if ('read' in step) {
      // A long question shows its first part (ov-2362): all of it, and then down it.
      const all = opened()!.querySelector<HTMLElement>('[data-testid="need-all"]')
      if (all) { all.click(); await settle(look, 3) }
      opened()!.scrollTop = step.read
    }
    else if ('pick' in step) {
      ;[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(each => each.innerText.includes(step.pick))?.click()
      // iOS opens what was picked once the menu has faded out, and there is nothing on the screen between them.
      for (const end = Date.now() + 5_000; !document.querySelector('[role="dialog"] :is(input, textarea)') && Date.now() < end;) await new Promise(done => setTimeout(done, 50))
    } else if ('fails' in step) runner.push({ kind: 'landings', workspace: WORKSPACE }, { landingRow: { put: [{ ...landing(0), v: 2, glyph: 'fail', repairs: true }] } } as Changes)
    else if ('boxed' in step) {
      (runner as unknown as MemoryRunner).boxed = step.boxed
      runner.onWrite = async write => { if (write.action === 'say') throw Object.assign(new Error('draft'), { what: 'draft' }); return null }
    }
    else if ('click' in step) {
      const buttons = [...document.querySelectorAll<HTMLElement>('[role="button"]')].filter(each => each.checkVisibility())
      const named = (each: HTMLElement): string => each.getAttribute('aria-label') ?? each.innerText
      const it = buttons.find(each => named(each) === step.click)
      if (!it) throw new Error(`nothing to press: ${JSON.stringify(step)} ${JSON.stringify(buttons.map(named).filter(each => !each.startsWith("Landed,")))}`)
      it.click()
    }
    else if ('follows' in step) at.go({ workspace: step.follows, thing: { kind: 'need', id: 'n-made', ticket: null } })
    else if ('asks' in step) runner.push({ kind: 'needs' }, { need: { put: [{ ...need(0), id: 'n-made', workspace: step.asks }] } } as Changes)
    else if ('go' in step) at.link(step.go === 'chat' ? { kind: 'chat' } : { kind: 'list', place: 'needs' })
    else if ('ticket' in step) at.link({ kind: 'ticket', id: step.ticket }, { part: step.on })
    else if ('need' in step) at.need({ id: `n-${step.need}`, task: step.need })
    else if ('news' in step) runner.push({ kind: 'ticket', id: step.news }, { page: { put: [{ ...ticketPages(NEWS).find(({ id }) => id === step.news)!.page, v: 2 }] } } as Changes)
    else if ('back' in step) back.heard.at(-1)?.()
    else {
      const field = (step.into === 'sheet' ? host.querySelector('[role="dialog"] :is(input, textarea)') : find(step.into === 'ticket' ? 'ticket-box' : step.into ? `type-${step.into}` : 'pane-box')) as HTMLTextAreaElement
      if (!field) throw new Error(`nothing to type in: ${JSON.stringify(step)} ${JSON.stringify(look())}`)
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, step.type)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    seen.push(await settle(look, places ? 7 : 3, whole, start ? SLOW_MS : undefined))
  }
  dialogs.disconnect()
  root.unmount()
  host.remove()
  return seen
}

const said = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
const all = async (): Promise<object[][]> => {
  const out = []
  for (const each of runs) out.push(await run(each))
  return out
}
void all().then(runs => said('ran', { runs }), e => said('failed', { why: String(e?.stack ?? e) }))
