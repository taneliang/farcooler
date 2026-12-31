/// A ticket of a second workspace, opened from Needs you while the app is on
/// the first (ov-2114), for ticket-agent.test.mjs. The app's own Needs you and
/// ticket screens over a runner in memory with two workspaces, each with its
/// own Agents list. A ticket's agents can be in either (a ticket that moved
/// leaves its agent behind), and their read can be kept back as a slow one.

import { NavigationContainer } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { View } from 'react-native'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'

import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { topicKey, type Changes, type Message, type Topic } from '@farcooler/glacier-core/protocol/messages'
import { GlacierContext, useTopic } from '@farcooler/glacier-core/select/hooks'
import { readRules } from '../../src/core/terminal-rules'
import { nativeGlacier } from '../../src/glacier'
import { fixturePages } from '../../src/runner/fixture-pages'
import { needsKit } from '../../src/screens/needs-kit'
import { SHEET_OPTIONS, SheetScreen } from '../../src/screens/sheet'
import { TicketScreen } from '../../src/screens/TicketScreen'
import { Needs } from '../../src/shared/Needs'
import { plain } from '../plain-words'

const MAIN = 'main'
const SIDE = 'side'
const nothing = (): void => {}

const needsWords = { title: 'Needs you', label: 'Waiting on you', empty: '', opening: '', reply: 'Reply…', replyLabel: '', send: '', cancel: '', openTicket: '', onGitHub: '', refused: '', gone: '', keys: '', ages: { now: 'now', m: '{n}m', h: '{n}h', d: '{n}d' } } as never
/// Stand-ins for the core's words (crates/client glacier_ticket.rs), each told from the others.
const words = {
  tabs: 'Ticket', activity: 'Activity', stop: 'Stop', stopTip: 'Stop', more: 'More', loading: 'Loading', empty: 'Nothing yet', message: 'Message {key}', note: 'Note on {key}', send: 'Send', notSent: '', retry: '', notAdded: '', output: '',
  terminal: { none: 'NO AGENT', unread: 'AGENTS NOT READ', unsent: 'NOT SENT: NO CONNECTION', bar: 'tmux · {key} · {columns} × {rows}', typing: 'Typing' },
  refused: { not_an_agent: 'THE AGENT ISN’T RUNNING', no_agent: 'ONLY AN AGENT TAKES FILES' }, copied: '', menu: { worktree: '', files: 'Files', rename: 'Rename', close: 'Close', copy: '' }, dialog: {}, rename: {}, close: {}, done: 'Done', open: 'Open', moves: '{said} · {n} moves',
} as never
const thread = { thread: 'Thread', composer: '', send: '', stop: '', attach: 'Attach files', attached: 'Files to send', remove: 'Remove {name}', attachFrom: { photos: 'Photos', camera: 'Camera', files: 'Files' }, refused: { not_an_agent: 'THE ORCHESTRATOR ISN’T RUNNING' }, firstRun: { asks: [] } } as never
const rules = readRules({ inputChange: () => '{"changed":false,"flush":false,"discard":false}', keyAction: () => 'send' } as never, name => name)

/// A runner whose topics can each be kept from answering.
class Runner extends MemoryRunner {
  private readonly kept = new Map<string, (() => void)[]>()
  keep(topic: Topic): void { this.kept.set(topicKey(topic), []) }
  answer(topic: Topic): void {
    const waiting = this.kept.get(topicKey(topic)) ?? []
    this.kept.delete(topicKey(topic))
    waiting.forEach(open => open())
  }
  open(topic: Topic, cursor: string | null, deliver: (message: Message) => void): () => void {
    const waiting = this.kept.get(topicKey(topic))
    if (!waiting) return super.open(topic, cursor, deliver)
    let close: (() => void) | null = null
    let over = false
    waiting.push(() => { if (!over) close = super.open(topic, cursor, deliver) })
    return () => { over = true; close?.() }
  }
}

