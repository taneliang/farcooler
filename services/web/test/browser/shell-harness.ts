/// shell-check.mjs's page: Glacier's frame (ov-1742) over index.html's parked
/// pages, as app.ts mounts it: the old Needs You, Board, Plan and Terminals
/// in the page slot, the orchestrator pane (ov-1743) in the pane slot. What the frame
/// asked of the old pages is in `window.asked`.

import { harnessShell, runnerNamed } from './harness-shell'
import { shell } from '../../src/client/shell/store'
import { moveUrl } from '../../src/client/url-moves'

const asked: unknown[] = []
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const params = new URLSearchParams(location.search)
const screen = params.get('screen') ?? 'work'

harnessShell({
  screen: screen as 'work' | 'status',
  runner: { ...runnerNamed('Production macOS runner for Continuous Delivery and release verification', 'studio'), health: 'Connected', runtime: '' },
  spaces: [
    { id: 'delivery', label: 'Deployment Safety and Release Engineering · Platform Infrastructure (2)' },
    { id: 'sandbox', label: 'Sandbox · Studio' },
  ],
  space: 'delivery',
  repository: 'Platform Infrastructure and Deployment Automation',
  page: (params.get('page') ?? 'board') as 'board' | 'terminals',
  startWork: 'Start Work',
  runners: [{ id: 'studio', label: 'studio' }, { id: 'mini', label: 'mini' }],
  lost: Number(params.get('lost') ?? 0),
}, Number(params.get('asks') ?? 0), [
  { id: 'seat', terminal: 'seat', label: 'Orchestrator', glyph: 'run', rank: 0, orchestrator: true },
  { id: 't1', terminal: 't1', label: 'Shell · main', glyph: 'run', rank: 1000, shell: true },
], params.has('asks'))
if (params.get('orchestrator') === 'none') shell.set({ orchestrator: false })
if (params.get('terminals') === 'none') shell.set({ hasTerminals: false })
shell.command('nav', 'board', { label: 'Board', disabled: false })
shell.handle({
  showTab: tab => { asked.push(['tab', tab]); shell.set({ page: tab }) },
  follow: (name, ticket) => { asked.push(['follow', name, ticket]); show(name) },
  pickSpace: id => { asked.push(['space', id]); shell.set({ space: id }) },
  // As app.ts does (WorkspaceHistory.navigate): a new entry naming the terminal, then the Terminals page. On the
  // Terminals page already, the store is left as it was; only the URL says a terminal is open.
  openTerminal: id => {
    asked.push(['terminal', id])
    const url = new URL(location.href)
    url.searchParams.set('terminal', id)
    url.searchParams.delete('view')
    moveUrl({ depth: ((history.state as { depth?: number } | null)?.depth ?? 0) + 1 }, url, true)
    shell.set({ page: 'terminals' })
  },
  tool: tool => asked.push(['tool', tool]),
  startWork: () => asked.push(['start work']),
  addRunner: () => asked.push(['add runner']),
  devices: () => asked.push(['devices']),
  pickRunner: id => asked.push(['runner', id]),
})

function show(name: string): void {
  const tab = name === 'needs' || name === 'plan' || name === 'board' ? name : null
  for (const id of ['needs', 'plan', 'board'] as const) get(id).hidden = id !== tab
  get('pane').hidden = name !== 'terminals'
  if (tab) shell.set({ page: tab })
}

get('board').replaceChildren(Object.assign(document.createElement('button'), { type: 'button', className: 'quiet', textContent: 'ov-1510 Web: React shell on the new design system' }))
get('who').textContent = 'owner.with.a.long.address@example.com'
if (screen === 'work') {
  get('status').hidden = true
  get('work').hidden = false
  show(params.get('page') ?? 'board')
  if (params.get('page') === 'engine') shell.set({ page: 'engine' })
} else get('status').hidden = false
Object.assign(window, { asked, ready: true, shell, openTerminal: (id: string) => shell.handlers.openTerminal(id) })
