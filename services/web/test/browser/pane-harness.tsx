/// The orchestrator pane (ov-1743) in Glacier's frame, over an in-memory
/// runner, in ov-1751's five states. pane-part.mjs drives `window.__pane`.
///
/// `?state=` picks what the runner holds: `talking`, `working` (an agent
/// started, the orchestrator on a turn), `question` (a question open), `landing`
/// (a landing and a failed gate), `first` (nothing yet: first run), or `all`
/// (the default: everything at once), or `chrome` (a question the core marks no
/// answer primary on). `?rows=N` makes the thread N rows long. An answer is
/// refused while `window.__pane.refuseAnswer` holds the runner's word.
/// `?view=needs` puts Needs you beside it: a stand-in page that lists the
/// questions and answers them through the same action as the pane.
/// `?two` adds a second workspace, Billing (`b`), with its own orchestrator
/// on a turn and an agent; `window.__pane.go('b')` switches to it.
/// `?ask=b` puts a question of Billing's on Needs you too. `?new` adds a
/// workspace with no thread, `c`, with `?two`. `window.__pane.wake()` starts a
/// turn nobody typed, and `rest()` ends it. A Stop is refused while
/// `window.__pane.refuseStop` holds the runner's word.
/// `?late` holds the Agents list's first answer until `window.__pane.read()`.
/// `rich` is a reply in Markdown, calls with a detail behind them, and what an
/// agent sent (ov-1895); `window.__pane.hold` keeps a file's bytes back until
/// `release()`, `failFile` refuses them. `?keep` keeps what the frame and the
/// composer remember in localStorage, as the app does. A message is refused with
/// the runner's word in `window.__pane.refuseSay`.
///
/// The words are the core's (crates/client glacier_shell.rs and
/// glacier_thread.rs), copied here as the frame's harness copies them; the
/// rows are what glacier_thread.rs `page` makes of the runner's rows.

import { useCallback, useMemo, type ReactNode } from 'react'

import { Board, MemoryRunner, mountGlacierShell, Orchestrator, type Entity, type PaneAt, type Refusal, type ShellWords } from '../../src/client/glacier/app'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { stopFailure } from '../../src/client/chat-copy'
import { Button } from '../../src/client/ui'
import { THREAD_WORDS } from './thread-words'

const thread = THREAD_WORDS

const words: ShellWords = {
  sidebar: 'Workspace', page: 'Page', pane: 'Orchestrator', skip: 'Skip to the page',
  screens: { home: 'Home', needs: 'Needs you', board: 'Board', plan: 'Plan', landings: 'Landings' },
  search: 'Search', agents: 'Agents', settings: 'Settings', keyboard: 'Keyboard map',
  orchestrator: 'Orchestrator', foldPane: 'Fold the orchestrator', openPane: 'Open the orchestrator', dockPane: 'Dock the orchestrator',
  closePane: 'Close', hideSidebar: 'Hide the sidebar', showSidebar: 'Show the sidebar', switchWorkspace: 'Switch workspace',
  back: 'Back', tabBar: 'Sections', more: 'More',
  palette: { go: 'Go to', tickets: 'Tickets', agents: 'Agents', workspaces: 'Workspaces', window: 'Window', openWorkspace: 'Open', focusComposer: 'Message the orchestrator' },
  help: { title: 'Keyboard map', close: 'Done', rebind: 'Change Shortcuts…' },
  keys: {
    palette: 'Search and run a command', composer: 'The orchestrator\'s composer, and back', pane: 'Fold or dock the orchestrator',
    sidebar: 'Show or hide the sidebar', workspace: 'Switch workspace', back: 'Back', settings: 'Settings', help: 'This map',
    region: 'Next region (Shift: previous)', go: 'Go to Needs you, Board, Plan, Landings',
  },
  count: n => `${n} waiting`,
  thread,
}

const BOARD_WORDS = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', emptyTitle: {}, empty: {} }

const query = new URL(location.href).searchParams
const state = query.get('state') ?? 'all'
const has = (...states: string[]) => state === 'all' || states.includes(state)
const now = Date.UTC(2026, 11, 8, 9, 40)
const min = 60_000
const at = (hh: number, mm: number) => Date.UTC(2026, 11, 8, hh, mm)

const SEAT = 't-orch'
const agent = (id: string, label: string, glyph: Entity<'agent'>['glyph'], rank: number, extra: Partial<Entity<'agent'>> = {}): Entity<'agent'> =>
  ({ id, v: 1, terminal: `t-${id}`, label, glyph, rank, workspace: 'w', ...extra })
