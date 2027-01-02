/// Glacier's frame in a page (ov-1742), over an in-memory runner, with the
/// Far Cooler content ov-1751 drew: the Board of ov-1751's mock, Needs you
/// (ov-1755), the agents in the sidebar, the orchestrator's pane.
/// frame-part.mjs, needs-part.mjs, landings-part.mjs and plan-part.mjs drive `window.__frame`. The words and the projections of tickets, groups and
/// agents stand in for the core's, as the budget fixture does (ARCHITECTURE.md).


import { useCallback } from 'react'

import { Board, Landings, MemoryRunner, mountGlacierShell, Needs, Plan, Thread, type Route, type ShellWords } from '../../src/client/glacier/app'
import type { Entity, Outcome, Repair } from '@farcooler/glacier-core/protocol/messages'
import { gate, history, landings, LANDINGS_WORDS, REPAIRS, RETRIED } from './landings-fixture'
import { emptySections, linked, longNext, nextSection, oldSections, PLAN_WORDS, planRows, planSections } from './plan-fixture'
import { THREAD_WORDS } from './thread-words'
import type { TicketHarness } from './ticket-frame'

/// The Board's words, as the core's `glacierBoardWords` says them.
const BOARD_WORDS = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', noMatchTitle: 'No matches', emptyTitle: { active: 'No tickets in play', backlog: 'No backlog', done: 'Nothing done yet' }, empty: { active: 'Nothing is waiting, running or queued.', backlog: 'The backlog is empty.', done: 'Nothing has landed yet.' }, columns: { key: 'Ticket', title: 'Title', now: 'Now', agent: 'Agent', since: 'Since' } }

const words: ShellWords = {
  sidebar: 'Workspace', page: 'Page', pane: 'Orchestrator', skip: 'Skip to the page',
  screens: { home: 'Home', needs: 'Needs you', board: 'Board', plan: 'Plan', landings: 'Landings' },
  search: 'Search', agents: 'Agents', settings: 'Settings', keyboard: 'Keyboard map',
  orchestrator: 'Orchestrator', foldPane: 'Fold the orchestrator', openPane: 'Open the orchestrator', dockPane: 'Dock the orchestrator',
  closePane: 'Close', hideSidebar: 'Hide the sidebar', showSidebar: 'Show the sidebar', switchWorkspace: 'Switch workspace',
  back: 'Back', tabBar: 'Sections', more: 'More',
  palette: { go: 'Go to', tickets: 'Tickets', agents: 'Agents', workspaces: 'Workspaces', window: 'Window', openWorkspace: 'Open', focusComposer: 'Message the orchestrator', tools: 'Workspace' },
  help: { title: 'Keyboard map', close: 'Done', rebind: 'Change Shortcuts…' },
  keys: {
    palette: 'Search and run a command', composer: 'The orchestrator\'s composer, and back', pane: 'Fold or dock the orchestrator',
    sidebar: 'Show or hide the sidebar', workspace: 'Switch workspace', back: 'Back', settings: 'Settings', help: 'This map',
    region: 'Next region (Shift: previous)', go: 'Go to Needs you, Board, Plan, Landings',
  },
  runner: 'Runner',
  lost: n => `${n} lost terminals`,
  count: n => `${n} waiting`,
  thread: THREAD_WORDS,
  needs: {
    title: 'Needs you', label: 'Waiting on you', emptyTitle: 'All caught up', empty: 'Nothing is waiting on you.', opening: 'Reading what is waiting…',
    reply: 'Reply…', replyLabel: 'Your reply', send: 'Send', cancel: 'Cancel', openTicket: 'Open the ticket (Enter)', onGitHub: 'View on GitHub',
    answering: 'Sending…', refused: 'That answer didn’t reach the runner. The item is back.',
    gone: 'The item you had open is no longer waiting. Choose another to open it.',
    keys: 'J / K move · 1–9 answer · R reply · Enter opens the ticket or pull request',
    ages: { now: 'now', m: '{n}m', h: '{n}h', d: '{n}d' }, tab: 'Far Cooler', tabCount: '({n}) Far Cooler',
  },
}