const TABS = [{ id: 'activity', label: 'Activity' }, { id: 'terminal', label: 'Terminal' }, { id: 'brief', label: 'Brief' }]
const start = { label: 'Start agent', agent: 'Agent', agents: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }] }
const ticket = (id: string, workspace: string): object => ({ id, v: 1, key: id, title: `The ticket ${id}`, workspace, glyph: 'run', state: 'In progress', live: true, control: true, tabs: TABS, brief: [], start })
const agent = (id: string, workspace: string, on: string): object => ({ id, v: 1, terminal: `term-${id}`, label: `Agent ${id}`, glyph: 'run', rank: 1, workspace, ticket: on, doing: `Building ${on}` })
const need = (rank: number, task: string, workspace: string): object => ({
  id: `n-${task}`, v: 1, kind: 'decision', runner: '', rank, key: task, title: `Which way, ${task}?`, about: 'Decision', body: 'Which way?', ticket: task, task, ticketTitle: `The ticket ${task}`,
  since: 0, workspace, text: 'Which way?', counted: true, glyph: 'ask', answers: [],
})

/// `row` as the runner says it once it runs: in its workspace's list, and to its ticket's page.
function runs(runner: Runner, row: ReturnType<typeof agent>): void {
  const { workspace, ticket: on } = row as { workspace: string; ticket: string }
  for (const topic of [{ kind: 'agents', workspace }, { kind: 'ticketAgents', ticket: on }] as const) runner.push(topic, { agent: { put: [row] } } as Changes)
}

function makeRunner(): Runner {
  const runner = new Runner()
  const push = (topic: Topic, changes: object): void => runner.push(topic, changes as Changes)
  push({ kind: 'needs' }, { need: { put: [need(0, 'sd-1', SIDE), need(1, 'sd-2', SIDE), need(2, 'mn-1', MAIN), need(3, 'sd-3', SIDE), need(4, 'mn-2', MAIN)] } })
  runs(runner, agent('m', MAIN, 'mn-1'))
  runs(runner, agent('s', SIDE, 'sd-1'))
  // Each ticket moved to the other workspace after its agent's terminal was opened.
  runs(runner, agent('left', MAIN, 'sd-3'))
  runs(runner, agent('far', SIDE, 'mn-2'))
  push({ kind: 'ticket', id: 'sd-1' }, { page: { put: [ticket('sd-1', SIDE)] } })
  push({ kind: 'ticket', id: 'sd-2' }, { page: { put: [ticket('sd-2', SIDE)] } })
  push({ kind: 'ticket', id: 'mn-1' }, { page: { put: [ticket('mn-1', MAIN)] } })
  push({ kind: 'ticket', id: 'sd-3' }, { page: { put: [ticket('sd-3', SIDE)] } })
  push({ kind: 'ticket', id: 'mn-2' }, { page: { put: [ticket('mn-2', MAIN)] } })
  // The runner took one of them round twice (ov-2270).
  const move = (id: string, at: number, to: string): object => ({ id, v: 1, ticket: 'mn-1', at, text: `Moved to ${to}`, quiet: true, moved: true })
  push({ kind: 'ticket', id: 'mn-1' }, { note: { put: [move('a', 1, 'In review'), move('b', 2, 'In progress'), move('c', 3, 'In review')] } })
  return runner
}

const attached: string[] = []
const clock = { read: () => 0, subscribe: () => nothing }
const pages = fixturePages()
const watched = { ...pages, ask: ((call, body) => {
  if (call === 'pageAttach') attached.push((body as { terminal: string }).terminal)
  return pages.ask(call, body)
}) as typeof pages.ask }

type Screens = { Needs: undefined; Ticket: { id: string; tab?: string; agent?: string }; Sheet: { page: string } }
const Stack = createNativeStackNavigator<Screens>()

/// The app's two screens as App.tsx joins them, and the sheet over them, on the first workspace, whose agents are read here, as the chat reads them.
function App(): ReactNode {
  useTopic({ kind: 'agents', workspace: MAIN })
  return (
    <NavigationContainer documentTitle={{ enabled: false }}>
      <Stack.Navigator>
        <Stack.Screen name="Needs">
          {({ navigation }) => <Needs words={needsWords} kit={needsKit} clock={clock} canOpen={() => true} onTicket={need => { if (need.task) navigation.navigate('Ticket', { id: need.task }) }} onChanges={nothing} onTerminal={nothing} />}
        </Stack.Screen>
        <Stack.Screen name="Ticket">
          {({ navigation, route: { params } }) => <TicketScreen ticket={params.id} tab={params.tab ?? null} agent={params.agent ?? null}
            onTab={(tab, agent) => navigation.setParams({ tab: tab ?? undefined, ...(agent === undefined ? {} : { agent }) })} words={words} thread={thread} rules={rules}
            runner={watched} runnerName="the runner" narrow notTaken={() => ''} onTitle={nothing} onReply={nothing} onAsks={nothing} onPrimary={nothing} />}
        </Stack.Screen>
        <Stack.Screen name="Sheet" options={SHEET_OPTIONS}>
          {({ navigation, route }) => <SheetScreen page={route.params.page} sheet={route.key} onEmpty={() => navigation.goBack()} />}
        </Stack.Screen>
      </Stack.Navigator>
    </NavigationContainer>
  )
}