const orchestrator: Entity<'agent'> = { id: 'orch', v: 1, terminal: SEAT, label: 'Orchestrator', glyph: has('question') ? 'ask' : 'run', rank: 0,
  orchestrator: true, workspace: 'w', urgent: has('question') || undefined, detail: has('question') ? 'ov-1747\'s agent asks: run the dead-hold test 50 times?' : undefined }
const builder = agent('a1743', 'The orchestrator pane', 'run', 4, { ticket: 'ov-1743', progress: 0.38, detail: 'ov-1743 · builder', line: 'ov-1743 is working' })
const agents: Entity<'agent'>[] = [
  ...(query.has('none') ? [] : [orchestrator]),
  agent('a1744', 'Lander · ov-1744', 'run', 1, { ticket: 'ov-1744', progress: 0.6 }),
  agent('a1751', 'Key screen layouts', 'done', 5, { ticket: 'ov-1751' }),
  ...(has('working') ? [builder] : []),
  agent('sh', 'Shell · main', 'todo', 9, { shell: true }),
]

let ord = 0
const row = (kind: Entity<'row'>['kind'], text: string, when: number, extra: Partial<Entity<'row'>> = {}): Entity<'row'> =>
  ({ id: `r${ord}`, v: 1, thread: SEAT, ord: ord++, kind, text, at: when, ...extra })
// Made in time order, as the runner's `ord` is.
const talk = (): Entity<'row'>[] => [
  row('turn', 'Morning. What happened overnight?', at(9, 12)),
  row('prose', 'Four tickets landed: ov-1745, ov-1731, ov-1737 and ov-1748. Main went red at 03:20 on a dead-hold test flake; ov-1748 traced it to ov-1734, not ov-1745, and main is green again. ov-1744 is in the gate now.', at(9, 12)),
]
const rows: Entity<'row'>[] = [
  ...(has('landing') ? [row('prose', 'Main is green again. The dead-hold test still needs a real fix, so I opened ov-1747 and it\'s next on the line.', at(5, 9))] : []),
  ...(state === 'first' ? [] : talk()),
  ...(has('talking') ? [
    row('turn', 'Why did ov-1736 fail the gate?', at(9, 14)),
    row('prose', 'The rust-tests job timed out in relay::connect after 30 s. That\'s the load problem ov-1725 raised the limit for, not ov-1736\'s change: its own tests passed on the first try. I\'d retry it after ov-1744 leaves the gate, when studio is quieter.', at(9, 14)),
  ] : []),
  ...(has('question') ? [
    row('turn', 'Good. Start the shell once the tokens land.', at(9, 20)),
    row('prose', 'ov-1742 starts when ov-1741 lands, and ov-1741 is waiting for your review. That\'s the first thing on your list.', at(9, 20)),
  ] : []),
  ...(has('working') ? [
    row('turn', 'Start ov-1743.', at(9, 30), { working: true }),
    row('tool', 'farcooler task start ov-1743', at(9, 30), { state: 'done' }),
    row('tool', 'Reading the gate log for ov-1744', at(9, 31), { state: 'run' }),
  ] : []),
]
/// What an agent writes and sends (ov-1895), as glacier_thread.rs `page` makes it of the runner's rows.
const REPLY = `## Gate results

ov-1736 **failed** and ov-1748 *landed*. The log is in \`gate/1736.log\`, and the run is [on GitHub](https://github.com/example/runs/1 "The run").

| Ticket | State | Minutes |
| --- | :---: | ---: |
| ov-1736 | failed | 31 |
| ov-1748 | landed | 12 |

1. Retry it when studio is quiet
2. Read [the script](file:///work/retry.sh) first, not [this](javascript:alert(1))

\`\`\`sh
farcooler gate retry ov-1736 --after ov-1744
\`\`\`

<script>alert(1)</script>

The graph:

![Load overnight](/work/load.png) ![Not sent](https://example.com/track.png)`
const file = (index: number, name: string, mime: string, size: string, extra: object = {}) =>
  ({ from: 'file', row: 'sent', index, name, mime, size, image: mime.startsWith('image/'), auto: true, fetchable: true, ...extra })