const now = Date.UTC(2026, 11, 8, 9, 40)
const min = 60_000
/// Glyph and tooltip by group, as crates/client's glacier_board picks them.
const LOOK: Record<string, [NonNullable<Entity<'ticket'>['glyph']>, string]> = {
  needs: ['ask', 'Needs you'], progress: ['run', 'In progress'], next: ['todo', 'Up next'], landed: ['done', 'Landed'],
  backlog: ['todo', 'Backlog'], done: ['done', 'Landed'], cancelled: ['fail', 'Canceled'],
}
const ticket = (n: number, title: string, group: string, ago: number, rank: number, agent?: string): Entity<'ticket'> => {
  const [glyph, state] = LOOK[group]
  return { id: `ov-${n}`, v: 1, key: `ov-${n}`, title, group, since: now - ago * min, rank, agent, glyph, detail: agent ? `${state} · ${agent}` : state, workspace: 'w' }
}
const group = (id: string, title: string, tab: string, tabTitle: string, order: number): Entity<'group'> => ({ id, v: 1, title, tab, tabTitle, order })
const groups: Entity<'group'>[] = [
  group('needs', 'Needs you', 'active', 'Active', 0),
  group('progress', 'In progress', 'active', 'Active', 1),
  group('next', 'Up next', 'active', 'Active', 2),
  group('landed', 'Landed today', 'active', 'Active', 3),
  group('backlog', 'Backlog', 'backlog', 'Backlog', 4),
  group('done', 'Done', 'done', 'Done', 5),
  group('cancelled', 'Canceled', 'done', 'Done', 6),
]
const tickets = [
  ticket(1747, 'Tests: the dead-hold test stops flaking on a loaded host', 'needs', 6, 0, 'Claude'),
  ticket(1742, 'Web: the Glacier shell, sidebar and keyboard map', 'needs', 14, 1, 'Claude'),
  ticket(1741, 'Web: Glacier tokens and components', 'needs', 52, 2),
  ticket(1743, 'Web: the orchestrator pane, its questions and landings', 'progress', 38, 0, 'Claude'),
  ticket(1751, 'Design: the layout of the key screens and the orchestrator', 'progress', 75, 1, 'Codex'),
  ticket(1744, 'Gate: one compile serves the binaries and the tests', 'progress', 60, 2, 'Claude'),
  ticket(1738, 'Engine: give the long-board test the gate\'s ten minutes', 'next', 1500, 0),
  ticket(1739, 'Web: a long typed message arrives as typed, not as a paste', 'next', 1600, 1),
  ticket(1726, 'Cache: prune local crates in Cargo 1.100\'s layout', 'next', 3000, 2),
  ticket(1748, 'Main\'s red is a dead-hold test flake from ov-1734, not ov-1745', 'landed', 272, 0),
  ticket(1745, 'Landing: retry candidates\' CI like main\'s', 'landed', 410, 1),
  ticket(1731, 'Tests: the hold keeps reaping after its agent exits', 'landed', 394, 2),
  ticket(1737, 'Tests: the many-accounts connect test passes under load', 'landed', 420, 3),
]
/// The Done tab: 1,500 finished tickets, newest first, the newest 100 with
/// the tab and the rest a page at a time as the list nears its end.
const DONE_TITLES = ['Web: the plan reads only what moved', 'Runner: task.list sends a summary form', 'Engine: a landing retries its CI once',
  'Tests: the hold keeps reaping', 'Gate: the wasm module builds once', 'Cache: prune the registry index']
const finished = Array.from({ length: 1500 }, (_, i) =>
  ticket(1700 - i, DONE_TITLES[i % DONE_TITLES.length], i % 11 === 10 ? 'cancelled' : 'done', 1440 + i * 97, 1e13 - (now - (1440 + i * 97) * min)))
const backlog = Array.from({ length: 40 }, (_, i) => ticket(1800 + i, `Idea ${i + 1}: ${DONE_TITLES[(i + 2) % DONE_TITLES.length].toLowerCase()}`, 'backlog', 5000 + i * 300, i))
const agent = (id: string, label: string, glyph: Entity<'agent'>['glyph'], rank: number, extra: Partial<Entity<'agent'>> = {}): Entity<'agent'> =>
  ({ id, v: 1, terminal: `t-${id}`, label, glyph, rank, ...extra })