let died: string | null = null
class Died extends Component<{ children: ReactNode }> {
  state = { gone: false }
  static getDerivedStateFromError(): object { return { gone: true } }
  componentDidCatch(e: Error): void { died = e.stack ?? e.message }
  render(): ReactNode { return this.state.gone ? null : this.props.children }
}

const frame = { x: 0, y: 0, width: 390, height: 844 }
const insets = { top: 0, right: 0, bottom: 0, left: 0 }
const pause = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
async function until(what: string, holds: () => unknown): Promise<void> {
  for (const end = Date.now() + 30_000; Date.now() < end; await pause(20)) if (holds()) return
  throw new Error(`never: ${what}; the page ${died ? `died of ${died}` : `says ${document.body.innerText}`}`)
}

/// Opens `ticket` from Needs you, on its Terminal tab, and hands `run` what to press and read.
async function opened(id: string, prepare: (runner: Runner) => void, run: (at: { runner: Runner; attach(): void; press(name: string): void; says(text: string): boolean; seen(): object }) => Promise<void>): Promise<void> {
  const runner = makeRunner()
  prepare(runner)
  const glacier = nativeGlacier(runner)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  root.render(
    <SafeAreaFrameContext.Provider value={frame}><SafeAreaInsetsContext.Provider value={insets}><GlacierContext.Provider value={glacier}>
      <View style={{ position: 'absolute', top: 0, left: 0, width: 390, height: 844 }}><Died><App /></Died></View>
    </GlacierContext.Provider></SafeAreaInsetsContext.Provider></SafeAreaFrameContext.Provider>)
  const says = (text: string): boolean => plain(host.innerText).includes(text)
  const find = (name: string): HTMLElement | undefined => [...host.querySelectorAll<HTMLElement>('[role="button"], [role="tab"], [role="radio"]')].find(n => (n.getAttribute('aria-label') ?? plain(n.innerText)).trim() === name)
  const press = (name: string): void => { const at = find(name); if (!at) throw new Error(`no ${name}: ${host.innerText}`); at.click() }
  const button = (name: string): string | null => { const at = find(name); return at ? (at.getAttribute('aria-disabled') === 'true' ? 'off' : 'on') : null }
  const link = (): HTMLElement | undefined => [...host.querySelectorAll<HTMLElement>('*')].find(n => !n.children.length && plain(n.textContent!) === `${id} · The ticket ${id}`)
  try {
    await until('Needs you', () => says(`Which way, ${id}?`))
    if (!link()) [...host.querySelectorAll<HTMLElement>('*')].find(n => !n.children.length && plain(n.textContent!) === `Which way, ${id}?`)!.click()
    await until('its ticket link', link)
    link()!.click()
    await until('its page', () => find('Terminal'))
    press('Terminal')
    await pause(100)
    await run({ runner, attach: () => glacier.actions.draft(`ticket:${id}`, { files: [{ id: 1, name: 'shot.png' }] } as never), press, says, seen: () => ({
      none: says('NO AGENT'), unread: says('AGENTS NOT READ'), start: button('Start agent'), unsent: says('NOT SENT: NO CONNECTION'), attached: [...attached],
      doing: says(`Building ${id}`), bar: says(`tmux · ${id} ·`), agent: document.querySelector('[data-testid="ticket-agent"]')?.getAttribute('aria-label') ?? null,
    }) })
  } finally {
    root.unmount()
    host.remove()
    glacier.dispose()
    attached.length = 0
  }
}