if (state === 'rich') {
  ord = 0
  rows.splice(0, rows.length, ...[
    row('turn', 'What is in this picture?', at(9, 10), { files: [{ from: 'image', row: 'asked', index: 0, name: 'Attached image 1', mime: 'image/png', size: '', image: true, auto: true, fetchable: true }] }),
    row('tool', 'List the gate logs', at(9, 11), { state: 'done', detail: { name: 'Bash', input: 'ls gate', result: Array.from({ length: 60 }, (_, i) => `${1700 + i}.log`).join('\n') } }),
    row('tool', 'retry.rs', at(9, 11), { state: 'done', detail: { name: 'Edit', diff: [['-let limit = 30;', '+let limit = 90;', ' run(limit)']] } }),
    row('tool', 'Nothing behind this one', at(9, 11), { state: 'done' }),
    row('files' as Entity<'row'>['kind'], 'The load overnight, and the log.', at(9, 12), { files: [
      file(0, 'load.png', 'image/png', '48 KB'), file(1, 'huge.png', 'image/png', '9 MB', { auto: false }),
      file(2, '1736.log', 'text/plain', '12 KB'), file(3, 'core.dump', 'application/octet-stream', '2 GB', { fetchable: false }),
    ] }),
    row('prose', REPLY, at(9, 13), { files: [file(0, 'load.png', 'image/png', '48 KB', { src: '/work/load.png' })] }),
  ] as Entity<'row'>[])
}
// A long thread, oldest first: the newest page comes with the topic, the rest is history paged in.
const long = Number(query.get('rows') ?? 0)
const history: Entity<'row'>[] = []
if (long) {
  ord = 0
  for (let i = 0; i < long; i++) {
    const kind = (['turn', 'prose', 'tool', 'tool', 'notice'] as const)[i % 5]
    history.push({ id: `h${i}`, v: 1, thread: SEAT, ord: ord++, kind, text: kind === 'prose' ? `Line ${i}: ${'the runner reads the board and the plan '.repeat(1 + (i % 4))}` : `Line ${i}`, at: now - (long - i) * 1000, ...(kind === 'tool' ? { state: 'done' as const } : {}) })
  }
}

/// A Needs you item as the core projects it: `buttons` are what answers it from here, `[id, title, marked]`.
function need(item: Partial<Entity<'need'>> & Pick<Entity<'need'>, 'id' | 'since' | 'text'>, buttons: [string, string, boolean?][] = []): Entity<'need'> {
  const title = item.ticket ?? item.who ?? item.text
  return {
    v: 1, runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: 0, key: title, title: item.text, about: '', body: item.text,
    counted: true, glyph: 'ask', ...item,
    answers: buttons.map(([id, title, marked]) => ({ id, title, ...(marked ? { marked, primary: true } : {}), press: { how: 'ask', terminal: SEAT, ask: item.id, option: id } })),
  }
}

const needs: Entity<'need'>[] = has('question') ? [need({
  id: 'n1747', workspace: 'w', ticket: 'ov-1747', since: now - 6 * min, who: 'ov-1747\'s agent asks',
  text: 'Run the dead-hold test 50 times on studio to confirm the fix?',
  detail: 'It takes about 25 minutes and holds the gate runner, so ov-1744\'s landing waits.',
}, [['run50', 'Run 50 times', true], ['run10', 'Run 10'], ['skip', 'Skip']]),
need({ id: 'n-review', workspace: 'w', ticket: 'ov-1741', since: now - 52 * min, text: 'ov-1741 is ready for review' })] : state === 'chrome' ? [need({
  id: 'n-chrome', workspace: 'w', since: now - min, who: 'claude asks', text: 'Claude wants to use your browser.',
}, [['chrome_off', 'Keep Browser Off'], ['chrome_on', 'Use My Browser']])] : []
const landings: Entity<'landing'>[] = has('landing') ? [
  { id: 'l1748', v: 1, workspace: 'w', ticket: 'ov-1748', text: 'ov-1748 landed on main', detail: '1 commit · 2 files · +85 −1 · checks passed', at: at(5, 8), time: '05:08' },
  { id: 'l1736', v: 1, workspace: 'w', ticket: 'ov-1736', text: 'ov-1736 failed the gate', detail: 'rust-tests timed out in relay::connect · split from ov-1744', at: at(5, 31), time: '05:31', failed: true },
] : []