const agents: Entity<'agent'>[] = [
  agent('orch', 'Orchestrator', 'ask', 0, { orchestrator: true, urgent: true, detail: 'ov-1747\'s agent asks: run the dead-hold test 50 times?' }),
  agent('a1744', 'Lander · ov-1744', 'run', 1, { ticket: 'ov-1744', progress: 0.6, detail: 'ov-1744 · lander' }),
  agent('a1747', 'Dead-hold test flake', 'ask', 2, { ticket: 'ov-1747', detail: 'ov-1747 · builder', calm: 'run', doing: 'Waiting for your answer', calmDoing: 'Building' }),
  agent('a1742', 'The Glacier shell', 'ask', 3, { ticket: 'ov-1742', detail: 'ov-1742 · builder', calm: 'run' }),
  agent('a1743', 'The orchestrator pane', 'run', 4, { ticket: 'ov-1743', progress: 0.38, detail: 'ov-1743 · builder', doing: 'Building · step 3 of 8', harness: 'Claude · Opus' }),
  agent('a1751', 'Key screen layouts', 'run', 5, { ticket: 'ov-1751', progress: 0.75, detail: 'ov-1751 · designer' }),
  agent('sh', 'Shell · main', 'todo', 9, { shell: true }),
]
const thread: Entity<'row'>[] = [
  ['turn', 'Morning. What happened overnight?'],
  ['prose', 'Four tickets landed: ov-1745, ov-1731, ov-1737 and ov-1748. Main went red at 03:20 on a dead-hold test flake from ov-1734, not ov-1745; it is green again.'],
  ['notice', 'ov-1748 landed on main · 1 commit · 2 files'],
  ['turn', 'Good. Start the shell.'],
  ['prose', 'ov-1742 starts when ov-1741 lands, and it is waiting for review. That is the first thing on your list.'],
  ['ask', 'ov-1747\'s agent asks: run the dead-hold test 50 times on studio? It takes about 25 minutes and holds the landing queue.'],
].map(([kind, text], i) => ({ id: `r${i}`, v: 1, thread: 't-orch', ord: i, kind: kind as Entity<'row'>['kind'], text }))
/// ov-1751's Needs you, as the core projects it (glacier_shell::needs): a
/// decision, an ask, a review, a workflow draft, and the runner's own item.
const need = (id: string, rank: number, ago: number, extra: Partial<Entity<'need'>> & Pick<Entity<'need'>, 'key' | 'title' | 'about' | 'body'>): Entity<'need'> =>
  ({ id, v: 1, text: extra.body, ...(extra.answers ? { who: `${extra.key}'s agent asks` } : {}), runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank, since: now - ago * min, counted: true, glyph: 'ask', answers: [], ...extra })
