import init, { glacierTicketWords, terminalInputChange, terminalKeyAction, workFailure, workView, type WebRunner } from 'fc-web'
import { mountTicketTerminal, type TicketTerminal } from '../../src/client/ticket-terminal'
import { optionLabel } from '../../src/client/scope'
import { mountWork } from '../../src/client/work-screen'
import { harnessShell, runnerNamed } from './harness-shell'
import { shell as frameStore } from '../../src/client/shell/store'

const runner = 'paired-runner'
const repository = 'platform'
const workspace = 'delivery'
const shellTree = 'release'
const lost = 'lost-agent'
const title = 'Bring back the observability and deployment compatibility agent'
const branch = 'ov-1444-web-start-recover-work'
const params = new URLSearchParams(location.search)
const sidebar = params.has('sidebar')
const roots = sidebar ? [
  { id: repository, label: 'overnight' },
  { id: 'client', label: 'Verdela' },
] : [
  { id: repository, label: 'Platform Infrastructure and Deployment Automation' },
  { id: 'client', label: 'Cross-platform Far Cooler Client Applications' },
]
const workspaces = sidebar ? [
  { id: workspace, name: 'Main', repository, isMain: true, orchestrator: 'seat' },
  { id: 'next', name: 'Main', repository: 'client', isMain: true, orchestrator: 'other-seat' },
] : [
  { id: workspace, name: 'Deployment Safety and Release Engineering', repository, isMain: true },
  { id: 'next', name: 'Cross-platform application delivery and release coordination', repository: 'client', isMain: true },
]
type Term = { id: string; title: string; worktree: string; workspace: string; agent: boolean; state: string; columns: number; rows: number; orchestrator?: boolean }
type Tree = { id: string; label: string; repository: string; workspace: string }
const tree: Tree = { id: shellTree, label: 'Web: start and recover work on a paired runner · ' + branch, repository, workspace }
const terminal: Term = { id: lost, title, worktree: shellTree, workspace, agent: true, state: 'lost', columns: 80, rows: 24 }
const shell: Term = { ...terminal, id: 'shell', title: 'Check the release logs and reconcile the deployment manifests', agent: false, state: 'running' }
const orchestrator: Term = { ...terminal, title: 'orchestrator', orchestrator: true }
const seed = sidebar ? { worktrees: [tree], terminals: [
  { ...shell, title: 'Web: permanent orchestrator and workstation navigation' },
  { ...orchestrator, id: 'lost-seat' },
  { ...orchestrator, id: 'exited-seat', state: 'exited' },
  { ...shell, id: 'ended', title: 'Release log tail', state: 'exited' },
  { ...orchestrator, id: 'seat', state: 'running' },
  { ...orchestrator, id: 'other-seat', workspace: 'next', state: 'running' },
  // An agent with no ticket, for the report's pictures of its page (`?sidebar&agent`).
  ...(params.has('agent') ? [{ ...terminal, id: 'billing-agent', title: 'billing agent', state: 'running' }] : []),
]} : { worktrees: [tree], terminals: [
  shell,
  terminal,
] }
let data: typeof seed = JSON.parse(localStorage.getItem('test-work') ?? JSON.stringify(seed))
const scope = params.has('read') ? 'read' : 'control'
const calls: unknown[] = []
const client = crypto.randomUUID()
Object.assign(window, { calls })

