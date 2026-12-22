/// shell-part.mjs's page: Glacier's frame (ov-1742) over index.html's parked
/// pages, as app.ts mounts it: the old Needs You, Board, Plan and Terminals
/// in the page slot, the orchestrator pane (ov-1743) in the pane slot. What the frame
/// asked of the old pages is in `window.asked`.

import golden from '../../../../crates/client/src/testdata/workflow-presentation.json'
import { harnessShell, runnerNamed } from './harness-shell'
import { shell } from '../../src/client/shell/store'
import { moveUrl } from '../../src/client/url-moves'
import type { WorkflowPort, WorkflowPresentation } from '../../src/client/workflow'
import { installWorkflowPort, openWorkflow } from '../../src/client/workflow-view'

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
  page: (params.get('page') ?? 'board') as 'board' | 'terminal' | 'workflow',
  startWork: 'Start Work',
  runners: [{ id: 'studio', label: 'studio' }, { id: 'mini', label: 'mini' }],
  lost: Number(params.get('lost') ?? 0),
}, Number(params.get('asks') ?? 0), [
  { id: 'seat', terminal: 'seat', label: 'Orchestrator', glyph: 'run', rank: 0, orchestrator: true },
  { id: 't1', terminal: 't1', label: 'Shell · main', glyph: 'run', rank: 1000, shell: true },
], params.has('asks'), undefined, undefined, params.has('news'))
if (params.get('orchestrator') === 'none') shell.set({ orchestrator: false })
if (params.get('terminals') === 'none') shell.set({ hasTerminals: false })
// The app names this one from the core's commands.
shell.command('tools', 'shortcuts', { label: 'Keyboard Shortcuts', disabled: false })
shell.command('nav', 'board', { label: 'Board', disabled: false })
shell.handle({
  showTab: tab => { asked.push(['tab', tab]); shell.set({ page: tab }) },
  follow: (name, ticket) => { asked.push(['follow', name, ticket]); show(name) },
  pickSpace: id => { asked.push(['space', id]); shell.set({ space: id }) },
  // As app.ts does (WorkspaceHistory.navigate): a new entry naming the terminal, then its page.
  openTerminal: id => {
    asked.push(['terminal', id])
    const url = new URL(location.href)
    url.searchParams.set('terminal', id)
    url.searchParams.delete('view')
    moveUrl({ depth: ((history.state as { depth?: number } | null)?.depth ?? 0) + 1 }, url, true)
    shell.set({ page: 'terminal' })
  },
  tool: tool => asked.push(['tool', tool]),
  startWork: () => asked.push(['start work']),
  addRunner: () => asked.push(['add runner']),
  devices: () => asked.push(['devices']),
  pickRunner: id => asked.push(['runner', id]),
})

function show(name: string): void {
  if (name === 'needs' || name === 'plan' || name === 'board') shell.set({ page: name })
  // Glacier's own page. As in app.ts, a phone's Home (`home`) leaves the page as it was, hidden.
  if (name === 'landings') shell.set({ page: name })
}

get('who').textContent = 'owner.with.a.long.address@example.com'
if (screen === 'work') {
  get('status').hidden = true
  get('work').hidden = false
  show(params.get('page') ?? 'board')
} else get('status').hidden = false
// Workflow Runs as app.ts opens it, on the core's golden run that awaits approval, or the one `run` names.
if (params.get('page') === 'workflow') {
  const card = (golden as unknown as { name: string; response: { card: WorkflowPresentation } }[]).find(c => c.name === (params.get('run') ?? 'approval'))!.response.card
  const port: WorkflowPort = { read: async () => card, dispatch: async () => '', repair: async (_workspace, _item, repair, reason) => `${repair.kind}: ${reason ?? ''}` }
  installWorkflowPort(() => port)
  localStorage.setItem('harness:workflow:run', card.runs[0]!.item)
  openWorkflow(get<HTMLDialogElement>('workflow-runs'), 'studio', card.workspace, 'harness:workflow', () => {})
}
// As app.ts's WorkspaceHistory does on Back: the page is the URL's again.
window.addEventListener('popstate', () => {
  if (!new URL(location.href).searchParams.has('terminal') && shell.read().page === 'terminal') shell.set({ page: 'board' })
})
Object.assign(window, { asked, ready: true, shell, openTerminal: (id: string) => shell.handlers.openTerminal(id) })
