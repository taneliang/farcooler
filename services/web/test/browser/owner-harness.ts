/// owner-capture.mjs's page (ov-1778): the app's frame over index.html's parked pages, on a state like the
/// owner's runner on Dec 9: ten orchestrator terminals in the workspace (one live, the rest left over), fifteen
/// lost terminals, two old tickets that failed, a live agent and a shell, and 60 items waiting.
///
/// The Agents list and the words are the core's own answers for that state (`glacierAgents`, `glacierWords`,
/// computed by the capture from the built wasm module and handed in as `window.owner`), so a capture made against
/// an older build shows that build's list. The old pages are filled as work-screen.ts draws them for that state:
/// the terminal links and the lost terminals' rows with Recover, and the seat's terminal bar. `owner.page` is the
/// page app.ts lands on at `#page=terminals`: Terminals before ov-1778, the Board after.

import { mountFrame } from '../../src/client/glacier-host'
import { shell, type ShellState } from '../../src/client/shell/store'

declare global {
  interface Window { owner: { words: string; agents: string; needs: string; page: 'terminals' | 'board'; terminals: { id: string; title: string; state: string; orchestrator: boolean }[] } }
}

const owner = window.owner
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const frame = mountFrame(get('shell'), { projections: { agents: () => owner.agents, needs: () => owner.needs }, words: () => owner.words })
const lost = owner.terminals.filter(t => t.state === 'lost')
shell.set({
  screen: 'work',
  runner: { id: 'studio', label: 'studio', health: 'Connected directly · Runner healthy', runtime: '' },
  runners: [{ id: 'studio', label: 'studio' }, { id: 'mini', label: 'mini' }],
  spaces: [{ id: 'farcooler', label: 'farcooler (60)' }, { id: 'sandbox', label: 'sandbox' }],
  space: 'farcooler',
  repository: 'farcooler',
  page: owner.page,
  startWork: 'New Terminal',
  orchestrator: true,
  hasTerminals: true,
  lost: lost.length,
} as Partial<ShellState>)
shell.command('nav', 'board', { label: 'Board', disabled: false })
shell.command('nav', 'needs', { label: '60 Need You' })
frame.connect({ subscribe() {}, terminals: async () => '[]', needsYou: async () => '{"items":[]}' })

// The old Terminals page, as work-screen.ts draws it.
const link = (t: { id: string; title: string; state: string; orchestrator: boolean }) => {
  const a = Object.assign(document.createElement('a'), { className: 'terminal-choice', href: `?terminal=${t.id}` })
  a.dataset.terminal = t.id
  const badge = t.orchestrator ? 'Orchestrator' : t.state === 'running' ? '' : t.state[0].toUpperCase() + t.state.slice(1)
  if (badge) a.append(Object.assign(document.createElement('span'), { className: 'terminal-badge', textContent: badge }))
  if (!t.orchestrator) a.append(Object.assign(document.createElement('span'), { textContent: t.title }))
  return a
}
get('live-terminals')?.replaceChildren(...owner.terminals.filter(t => t.state === 'running').map(link))
get('lost-terminals').replaceChildren(...lost.map(t => {
  const row = Object.assign(document.createElement('div'), { className: 'lost-terminal' })
  row.append(link(t), Object.assign(document.createElement('button'), { type: 'button', className: 'quiet', textContent: 'Recover' }))
  return row
}))
get('lost-terminals').hidden = !lost.length
const workspaceLink = get<HTMLAnchorElement>('workspace-link')
if (workspaceLink) Object.assign(workspaceLink, { hidden: false, textContent: 'Workspace Link', href: '?' })
get('terminal-manage').hidden = false
get('terminal-name').textContent = 'Orchestrator'
get('terminal-state').textContent = 'Running'
get('terminal-access').textContent = 'Writer'
Object.assign(get('terminal-recover'), { hidden: false, textContent: 'Restart Orchestrator' })
get('pane-bar').hidden = false
get('pane-title').textContent = 'shell'
get('view-conversation').textContent = 'Chat'
get('view-terminal').textContent = 'Raw Terminal'
get('who').textContent = 'owner@example.com'
get('bar-count').hidden = false
get('bar-count').textContent = '60 items need your attention'
get('side-unenrolled').hidden = false
get('side-unenrolled-list').replaceChildren(Object.assign(document.createElement('li'), { textContent: 'laptop · Set Up' }))
get('board').replaceChildren(...['ov-1778 Web: Glacier shows only Glacier', 'ov-1743 Web: the orchestrator pane', 'ov-1757 Web: a ticket page'].map(title =>
  Object.assign(document.createElement('button'), { type: 'button', className: 'quiet', textContent: title })))
for (const id of ['status', 'enroll', 'compare', 'join']) get(id).hidden = true
get('work').hidden = false
for (const id of ['needs', 'plan', 'board'] as const) get(id).hidden = id !== owner.page
get('pane').hidden = owner.page !== 'terminals'
Object.assign(window, { ready: true })