let writerListener: ((terminal: string | null) => void) | undefined
let dropStream: (() => void) | undefined
/// Inventory reads waiting to answer, oldest first, while a test holds them.
let heldReads: (() => void)[] | undefined
/// The link a test has taken away, and the commands it holds unanswered.
let linkLost = false
let readsFail = false
let heldIntents: (() => void)[] | undefined
/// The agent's thread (`?agent`), which waits until a test answers it.
let answerRows: (rows: string) => void
const agentRows = new Promise<string>(answer => { answerRows = answer })
const fake = {
  terminal_writer_supported: () => scope === 'control',
  on_terminal_writer_change: (listener?: (terminal: string | null) => void) => { writerListener = listener },
  terminal_writer: async (terminal: string, action: string) => {
    calls.push({ action, terminal })
    const response = await fetch('/writer', { method: 'POST', body: JSON.stringify({ client, terminal, action }) })
    return response.text()
  },
  terminals: async () => JSON.stringify(data.terminals),
  attach: async (terminal: string, output: (bytes: Uint8Array) => void, ended: () => void) => {
    calls.push({ action: 'attach', terminal })
    dropStream = ended
    output(new TextEncoder().encode('$ git status --short\r\n$ git branch --show-current\r\n' + branch + '\r\n$ '))
    return { write: async (bytes: Uint8Array) => {
      const sent = await fetch('/writer', {
        method: 'POST', body: JSON.stringify({ client, terminal, action: 'write' }),
      })
      if (!sent.ok) throw new Error('viewer input was refused')
      calls.push({ action: 'write', terminal, text: new TextDecoder().decode(bytes) })
    }, resize: async () => {}, close() {}, free() {} }
  },
  work_inventory: async () => readsFail ? Promise.reject(Object.assign(new Error('refused'), { code: 'scope-denied' })) : (heldReads && await new Promise<void>(answer => heldReads!.push(answer)), JSON.stringify({
    ...data, scope, workspaces, repositories: roots,
    ...(params.has('agents') ? { agents: ['claude', 'codex'] } : {}),
    // A member who doesn't lead, as the runner marks the seat for them.
    ...(params.has('member') ? { terminals: data.terminals.map(t => t.id === 'seat' ? { ...t, restartRefusal: 'not_lead' } : t) } : {}),
  })),
  work_intent: async (json: string): Promise<string | undefined> => {
    const arg = JSON.parse(json)
    calls.push(arg)
    if (heldIntents) await new Promise<void>(answer => heldIntents!.push(answer))
    if (params.has('refuse')) throw Object.assign(new Error('refused'), { code: 'scope-denied' })
    let result: string | undefined
    switch (arg.action) {
      case 'create':
        result = 'created'
        data.worktrees.push({ id: result, label: arg.name, repository: arg.repository, workspace: arg.workspace })
        break
      case 'start':
        result = arg.preset
        data.terminals.unshift({ ...terminal, id: result!, title: arg.preset, state: 'running', worktree: arg.worktree, workspace: data.worktrees.find(w => w.id === arg.worktree)!.workspace, agent: arg.preset !== 'shell' })
        break
      case 'rename':
        data.terminals.find(t => t.id === arg.terminal)!.title = arg.name
        break
      case 'close':
        data.terminals = data.terminals.filter(t => t.id !== arg.terminal)
        break
      case 'restart':
        result = 'recovered'
        Object.assign(data.terminals.find(t => t.id === arg.terminal)!, { id: result, state: 'running' })
        break
      case 'restart_orchestrator':
        result = arg.terminal
        break
    }
    localStorage.setItem('test-work', JSON.stringify(data))
    return result
  },
}

await init({ module_or_path: '/farcooler_web.wasm' })
function writerConnection() {
  let freed = false
  return {
    ...fake,
    terminal_writer_supported() {
      if (freed) throw new Error('null pointer passed to rust')
      return fake.terminal_writer_supported()
    },
    terminal_writer(terminal: string, action: string) {
      if (freed) throw new Error('null pointer passed to rust')
      return fake.terminal_writer(terminal, action)
    },
    free() { freed = true },
  }
}
let connection = writerConnection()
const front = () => linkLost ? null : connection as unknown as WebRunner
const views = new Map<string, TicketTerminal>()
// The frame, its terminal page and the lost terminals' sheet, over the real work screen, wired as app.ts wires them.
harnessShell({ runner: runnerNamed('Production macOS runner for Continuous Delivery and release verification', runner), page: 'terminal' },
  0, [], false, glacierTicketWords, params.has('agent') ? () => agentRows : undefined)