const runner = new MemoryRunner()
/// A drawn graph, so a picture has a size and something to see.
async function graph(width: number, height: number): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(width, height)
  const pen = canvas.getContext('2d')!
  pen.fillStyle = '#f4f1ea'
  pen.fillRect(0, 0, width, height)
  pen.fillStyle = '#3f6fb5'
  for (let i = 0; i < 24; i++) pen.fillRect(width * (0.04 + i * 0.039), height * 0.9, width * 0.025, -height * (0.15 + 0.6 * Math.abs(Math.sin(i * 0.4))))
  return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())
}
if (state === 'rich') {
  const { files } = runner
  if (files) {
    files.set('image asked#0', await graph(320, 200))
    files.set('file sent#0', await graph(640, 360))
    files.set('file sent#1', await graph(1600, 1200))
    files.set('file sent#2', new TextEncoder().encode('<script>alert(1)</script>'))
    let go = (): void => {}
    runner.onFile = async () => {
      if (window.__pane.hold) await new Promise<void>(done => { const was = go; go = () => { was(); done() } })
      if (window.__pane.failFile) throw new Error('refused')
    }
    queueMicrotask(() => { window.__pane.release = () => { window.__pane.hold = false; go() } })
  }
}
runner.push({ kind: 'board', workspace: 'w' }, {
  group: { put: [{ id: 'doing', v: 1, title: 'In progress', tab: 'active', tabTitle: 'Active', order: 0 }] },
  ticket: { put: [1743, 1744, 1747, 1751].map((n, i) => ({ id: `ov-${n}`, v: 1, key: `ov-${n}`, title: `Ticket ${n}`, group: 'doing', since: now - i * 9 * min, rank: i })) },
})
if (query.get('ask') === 'b') needs.push(need({
  id: 'n-b', workspace: 'b', since: now - min, who: 'bi-9\'s agent asks', text: 'Charge the test card?',
}, [['yes', 'Charge it', true]]))
runner.push({ kind: 'needs' }, { need: { put: needs } })
runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: agents } })
runner.push({ kind: 'landings', workspace: 'w' }, { landing: { put: landings } })
if (long) {
  runner.keepHistory({ kind: 'thread', terminal: SEAT }, 'row', history.slice(0, -100))
  runner.push({ kind: 'thread', terminal: SEAT }, { row: { put: history.slice(-100) } })
} else runner.push({ kind: 'thread', terminal: SEAT }, { row: { put: rows } })
if (query.has('two')) {
  runner.push({ kind: 'agents', workspace: 'b' }, { agent: { put: [
    { id: 'orch-b', v: 1, terminal: 't-orch-b', label: 'Orchestrator', glyph: 'run', rank: 0, orchestrator: true, workspace: 'b' },
    { id: 'a9', v: 1, terminal: 't-a9', label: 'Invoices', glyph: 'run', rank: 1, workspace: 'b', line: 'bi-9 is working' },
  ] } })
  if (query.has('new')) runner.push({ kind: 'agents', workspace: 'c' }, { agent: { put: [
    { id: 'orch-c', v: 1, terminal: 't-orch-c', label: 'Orchestrator', glyph: 'run', rank: 0, orchestrator: true, workspace: 'c' },
  ] } })
  if (query.has('new')) runner.push({ kind: 'thread', terminal: 't-orch-c' }, { row: { put: [] } })
  runner.push({ kind: 'thread', terminal: 't-orch-b' }, { row: { put: [
    { id: 'b0', v: 1, thread: 't-orch-b', ord: 0, kind: 'turn', text: 'Start the invoices.', at: at(9, 0), working: true },
  ] } })
}
// The Agents list's first answer, held back: what the pane shows before it is read.
let answerAgents = (): void => {}
if (query.has('late')) {
  const open = runner.open.bind(runner)
  runner.open = (topic, cursor, deliver) => {
    if (topic.kind !== 'agents') return open(topic, cursor, deliver)
    let close = (): void => {}
    answerAgents = () => { close = open(topic, cursor, deliver) }
    return () => close()
  }
}
// What the runner does with a write: an answer drops the item, as needs_you_changed then would.
runner.onWrite = async write => {
  if (write.action === 'answer') {
    const what = window.__pane.refuseAnswer
    if (what) throw Object.assign(new Error('refused'), { code: 'conflict', what })
    runner.push({ kind: 'needs' }, { need: { drop: [write.need] } })
  }
  // Words left in the agent's box (ov-2235): only a message that names them goes, and they with it.
  if (write.action === 'say' && window.__pane.boxed) {
    const what = !write.over ? 'draft' : write.over.expected === window.__pane.boxed ? null : 'changed'
    if (what) throw Object.assign(new Error('refused'), { code: 'resource-conflict', what })
    window.__pane.boxed = runner.boxed = ''
  }
  if (write.action === 'say' && window.__pane.refuse) throw new Error('closed')
  if (write.action === 'say' && window.__pane.refuseSay) throw Object.assign(new Error('refused'), { code: 'conflict', what: window.__pane.refuseSay })
  if (write.action === 'stop' && window.__pane.refuseStop) throw new Error(String(window.__pane.refuseStop))
  return null
}

