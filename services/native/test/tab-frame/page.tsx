/// The app's own frame, tabs and places (src/wiring/shell.tsx, tabs.tsx, place.ts)
/// in a browser, for tab-frame.test.mjs (ov-2120, ov-2091): turned, with the
/// tabs tapped, at the sizes and system edges it is given. The system's bar is a
/// stand-in with Android's or iOS's rules (system-tabs.tsx), and the pages are
/// plain ones to scroll and type in. A run that `asks` has two tickets with a
/// question each, on the app's own ticket pages, and a ticket's Terminal is the
/// app's own too, over a stand-in runner (embedded.tsx). The rest is the app's.

import { back, os, runs } from './platform'

import { DefaultTheme } from '@react-navigation/native'
import { Component, useEffect, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ScrollView, Text, TextInput, View } from 'react-native'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { GlacierContext, useTopic } from '@farcooler/glacier-core/select/hooks'
import { appLayoutOf, edgesOf, systemEdgesOf, type Insets } from '@farcooler/glacier-core/select/layout'
import { WORKSPACE } from '../../src/fixture'
import { readRules } from '../../src/core/terminal-rules'
import { ticketPages } from '../../src/fixture-ticket'
import { nativeGlacier } from '../../src/glacier'
import { fixtureRunner } from '../../src/runner'
import { AppLayout } from '../../src/shared/Frame'
import { conversationOf } from '../../src/wiring/pane'
import { usePlace } from '../../src/wiring/place'
import { useQuestion } from '../../src/wiring/question'
import { ticketScreen } from '../../src/wiring/screens/ticket'
import { Shell } from '../../src/wiring/shell'
import { Stack, type Screens, type Wired } from '../../src/wiring/stack'
import type { TabPages } from '../../src/wiring/tabs'
import { terminalRunner } from './embedded'

interface Size { width: number; height: number; insets: Insets }
/// `link`: a ticket opened before anything the turn put off has run, as a link opens one.
type Step = { turn: Size; link?: string } | { pop: true } | { tap: string } | { type: string; into?: string } | { scroll: string; to: number } | { ticket: string; on?: string } | { pick: string } | { go: string } | { back: true } | { news: string }

const words = { screens: { home: 'Home', needs: 'Needs you', board: 'Board', landings: 'Landings' }, more: 'More', tabBar: 'Tabs', page: 'Page', pane: 'Orchestrator', orchestrator: 'Orchestrator' }
const nothing = (): void => {}

const thread = { openOnNeeds: 'Open on Needs you', openOnTicket: 'On the ticket', reply: 'Reply', thread: 'Thread', composer: 'Message the orchestrator', send: 'Send', stop: 'Stop', attach: 'Attach files', attachFrom: { photos: 'Choose photos', files: 'Choose files' }, refused: {}, firstRun: { asks: [] } } as never

const ticketWords = {
  tabs: 'Ticket', activity: 'Activity', stop: 'Stop', stopTip: 'Stop', more: 'More', loading: 'Loading', empty: '', message: '', note: 'Note on {key}', send: 'Send', notSent: '', retry: '', notAdded: '', output: '', refused: {},
  terminal: { none: '', unread: '', unsent: '', bar: '', typing: '' }, copied: '', menu: { worktree: '', files: 'Files', rename: 'Rename', close: 'Close', copy: '' }, dialog: {}, rename: {}, close: {}, done: 'Done', open: 'Open',
}
const rules = readRules({ inputChange: () => '{"changed":false,"flush":false,"discard":false}', keyAction: () => 'send' } as never, name => name)
const loaded = { words: { ...words, thread, needs: { refused: '' } }, ticketWords, rules } as unknown as Wired['loaded']