const decide = (task: string, body: string) => ({ how: 'decide' as const, task, body })
const needs: Entity<'need'>[] = [
  need('decision:ov-1747', 0, 6, {
    key: 'ov-1747', title: 'Run the dead-hold test 50 times on studio?', about: 'Decision on', ticket: 'ov-1747', task: 't1747',
    ticketTitle: 'Tests: the dead-hold test stops flaking on a loaded host', terminal: 't-a1747',
    body: 'The fix makes the hold wait for tmux to reap its child before the test checks it. On a loaded host the old test failed about one run in eight, so 50 clean runs would show the fix holds. It takes about 25 minutes on studio and holds the gate runner, so ov-1744\'s landing waits.',
    answers: [
      { id: 'Run 50 times', title: 'Run 50 times', primary: true, press: decide('t1747', 'Run 50 times') },
      { id: 'Run 10', title: 'Run 10', press: decide('t1747', 'Run 10') },
      { id: 'Skip', title: 'Skip', press: decide('t1747', 'Skip') },
    ],
    reply: { task: 't1747' },
  }),
  need('ask:1742', 1, 14, {
    key: 'ov-1742', title: 'Asks to run npm --prefix services/web install lucide-static', about: 'Asks to run on', ticket: 'ov-1742', task: 't1742',
    ticketTitle: 'Web: the Glacier shell, sidebar and keyboard map', terminal: 't-a1742',
    body: 'Bash: npm --prefix services/web install lucide-static',
    answers: [
      { id: 'allow', title: 'Allow', primary: true, press: { how: 'ask', terminal: 't-a1742', ask: 'ask-1742', option: 'allow' } },
      { id: 'deny', title: 'Deny', destructive: true, press: { how: 'ask', terminal: 't-a1742', ask: 'ask-1742', option: 'deny' } },
      { id: 'open', title: 'Open', press: { how: 'open', terminal: 't-a1742' } },
    ],
  }),
  need('review:ov-1741', 2, 52, {
    key: 'ov-1741', title: 'Ready for review: Glacier tokens and components', about: 'Ready for review on', ticket: 'ov-1741', task: 't1741',
    ticketTitle: 'Web: Glacier tokens and components', meta: '+1,140 −612', body: 'Ready for review',
  }),
  need('decision:ov-1760', 3, 95, {
    key: 'ov-1760', title: 'Approve a workflow change: Coding workflow: add the budget check to the gate', about: 'Workflow draft on',
    ticket: 'ov-1760', task: 't1760', ticketTitle: 'Workflow draft',
    body: 'Coding workflow: add the budget check to the gate\n\nAnswer `approve 4f2a9c` to publish it, or `decline`.',
    answers: [
      { id: 'approve 4f2a9c', title: 'Approve', primary: true, press: decide('t1760', 'approve 4f2a9c') },
      { id: 'decline', title: 'Decline', destructive: true, press: decide('t1760', 'decline') },
    ],
  }),
  need('login', 4, 180, {
    key: 'studio', title: 'Claude sign-in expires in 2 days; new agents will stop starting', about: 'Claude sign-in',
    body: 'Claude sign-in expires in 2 days; new agents will stop starting.', group: 'runner', groupTitle: 'Runner', groupOrder: 3, headed: true,
  }),
]

const runner = new MemoryRunner()
/// ticket-glacier-part.mjs's page brings a ticket's page with it (ticket-frame.tsx), and the wasm core that needs.
const ticketPage = (window as unknown as { __ticketFrame?: TicketHarness }).__ticketFrame
runner.push({ kind: 'board', workspace: 'w' }, { group: { put: groups }, ticket: { put: tickets } })
/// The other workspace's Board, for a switch.
runner.push({ kind: 'board', workspace: 'x' }, { group: { put: groups }, ticket: { put: [{ ...ticket(12, 'Side project: one thing queued', 'next', 30, 0), workspace: 'x' }] } })
runner.push({ kind: 'board', workspace: 'w', tab: 'backlog' }, { ticket: { put: backlog } })
/// `?done=short`: a Done tab whose first page fits the window (12 done), with
/// 18 canceled behind it. `?done=canceled`: no done ticket at all; a page of
/// tickets that landed today (drawn on the first tab, so it adds no Done row),
/// then the 18 canceled.
const query = new URL(location.href).searchParams
const cancelled = Array.from({ length: 18 }, (_, i) => ticket(1600 - i, `Dropped ${i + 1}`, 'cancelled', 3000 + i, i))
const landedToday = Array.from({ length: 200 }, (_, i) => ticket(2000 + i, `Landed ${i + 1}`, 'landed', 30 + i, 10 + i))
const DONE: Record<string, [first: Entity<'ticket'>[], oldestFirst: Entity<'ticket'>[]]> = {
  full: [finished.slice(0, 100), finished.slice(100).reverse()],
  short: [finished.filter(t => t.group === 'done').slice(0, 12), [...cancelled].reverse()],
  canceled: [[], [...cancelled, ...landedToday]],
}
const [doneFirst, doneRest] = DONE[query.get('done') ?? 'full']
runner.keepHistory({ kind: 'board', workspace: 'w', tab: 'done' }, 'ticket', doneRest)
runner.push({ kind: 'board', workspace: 'w', tab: 'done' }, { ticket: { put: doneFirst } })
runner.push({ kind: 'needs' }, { need: { put: needs } })
/// Every ticket of the board, as the palette's `search` topic has them (ov-1897). `?large=N` adds N finished ones,
/// for how long a keystroke takes.
const LARGE = Array.from({ length: Number(query.get('large') ?? 0) }, (_, i) =>
  ticket(10_000 + i, `${DONE_TITLES[i % DONE_TITLES.length]}, round ${i} of the long board`, 'done', 2000 + i, i))