/// The core's sentence (crates/client answer_refusal.rs), as the app layer asks it for.
const notTaken = (r: Refusal) => r.what === 'not_delivered' ? 'Couldn’t reach the agent. Try again.' : ''

const age = (ms: number) => `${Math.max(1, Math.round((now - ms) / min))}m`

/// A failed Stop's sentence (chat-copy.ts), as the app layer asks it for.
const notStopped = (word: string) => stopFailure(word, 'studio')

/// Needs you as the page beside the pane: each question with its buttons, through the same action.
function NeedsPage(): ReactNode {
  const { actions } = useGlacier()
  const ids = useSelector(useCallback(s => [...s.server.need.byId.keys()].join(','), []))
  const all = useSelector(useCallback(s => s.server.need.byId, []))
  return (
    <section className="g-screen" data-page="needs">
      <header className="g-head"><h1>Needs you</h1></header>
      <div className="g-body" tabIndex={0} data-entry style={{ padding: 'var(--sp-4)' }} data-ids={ids}>
        {[...all.values()].map(need => (
          <article key={need.id} className="g-needs-item" data-need={need.id}>
            <p><strong>{need.who ?? need.ticket}</strong> {need.text}</p>
            {need.answers.map(({ id, title, press }, i) => press.how !== 'open' && <Button key={id} variant={i === 0 ? 'primary' : 'secondary'} onClick={() => void actions.answer(need.id, press)}>{title}</Button>)}
          </article>
        ))}
      </div>
    </section>
  )
}

function Page({ screen }: { screen: string }): ReactNode {
  if (screen === 'needs') return <NeedsPage />
  if (screen === 'board') return <Board workspace="w" title="Board" words={BOARD_WORDS} tab={null} onTab={() => {}} onOpen={() => {}} age={age} />
  return <section className="g-screen" data-page={screen}><header className="g-head"><h1>{words.screens[screen as 'plan']}</h1></header><div className="g-body" tabIndex={0} data-entry /></section>
}

function Pane({ at: where }: { at: PaneAt }): ReactNode {
  const { route, open } = where
  const openOnNeeds = useCallback((need: Entity<'need'>) => route.screen === 'needs' && (!route.ticket || route.ticket === need.ticket), [route])
  const onOpenNeeds = useCallback((need: Entity<'need'>) => open({ ...route, screen: 'needs', ticket: null, tab: null, agent: null }), [route, open])
  const onOpenLanding = useCallback((landing: Entity<'landing'>) => open({ ...route, screen: 'landings', ticket: landing.ticket ?? null, tab: null, agent: null }), [route, open])
  const onOpenAgent = useCallback((a: Entity<'agent'>) => { if (a.ticket) open({ ...route, ticket: a.ticket }) }, [route, open])
  return useMemo(() => <Orchestrator workspace={where.workspace} words={thread} label={words.orchestrator} openOnNeeds={openOnNeeds} onOpenNeeds={onOpenNeeds}
    onOpenLanding={onOpenLanding} onOpenAgent={onOpenAgent} age={age} notTaken={notTaken} notStopped={notStopped} />, [where.workspace, openOnNeeds, onOpenNeeds, onOpenLanding, onOpenAgent])
}

const host = document.getElementById('root')!
const mounted = mountGlacierShell(host, runner, {
  words,
  workspaces: [{ id: 'w', label: 'Far Cooler' }, ...(query.has('two') ? [{ id: 'b', label: 'Billing' }] : []), ...(query.has('new') ? [{ id: 'c', label: 'Docs' }] : [])],
  workspace: 'w',
  runner: { label: 'studio', detail: 'Runner studio, connected directly' },
  firstRun: state === 'first',
  page: route => <Page screen={route.screen} />,
  pane: (_mode, where) => <Pane at={where} />,
  onWorkspace: () => {},
  onSettings: () => {},
}, { storage: query.has('keep') ? localStorage : null })