/// Types a message in the page's box and sends it, which the runner refuses with `what`: which of the core's sentences the bubble says.
async function refusedSend(at: { runner: Runner; press(name: string): void; says(text: string): boolean }, what: string): Promise<object> {
  const box = (): HTMLTextAreaElement | null => document.querySelector('textarea[data-testid="ticket-box"], input[data-testid="ticket-box"]')
  at.runner.onWrite = async () => { throw Object.assign(new Error('refused'), { code: 'resource-conflict', what }) }
  at.press('Activity')
  await until('the box', box)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box()), 'value')!.set!.call(box(), 'Read the address first')
  box()!.dispatchEvent(new Event('input', { bubbles: true }))
  await until('Send', () => document.querySelector('[data-testid="ticket-send"]'))
  document.querySelector<HTMLElement>('[data-testid="ticket-send"]')!.click()
  await until('that it failed', () => at.says('Not Delivered'))
  return { agent: at.says('THE AGENT ISN’T RUNNING'), files: at.says('ONLY AN AGENT TAKES FILES'), orchestrator: at.says('THE ORCHESTRATOR ISN’T RUNNING') }
}

const on = (id: string): Topic => ({ kind: 'ticketAgents', ticket: id })
async function all(): Promise<object> {
  const out: Record<string, object> = {}
  await opened('sd-1', runner => runner.keep(on('sd-1')), async at => {
    out.unread = at.seen()
    at.runner.answer(on('sd-1'))
    await until('its terminal', () => attached.length && at.says('tmux · sd-1 ·'))
    out.read = at.seen()
  })
  await opened('mn-1', nothing, async at => {
    await until('its terminal', () => attached.length && at.says('tmux · mn-1 ·'))
    out.first = at.seen()
    out.toAgent = await refusedSend(at, 'not_an_agent')
    const line = (): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(n => plain(n.innerText).includes('· 3 moves'))
    await until('the moves as one line', line)
    const folded = { line: at.says('Moved to In review · 3 moves'), each: at.says('Moved to In progress') }
    line()!.click()
    await until('each move', () => at.says('Moved to In progress'))
    out.moves = { folded, open: line()!.getAttribute('aria-expanded') }
  })
  await opened('mn-2', nothing, async at => {
    await until('its terminal', () => attached.length && at.says('tmux · mn-2 ·'))
    out.far = at.seen()
  })
  await opened('sd-3', nothing, async at => {
    await until('its terminal', () => attached.length && at.says('tmux · sd-3 ·'))
    // The app's own list closes, as when it moves to another workspace: the page still has the agent.
    const drop = { agent: { drop: ['left'] } } as Changes
    at.runner.push({ kind: 'agents', workspace: MAIN }, drop)
    await pause(100)
    out.left = at.seen()
  })
  await opened('sd-2', nothing, async at => {
    await until('the offer', () => at.says('Start agent'))
    out.offered = at.seen()
    // A file that waited as its agent stopped: the app itself refuses it.
    at.attach()
    out.toNotes = await refusedSend(at, 'not_an_agent')
    at.press('Terminal')
    await until('the offer again', () => at.says('Start agent'))
    at.press('Agent, Claude Code')
    await until('the agents to pick', () => document.querySelector('[data-testid="choice-codex"]'))
    document.querySelector<HTMLElement>('[data-testid="choice-codex"]')!.click()
    await pause(100)
    // The transport's word when there is no connection (glacier-core's push.ts).
    at.runner.onWrite = async () => { throw new Error('closed') }
    at.press('Start agent')
    await until('why it wasn’t sent', () => at.says('NOT SENT'))
    out.unsent = at.seen()
    at.runner.onWrite = async () => { throw new Error('The runner’s own reason.') }
    at.press('Start agent')
    await until('the runner’s reason', () => at.says('The runner’s own reason.'))
    out.refused = { ...at.seen(), asked: at.runner.writes.at(-1) }
    // The connection is replaced: every topic is read again.
    at.runner.keep(on('sd-2'))
    at.runner.reset(on('sd-2'))
    await until('the agents read again', () => at.says('AGENTS NOT READ'))
    out.again = at.seen()
    at.runner.answer(on('sd-2'))
    await until('the offer back', () => at.says('Start agent'))
    out.back = at.seen()
    at.runner.push({ kind: 'ticket', id: 'sd-2' }, { page: { put: [{ ...ticket('sd-2', SIDE), v: 2, start: { ...start, refused: 'This workspace’s workflow starts them.' } }] } } as Changes)
    await until('why it is off', () => at.says('This workspace’s workflow starts them.'))
    out.off = at.seen()
    // One started.
    runs(at.runner, agent('new', SIDE, 'sd-2'))
    await until('its terminal', () => attached.length && at.says('tmux · sd-2 ·'))
    out.started = at.seen()
  })
  return out
}

const said = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
void all().then(runs => said('ran', { runs }), e => said('failed', { why: String(e?.stack ?? e) }))