runner.push({ kind: 'search', workspace: 'w' }, { found: { put: [...tickets, ...finished, ...backlog, ...LARGE] } })
// What taking a write answers, as the push transport does: an answered item is gone.
runner.onWrite = async write => write.action === 'answer' ? { type: 'delta', topic: 'needs', from: '', cursor: '', changes: { need: { drop: [write.need] } } } : null
runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: agents } })
/// Landings (ov-1759): ov-1751's page, with 400 older ones behind it. `?landings=none` has none.
const LANDED = query.get('landings') === 'none' ? [] : landings(now)
runner.push({ kind: 'landings', workspace: 'w' }, { landingRow: { put: LANDED } })
if (LANDED.length) runner.keepHistory({ kind: 'landings', workspace: 'w' }, 'landingRow', history(now, 400))
/// Each repair sent, and what the next one answers (null: the runner never does).
const repaired: { landing: string; kind: string | null; reason?: string }[] = []
let answer: Outcome | null = RETRIED
Object.assign(runner, {
  repairs: async ({ landing }: { landing: string }) => REPAIRS[landing],
  repair: async ({ landing }: { landing: string }, repair: Repair | null, reason?: string) => {
    repaired.push({ landing, kind: repair?.kind ?? null, ...(reason === undefined ? {} : { reason }) })
    if (!answer) throw new Error('lost')
    return answer
  },
})
/// The Plan (ov-1758): ov-1751's page. `?plan=long` has 400 tickets in Next, `none` nothing, and `old` a runner
/// without the read.
const PLAN = { kind: 'plan', workspace: 'w' } as const
const planKind = query.get('plan')
const planned = planKind === 'none' || planKind === 'old' ? [] : planRows(now)
runner.push(PLAN, { planSection: { put: planKind === 'none' ? emptySections() : planKind === 'old' ? oldSections() : planSections() }, planRow: { put: planned } })
if (planKind === 'long') {
  runner.push(PLAN, { planSection: { put: [nextSection(400, true)] }, planRow: { put: longNext(5, 50) } })
  runner.keepHistory(PLAN, 'planRow', longNext(50, 400).reverse())
  const { older } = runner
  runner.older = async (topic, before) => {
    const page = await older.call(runner, topic, before)
    // The core says whether there is more, on the section.
    if (topic.kind === 'plan') page.changes.planSection = { put: [nextSection(400, page.more !== null, 3 + runner.opens + Number(before))] }
    return page
  }
}
/// What the next change on the Plan is refused with, or null to take it.
let refusePlan: { message: string; code?: string } | null = null
/// How long after a move is taken the Plan's read of it arrives. The write is done when it has, as PushTransport's is.
let lagPlan = 0
const takeRest = runner.onWrite
runner.onWrite = async write => {
  if (write.action !== 'keep' && write.action !== 'keepAll' && write.action !== 'next' && write.action !== 'moveTicket' && write.action !== 'moveTheme') return takeRest(write)
  if (lagPlan && (write.action === 'moveTicket' || write.action === 'moveTheme')) await new Promise(done => setTimeout(done, lagPlan))
  if (refusePlan) throw Object.assign(new Error(refusePlan.message), { code: refusePlan.code })
  if (write.action === 'next') changePlan(write.initiative, { sub: `Next: ${write.text}`, edit: write.text })
  if (write.action === 'moveTicket') movePlan(`p-${write.ticket.slice(2)}`, `p-${write.anchor.slice(2)}`, write.after)
  if (write.action === 'moveTheme') {
    const other = planned.find(row => row.section === 'w:initiatives' && row.rank === write.to - 1)!
    movePlan(write.initiative, other.id, planned.find(row => row.id === write.initiative)!.rank < other.rank)
  }
  return null
}
/// Put a row before another of its section, or after it, as the runner's next read would say it.
function movePlan(id: string, anchor: string, after: boolean): void {
  const moved = planned.find(row => row.id === id)!
  const rows = planned.filter(row => row.section === moved.section && row !== moved).sort((a, b) => a.rank - b.rank)
  rows.splice(rows.findIndex(row => row.id === anchor) + (after ? 1 : 0), 0, moved)
  for (const row of linked(rows.map((each, rank) => ({ ...each, rank })))) {
    const at = planned.findIndex(each => each.id === row.id)
    planned[at] = { ...row, v: row.v + 1 }
  }
  runner.push(PLAN, { planRow: { put: planned.filter(row => row.section === moved.section) } })
}
function changePlan(id: string, change: Partial<Entity<'planRow'>>): void {
  const at = planned.findIndex(row => row.id === id)
  planned[at] = { ...planned[at], v: planned[at].v + 1, ...change }
  runner.push(PLAN, { planRow: { put: [planned[at]] } })
}
runner.push({ kind: 'thread', terminal: 't-orch' }, { row: { put: thread } })
ticketPage?.push(runner, now)

