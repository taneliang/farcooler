/// Glacier's frame in a page (ov-1742), over an in-memory runner, with the
/// Far Cooler content ov-1751 drew: the Board of ov-1751's mock, the agents
/// in the sidebar, the orchestrator's pane. frame-check.mjs drives
/// `window.__frame`. The words and the projections of tickets, groups and
/// agents stand in for the core's, as the budget fixture does (ARCHITECTURE.md).


import { Board, MemoryRunner, mountGlacierShell, Thread, type ShellWords } from '../../src/client/glacier/app'
import type { Entity } from '../../src/client/glacier/protocol/messages'

/// The Board's words, as the core's `glacierBoardWords` says them.
const BOARD_WORDS = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', empty: {} }

const words: ShellWords = {
  sidebar: 'Workspace', page: 'Page', pane: 'Orchestrator', skip: 'Skip to the page',
  screens: { home: 'Home', needs: 'Needs you', board: 'Board', plan: 'Plan', landings: 'Landings' },
  search: 'Search', agents: 'Agents', settings: 'Settings', keyboard: 'Keyboard map',
  orchestrator: 'Orchestrator', foldPane: 'Fold the orchestrator', openPane: 'Open the orchestrator', dockPane: 'Dock the orchestrator',
  closePane: 'Close', hideSidebar: 'Hide the sidebar', showSidebar: 'Show the sidebar', switchWorkspace: 'Switch workspace',
  back: 'Back', tabBar: 'Sections',
  palette: { go: 'Go to', agents: 'Agents', workspaces: 'Workspaces', window: 'Window', openWorkspace: 'Open', focusComposer: 'Message the orchestrator', tools: 'Workspace' },
  help: { title: 'Keyboard map', close: 'Done' },
  keys: {
    palette: 'Search and run a command', composer: 'The orchestrator\'s composer, and back', pane: 'Fold or dock the orchestrator',
    sidebar: 'Show or hide the sidebar', workspace: 'Switch workspace', back: 'Back', settings: 'Settings', help: 'This map',
    region: 'Next region (Shift: previous)', go: 'Go to Needs you, Board, Plan, Landings',
  },
  runner: 'Runner',
  lost: n => `${n} lost terminals`,
  count: n => `${n} waiting`,
}

const now = Date.UTC(2026, 11, 8, 9, 40)
const min = 60_000
const ticket = (n: number, title: string, group: string, ago: number, rank: number, agent?: string): Entity<'ticket'> =>
  ({ id: `ov-${n}`, v: 1, key: `ov-${n}`, title, group, since: now - ago * min, rank, agent })
const groups: Entity<'group'>[] = [
  { id: 'needs', v: 1, title: 'Needs you', tab: 'active', tabTitle: 'Active', order: 0 },
  { id: 'doing', v: 1, title: 'In progress', tab: 'active', tabTitle: 'Active', order: 1 },
  { id: 'next', v: 1, title: 'Up next', tab: 'active', tabTitle: 'Active', order: 2 },
  { id: 'landed', v: 1, title: 'Landed today', tab: 'active', tabTitle: 'Active', order: 3 },
]
const tickets = [
  ticket(1747, 'Tests: the dead-hold test stops flaking on a loaded host', 'needs', 6, 0),
  ticket(1742, 'Web: the Glacier shell, sidebar and keyboard map', 'needs', 14, 1),
  ticket(1741, 'Web: Glacier tokens and components', 'needs', 52, 2),
  ticket(1743, 'Web: the orchestrator pane, its questions and landings', 'doing', 38, 0),
  ticket(1751, 'Design: the layout of the key screens and the orchestrator', 'doing', 75, 1),
  ticket(1744, 'Gate: one compile serves the binaries and the tests', 'doing', 60, 2),
  ticket(1738, 'Engine: give the long-board test the gate\'s ten minutes', 'next', 190, 0),
  ticket(1739, 'Web: a long typed message arrives as typed, not as a paste', 'next', 240, 1),
  ticket(1726, 'Cache: prune local crates in Cargo 1.100\'s layout', 'next', 300, 2),
  ticket(1748, 'Main\'s red is a dead-hold test flake from ov-1734, not ov-1745', 'landed', 272, 0),
  ticket(1745, 'Landing: retry candidates\' CI like main\'s', 'landed', 410, 1),
  ticket(1731, 'Tests: the hold keeps reaping after its agent exits', 'landed', 394, 2),
]
const agent = (id: string, label: string, glyph: Entity<'agent'>['glyph'], rank: number, extra: Partial<Entity<'agent'>> = {}): Entity<'agent'> =>
  ({ id, v: 1, terminal: `t-${id}`, label, glyph, rank, ...extra })
const agents: Entity<'agent'>[] = [
  agent('orch', 'Orchestrator', 'ask', 0, { orchestrator: true, urgent: true, detail: 'ov-1747\'s agent asks: run the dead-hold test 50 times?' }),
  agent('a1744', 'Lander · ov-1744', 'run', 1, { ticket: 'ov-1744', progress: 0.6, detail: 'ov-1744 · lander' }),
  agent('a1747', 'Dead-hold test flake', 'ask', 2, { ticket: 'ov-1747', detail: 'ov-1747 · builder' }),
  agent('a1742', 'The Glacier shell', 'ask', 3, { ticket: 'ov-1742', detail: 'ov-1742 · builder' }),
  agent('a1743', 'The orchestrator pane', 'run', 4, { ticket: 'ov-1743', progress: 0.38, detail: 'ov-1743 · builder' }),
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
const needs: Entity<'need'>[] = [1, 2, 3, 4].map(n => ({ id: `n${n}`, v: 1, kind: 'ask', text: `Need ${n}`, since: now - n * min }))

const runner = new MemoryRunner()
runner.push({ kind: 'board', workspace: 'w' }, { group: { put: groups }, ticket: { put: tickets } })
runner.push({ kind: 'needs' }, { need: { put: needs } })
runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: agents } })
runner.push({ kind: 'thread', terminal: 't-orch' }, { row: { put: thread } })

const age = (ms: number) => `${Math.max(1, Math.round((now - ms) / min))}m`
const query = new URL(location.href).searchParams
const host = document.getElementById('root')!

function Page({ screen }: { screen: string }) {
  if (screen === 'board') {
    return <Board workspace="w" title="Board" words={BOARD_WORDS} tab={null} onTab={() => {}} onOpen={() => {}} age={age} />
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
  page: route => <Page screen={route.screen} />,
  pane: () => (
    <>
      <div className="g-body"><Thread terminal="t-orch" label="Orchestrator" /></div>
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
    ready: true, nav: mounted.nav, store: mounted.store, update: mounted.update, runner, workspaceAsked: '', settingsAsked: 0,
    /// n more agents, for the sidebar's list.
    addAgents(n: number) {
      runner.push({ kind: 'agents', workspace: 'w' }, {
        agent: { put: Array.from({ length: n }, (_, i) => agent(`extra${i}`, `Agent ${i}`, 'run', 20 + i, { ticket: `ov-9${i}` })) },
      })
    },
    changeAgent(id: string, glyph: Entity<'agent'>['glyph']) {
      const held = agents.find(a => a.id === id)!
      runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: [{ ...held, v: held.v + 1, glyph }] } })
    },
  },
})