declare global {
  interface Window { __pane: { ready: boolean; refuse: boolean; refuseAnswer: string; [key: string]: unknown } }
}
let steps = 0
window.__pane = {
  ready: true, refuse: false, refuseAnswer: '', runner, store: mounted.store, nav: mounted.nav,
  writes: () => runner.writes,
  fetched: () => runner.fetched,
  /// Each `say`'s files as `name mime image bytes`, which a write can't carry out of the page.
  sent: () => runner.writes.flatMap(write => write.action === 'say' ? [(write.files ?? []).map(f => `${f.name} ${f.mime} ${f.image} ${f.data.length}`)] : []),
  /// The words there can't be read, for `what`.
  hide: (what: string) => { runner.boxed = Object.assign(new Error('refused'), { code: 'resource-conflict', what }) },
  leave: (words: string, blocked?: string) => {
    window.__pane.boxed = runner.boxed = words
    if (blocked) runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: [{ ...orchestrator, v: 9, note: 'Box blocked', detail: blocked, urgent: true }] } })
  },
  takes: (limits: Partial<typeof runner.takes>) => { runner.takes = { ...runner.takes, ...limits } },
  /// Switch to another workspace, as the sidebar's switcher does.
  go(workspace: string) {
    mounted.update({ workspace })
  },
  read: () => answerAgents(),
  opens: () => runner.opens,
  /// The orchestrator starts or finishes its turn.
  work(on: boolean) {
    const at = rows.map(r => r.kind).lastIndexOf('turn')
    const next = { ...rows[at], v: rows[at].v + 1, working: on || undefined }
    rows[at] = next
    runner.push({ kind: 'thread', terminal: SEAT }, { row: { put: [next] } })
  },
  /// The orchestrator wakes itself (a background task's result): a turn
  /// nobody typed, marked as one, and the call it is on. `rest` ends it.
  wake(text = 'ov-1744 landed.') {
    runner.push({ kind: 'thread', terminal: SEAT }, { row: { put: [
      { id: 'wake', v: 1, thread: SEAT, ord: 900, kind: 'notice', turn: true, text, at: now, working: true },
      { id: 'wake-tool', v: 1, thread: SEAT, ord: 901, kind: 'tool', text: 'Reading what ov-1744 changed', at: now, state: 'run' },
    ] } })
  },
  rest(text = 'ov-1744 landed.') {
    runner.push({ kind: 'thread', terminal: SEAT }, { row: { put: [
      { id: 'wake', v: 2, thread: SEAT, ord: 900, kind: 'notice', turn: true, text, at: now },
      { id: 'wake-tool', v: 2, thread: SEAT, ord: 901, kind: 'tool', text: 'Reading what ov-1744 changed', at: now, state: 'done' },
    ] } })
  },
  /// Turns nobody typed, one after another, as the runner names them (ov-2229).
  quiet(...texts: string[]) {
    runner.push({ kind: 'thread', terminal: SEAT }, { row: { put: texts.map(text => (
      { id: `new${ord}`, v: 1, thread: SEAT, ord: ord++, kind: 'notice' as const, turn: true, quiet: { one: 'Check-in', many: 'check-ins' }, text, at: now }
    )) } })
  },
  /// Older history paged in above the first row, oldest first: a check-in where `quiet`, else an answer.
  before(from: number, ...put: { text: string; quiet?: boolean }[]) {
    runner.push({ kind: 'thread', terminal: SEAT }, { row: { put: put.map(({ text, quiet }, i) => (
      { id: `old${from + i}`, v: 1, thread: SEAT, ord: from + i, text, at: 1000 + from + i, ...(quiet ? { kind: 'notice' as const, turn: true, quiet: { one: 'Check-in', many: 'check-ins' } } : { kind: 'prose' as const }) }
    )) } })
  },
  /// The started agent moves on: its glyph fills and its words change, in place.
  step(progress: number, line: string) {
    steps++
    runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: [{ ...builder, v: builder.v + steps, progress, line }] } })
  },
  /// A new row at the bottom of the thread.
  /// A call at the bottom of the thread, with a long answer behind it.
  call(result: string) {
    runner.push({ kind: 'thread', terminal: SEAT }, { row: { put: [{ id: `new${ord}`, v: 1, thread: SEAT, ord: ord++, kind: 'tool', text: 'Read a long file', state: 'done', detail: { name: 'Read', result }, at: now }] } })
  },
  append(text: string) {
    runner.push({ kind: 'thread', terminal: SEAT }, { row: { put: [{ id: `new${ord}`, v: 1, thread: SEAT, ord: ord++, kind: 'prose', text, at: now }] } })
  },
}