/// A row's age, as crates/client's glacier_board::age says it, from the mock's
/// moment: it moves on as the page's own clock does.
const opened = Date.now()
const age = (ms: number): string => {
  const m = Math.max(0, Math.floor((now + (Date.now() - opened) - ms) / min))
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h`
  if (m < 20160) return `${Math.floor(m / 1440)}d`
  if (m < 525600) return `${Math.floor(m / 10080)}w`
  return `${Math.floor(m / 525600)}y`
}
const host = document.getElementById('root')!

/// The host's clock, at ov-1751's moment until a check moves it (`window.__frame.pass`).
let time = now
const ticks = new Set<() => void>()
const clock = { read: () => time, subscribe: (tell: () => void) => { ticks.add(tell); return () => ticks.delete(tell) } }

/// A commit's changes were asked for.
const record = (commit: { key: string }): void => { (window as unknown as { __frame: { opened: string[] } }).__frame.opened.push(`changes ${commit.key}`) }

const openPlanned = (ticket: { key: string }): void => { (window as unknown as { __frame: { opened: string[] } }).__frame.opened.push(`ticket ${ticket.key}`) }
const planNotTaken = (refusal: { code?: string }, what: string): string => `${what}: ${refusal.code ?? 'lost'}`

function Page({ route, narrow, phone }: { route: Route; narrow: boolean; phone: boolean }) {
  const { screen } = route
  const holdPane = useCallback((hold: boolean) => mounted.actions.holdPane(hold), [])
  if (screen === 'board' && route.ticket && ticketPage) {
    return <ticketPage.Frame route={route} nav={mounted.nav} phone={narrow} thread={words.thread!} age={age} holdPane={holdPane} />
  }
  if (screen === 'board') {
    return <Board workspace={route.workspace ?? 'w'} title="Board" words={BOARD_WORDS} tab={route.tab} narrow={narrow} age={age}
      onTab={tab => mounted.nav.go({ ...route, tab })} onOpen={ticket => mounted.nav.go({ ...route, ticket, tab: null, agent: null })} />
  }
  if (screen === 'needs') {
    const record = (what: string) => (window as unknown as { __frame: { opened: string[] } }).__frame.opened.push(what)
    return <Needs words={words.needs} clock={clock} onTicket={need => record(`ticket ${need.task}`)} onChanges={need => record(`changes ${need.task}`)} ticketHref={need => `?view=board&ticket=${need.task}`}
      onTerminal={terminal => record(`terminal ${terminal}`)} canOpen={need => !need.runner} />
  }
  if (screen === 'landings') {
    return <Landings workspace={route.workspace ?? 'w'} title="Landings" words={LANDINGS_WORDS} age={age} narrow={narrow} onChanges={record} />
  }
  if (screen === 'plan') {
    return <Plan workspace={route.workspace ?? 'w'} title="Plan" words={PLAN_WORDS} age={age} narrow={narrow} onTicket={openPlanned} notTaken={planNotTaken} />
  }
  return (
    <section className="g-screen" data-page={screen}>
      <header className="g-head"><h1>{words.screens[screen as 'needs']}</h1></header>
      <div className="g-body" tabIndex={0} data-entry style={{ padding: 'var(--sp-4)' }}>{words.screens[screen as 'needs']}</div>
    </section>
  )
}

const mounted = mountGlacierShell(host, runner, {
  words,
  workspaces: [{ id: 'w', label: 'Far Cooler' }, { id: 'x', label: 'Side project' }],
  workspace: 'w',
  runner: { label: 'studio', detail: 'Runner studio, connected directly' },
  firstRun: query.has('first'),
  page: (route, at) => <Page route={route} narrow={at.narrow} phone={at.phone} />,
  pane: (_mode, at) => (
    <>
      {/* As the app wires the pane: while Needs you shows, its questions are one line each. */}
      <div className="g-body"><Thread terminal="t-orch" label="Orchestrator" words={words.thread} openOnNeeds={need => at.route.screen === 'needs' || (at.route.screen === 'board' && need.ticket === at.route.ticket)} /></div>
      <form className="g-composer" onSubmit={event => event.preventDefault()}>
        <textarea data-composer rows={2} placeholder="Message the orchestrator" aria-label="Message the orchestrator" />
      </form>
    </>
  ),
  onWorkspace: id => { ;(window as unknown as { __frame: { workspaceAsked: string } }).__frame.workspaceAsked = id },
  onSettings: () => { ;(window as unknown as { __frame: { settingsAsked: number } }).__frame.settingsAsked++ },
})

Object.assign(window, {
  __frame: {
    ready: true, told: ticketPage?.told, nav: mounted.nav, store: mounted.store, update: mounted.update, runner, workspaceAsked: '', settingsAsked: 0, opened: [] as string[],
    /// The clock moves on by `ms`, and says so.
    pass(ms: number) { time += ms; for (const tell of [...ticks]) tell() },
    /// Another item, as the runner's next list would bring it.
    addNeed(id: string, rank: number, extra: Partial<Entity<'need'>>) {
      runner.push({ kind: 'needs' }, { need: { put: [need(id, rank, 0, { key: 'ov-9', title: id, about: 'Blocked on', body: id, ...extra })] } })
    },
    /// An item leaves the list with no answer from this page: another device answered it.
    dropNeed(id: string) {
      runner.push({ kind: 'needs' }, { need: { drop: [id] } })
    },
    /// n more agents, for the sidebar's list.
    addAgents(n: number) {
      runner.push({ kind: 'agents', workspace: 'w' }, {
        agent: { put: Array.from({ length: n }, (_, i) => agent(`extra${i}`, `Agent ${i}`, 'run', 20 + i, { ticket: `ov-9${i}` })) },
      })
    },
    repaired, changePlan,
    refusePlan(next: { message: string; code?: string } | null) { refusePlan = next },
    lagPlan(ms: number) { lagPlan = ms },
    /// The first ticket of Next starts: the one row moves to Running now.
    startNext() { changePlan('p-ov-1747', { section: 'w:running', rank: 3, glyph: 'run', progress: 0.1, sub: 'Builder · step 1 of 8, build' }) },
    answerRepair(next: Outcome | null) { answer = next },
    /// The gate moves to its `at`th step, as one event.
    stepGate(at: number) { runner.push({ kind: 'landings', workspace: 'w' }, { landingRow: { put: [gate(now, at)] } }) },
    /// A new title for one ticket of the Board's first tab, as one delta.
    renameTicket(key: string, title: string) {
      const at = tickets.findIndex(t => t.key === key)
      tickets[at] = { ...tickets[at], v: tickets[at].v + 1, title }
      runner.push({ kind: 'board', workspace: 'w' }, { ticket: { put: [tickets[at]] } })
    },
    changeAgent(id: string, glyph: Entity<'agent'>['glyph']) {
      const held = agents.find(a => a.id === id)!
      runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: [{ ...held, v: held.v + 1, glyph }] } })
    },
  },
})