document.getElementById('status')!.hidden = true
document.getElementById('work')!.hidden = false
const address = (terminal: string | null, push: boolean, workspace?: string | null): void => {
  const url = new URL(location.href)
  if (workspace) url.searchParams.set('workspace', workspace)
  if (terminal) url.searchParams.set('terminal', terminal)
  else url.searchParams.delete('terminal')
  history[push ? 'pushState' : 'replaceState'](null, '', url)
}
const open = (terminal: string): void => {
  address(terminal, true)
  void screen.show(frameStore.read().space, terminal)
}
const screen = mountWork({
  runner,
  current: front,
  project: workView,
  select: (view, terminal, opens, replace, historyMode) => {
    const at = new URL(location.href).searchParams.get('terminal')
    frameStore.set({ spaces: view.workspaces.map(space => ({ id: space.id, label: optionLabel(space, 0) })), space: view.workspace })
    if (historyMode && opens && terminal) address(terminal.id, historyMode === 'pushState', view.workspace)
    else if (replace && at === replace) address(null, false)
    else if (historyMode) address(at, historyMode === 'pushState', view.workspace)
  },
  openTerminal: open,
  started: () => {},
  note: (words: string) => {
    const note = document.getElementById('work-status')!
    note.hidden = !words
    note.textContent = words
  },
  prefer: () => null,
  failure: explain,
})
frameStore.handle({
  startWork: () => frameStore.handlers.startWork(),
  openTerminal: open,
  pickSpace: id => { frameStore.set({ space: id }); address(null, true, id); void screen.show(id) },
  renameTerminal: (id, name) => screen.rename(id, name),
  closeTerminal: id => screen.close(id),
  recoverTerminal: id => {
    const done = screen.recover(id)
    for (const view of views.values()) view.resume()
    return done
  },
  mountTerminal: (host, at) => {
    const view = mountTicketTerminal(host, at.terminal, {
      current: front,
      failure: ({ message, code }) => workFailure(message, code ?? '', ''),
      rules: { inputChange: terminalInputChange, keyAction: terminalKeyAction },
      ended: () => screen.streamEnded(at.terminal),
      viewing: reason => queueMicrotask(() => screen.viewing(at.terminal, reason)),
    }, at)
    views.set(at.terminal, view)
    return () => {
      views.delete(at.terminal)
      view.dispose()
    }
  },
})
window.addEventListener('pagehide', () => {
  for (const [id] of views) {
    // The test endpoint lacks an SSH connection to close for a navigated tab.
    navigator.sendBeacon('/writer', JSON.stringify({ client, terminal: id, action: 'release' }))
  }
})
function reconnectWriter(): void {
  connection.free()
  connection = writerConnection()
  for (const view of views.values()) view.resume()
}
Object.assign(window, { writerChanged: (terminal: string) => writerListener?.(terminal), shell: frameStore, dropStream: () => dropStream?.(), reconnectWriter, openTerminal: open,
  answerRows: (changes: object) => answerRows(JSON.stringify({ changes })),
  // The app's poll, and the reads a test holds: how many wait, and the oldest one's answer.
  poll: () => void screen.refresh(), holdReads: () => { heldReads = [] }, heldReads: () => heldReads?.length,
  answerRead: () => heldReads?.shift()?.(),
  loseLink: (lost: boolean) => { linkLost = lost }, failReads: (fail: boolean) => { readsFail = fail }, holdIntents: () => { heldIntents = [] },
  answerIntent: () => { heldIntents?.shift()?.(); heldIntents = undefined },
})
const linked = new URLSearchParams(location.search)
const terminalLinked = linked.get('terminal')
const worktreeLinked = linked.get('worktree') ?? undefined
if (terminalLinked || worktreeLinked) void screen.refresh().then(() => screen.show(linked.get('workspace'), terminalLinked ?? undefined, worktreeLinked))
else void screen.refresh(true, 'replaceState')
function explain(error: Error & { code?: string }): string {
  return workFailure(error.message, error.code ?? '', '')
}