/// Two of the stand-in runner's tickets, each with a question that has a marked answer.
const ASKS = ['t-1949', 't-1940']
const asking = JSON.stringify({ changes: { need: { put: ASKS.map((task, i) => ({
  id: `n-${task}`, v: 1, kind: 'decision', runner: '', rank: i, key: task, title: 'Which way?', about: 'Decision', body: 'Which way?', ticket: task, task, ticketTitle: task,
  since: i + 1, workspace: WORKSPACE, who: task, text: 'Which way?', counted: true, glyph: 'ask',
  answers: ['Yes', 'No'].map(title => ({ id: title, title, marked: title === 'Yes', press: { how: 'decide', task, body: title } })),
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
const pagesWith = (ticket: ReactNode): TabPages => ({ NeedsTab: <>{page('Needs')}{ticket}</>, BoardTab: <>{page('Board')}{ticket}</>, LandingsTab: <>{page('Landings')}{ticket}</>, MoreTab: page('Home') })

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
let runner: ReturnType<typeof fixtureRunner>
let embedded: ReturnType<typeof terminalRunner>
let at: ReturnType<typeof usePlace>
function Window({ first, asks }: { first: Size; asks: boolean }): ReactNode {
  // One for each run: what is typed is in its store.
  const [glacier] = useState(() => (embedded = terminalRunner(), nativeGlacier(runner = fixtureRunner({ needs: asks ? asking : '{}', board: '{}', landings: '{}' }))))
  const [{ width, height, insets }, setSize] = useState(first)
  turn = setSize
  const layout = appLayoutOf(width, height, insets)
  // What useFrame says, for a window that isn't the browser's.
  const edges = (os === 'ios' ? systemEdgesOf : edgesOf)(layout, insets)
  const place = usePlace(layout.dock, true)
  at = place
  const frame = { width, height, layout, dock: layout.dock, edges, headHeight: 0, setHeadHeight: nothing }
  const question = useQuestion(loaded.words, layout.dock, place)
  const app = { loaded, address: null, connection: { source: null }, pages: embedded.pages, workspace: WORKSPACE, frame, place, question, opening: { onOpenTicket: nothing, onOpenLanding: nothing, replyTo: nothing } } as unknown as Wired
  return (
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width, height }}><SafeAreaInsetsContext.Provider value={insets}><GlacierContext.Provider value={glacier}><AppLayout.Provider value={layout}>
      {asks && <Asked />}
      <View testID="window" style={{ position: 'absolute', top: 0, left: 0, width, height }}>
        <Shell frame={frame} place={place} words={words} colors={DefaultTheme} pages={pagesWith(asks ? ticketScreen(app) : page('Ticket'))} space={null} onLeave={nothing}>
          <Once>{conversationOf(app)}</Once>
        </Shell>
      </View>
    </AppLayout.Provider></GlacierContext.Provider></SafeAreaInsetsContext.Provider></SafeAreaFrameContext.Provider>
  )
}

let died: string | null = null
class Died extends Component<{ children: ReactNode }> {
  state = { gone: false }
  static getDerivedStateFromError(): object { return { gone: true } }
  componentDidCatch(e: Error): void { died = e.message }
  render(): ReactNode { return this.state.gone ? null : this.props.children }
}

/// Waits until what `look` sees has stopped changing, ten seconds at most, and answers it.
async function settle(look: () => object): Promise<object> {
  let was = '', same = 0
  for (const end = Date.now() + 10_000; same < 3 && Date.now() < end;) {
    await new Promise(done => setTimeout(done, 100))
    const now = JSON.stringify(look())
    same = now === was ? same + 1 : 0
    was = now
  }
  return look()
}

/// The frame through `steps`, and what is on the screen after the first draw and after each.
async function run({ first, steps, asks = false }: { first: Size; steps: Step[]; asks?: boolean }): Promise<object[]> {
  const host = document.body.appendChild(document.createElement('div'))
  const find = (id: string): HTMLElement | null => host.querySelector(`[data-testid="${id}"]`)
  const shows = (id: string): boolean => (find(id)?.getClientRects().length ?? 0) > 0
  const box = (id: string): number[] | null => {
    if (!shows(id)) return null
    const { left, top, right, bottom } = find(id)!.getBoundingClientRect()
    return [left, top, right, bottom].map(Math.round)
  }
  /// The list's own box, and how many lines it drew.
  const threadBox = (): object | null => {
    const list = host.querySelector('[aria-label="Thread"]')
    if (!list) return null
    const { left, top, right, bottom } = list.getBoundingClientRect()
    return { box: [left, top, right, bottom].map(Math.round), lines: list.querySelectorAll('[dir="auto"]').length }
  }
  /// How each question is drawn in the pane and on the page: whole, its answer filled or not, or as its line, with what that says.
  const drawn = (): object => {
    const pane = find('g-pane')
    const all = [...host.querySelectorAll<HTMLElement>('*')].filter(each => each.checkVisibility())
    const out: Record<string, string[]> = { pane: [], page: [] }
    for (const each of all) {
      const task = ASKS.find(id => each.getAttribute('aria-label') === id || (each.getAttribute('role') === 'button' && each.innerText.startsWith(`${id}:`)))
      if (!task) continue
      const [yes, no] = ['Yes', 'No'].map(title => [...each.querySelectorAll<HTMLElement>('[role="button"]')].find(button => button.innerText === title))
      const how = yes && no ? (getComputedStyle(yes).backgroundColor === getComputedStyle(no).backgroundColor ? 'whole' : 'filled') : each.innerText.split('\n').at(-1)
      out[pane?.contains(each) ? 'pane' : 'page'].push(`${task} ${how}`)
    }
    // The thread is drawn from its foot up.
    out.pane.sort((a, b) => ASKS.indexOf(a.split(' ')[0]) - ASKS.indexOf(b.split(' ')[0]))
    return out
  }
  died = null
  made = 0
  back.left = 0
  const look = (): object => ({
    died, box: box('pane-box'), pane: box('g-pane'), thread: threadBox(), typed: (find('pane-box') as HTMLTextAreaElement | null)?.value ?? null, made, left: back.left,
    tab: ['Orchestrator', 'NeedsTab', 'BoardTab', 'LandingsTab', 'MoreTab'].filter(name => shows(`tab-${name}`)).join(), bar: box('system-bar'), rail: box('nav-Needs'),
    ...(asks && { asks: drawn(), read: runner.writes.flatMap(write => write.action === 'seen' ? [`${write.ticket} ${write.through === NEWS ? 'news' : 'opened'}`] : []) }),
    terminal: { ...embedded.terminal }, sheets: [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].map(each => each.querySelector('input') ? 'dialog' : 'menu'),
    // What is on the tab, its header's words, and what a page has kept.
    page: ['Needs', 'Board', 'Landings', 'Home', 'Ticket'].filter(name => shows(`page-${name}`)).join(),
    header: [...host.querySelectorAll<HTMLElement>('[role="heading"]')].filter(each => each.checkVisibility()).map(each => each.textContent),
    tabs: [...host.querySelectorAll<HTMLElement>('[role="tab"]')].filter(each => each.checkVisibility()).map(each => each.getAttribute('aria-label')),
    kept: ['Needs', 'Board'].filter(name => shows(`page-${name}`)).map(name => [(find(`type-${name}`) as HTMLInputElement).value, find(`scroll-${name}`)!.scrollTop]).flat(),
  })
  const root = createRoot(host)
  flushSync(() => root.render(<Died><Window first={first} asks={asks} /></Died>))
  // The first draw is the pane's: its box is there once the room is known.
  for (const end = Date.now() + 10_000; !died && !shows('pane-box') && Date.now() < end;) await new Promise(done => setTimeout(done, 50))
  const seen = [await settle(look)]
  for (const step of steps) {
    if ('turn' in step) {
      flushSync(() => turn(step.turn))
      if (step.link) flushSync(() => at.nav.navigate('BoardTab', { screen: 'Ticket', params: { id: step.link! }, initial: false }))
    } else if ('pop' in step) at.nav.goBack()
    else if ('tap' in step) find(step.tap)?.click()
    else if ('scroll' in step) find(`scroll-${step.scroll}`)!.scrollTop = step.to
    else if ('pick' in step) [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(each => each.innerText.includes(step.pick))?.click()
    else if ('go' in step) at.go(step.go)
    else if ('ticket' in step) at.openTicket({ id: step.ticket, tab: step.on })
    else if ('news' in step) runner.push({ kind: 'ticket', id: step.news }, { page: { put: [{ ...ticketPages(NEWS).find(({ id }) => id === step.news)!.page, v: 2 }] } } as Changes)
    else if ('back' in step) back.heard.at(-1)?.()
    else {
      const field = find(step.into ? `type-${step.into}` : 'pane-box') as HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, step.type)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    seen.push(await settle(look))
  }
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
