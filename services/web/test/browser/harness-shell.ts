/// Glacier's frame for a browser check's harness page (ov-1510, ov-1742): the
/// page's setup screens are parked until the frame mounts them in its page slot, so
/// every harness built on index.html mounts it first, then sets what the
/// sidebar and header say. No runner is connected: the Agents list is empty.

import type { TicketDeps } from '../../src/client/glacier-ticket'
import { LANDINGS_WORDS } from './landings-fixture'
import { THREAD_WORDS } from './thread-words'

/// The core's words for the frame (crates/client glacier_shell), as the wasm
/// would answer.
export const FRAME_WORDS = JSON.stringify({
  sidebar: 'Workspace', page: 'Page', pane: 'Orchestrator', skip: 'Skip to the page',
  screens: { home: 'Home', needs: 'Needs you', board: 'Board', plan: 'Plan', landings: 'Landings' },
  search: 'Search', agents: 'Agents', settings: 'Settings', keyboard: 'Keyboard map',
  orchestrator: 'Orchestrator', foldPane: 'Fold the orchestrator', openPane: 'Open the orchestrator', dockPane: 'Dock the orchestrator',
  closePane: 'Close', hideSidebar: 'Hide the sidebar', showSidebar: 'Show the sidebar', switchWorkspace: 'Switch workspace',
  back: 'Back', tabBar: 'Sections', more: 'More',
  palette: { go: 'Go to', tickets: 'Tickets', agents: 'Agents', workspaces: 'Workspaces', window: 'Window', openWorkspace: 'Open', focusComposer: 'Message the orchestrator', tools: 'Workspace' },
  help: { title: 'Keyboard map', close: 'Done', rebind: 'Change Shortcuts…' },
  keys: { palette: 'Search', composer: 'Composer', pane: 'Pane', sidebar: 'Sidebar', workspace: 'Workspace', back: 'Back', settings: 'Settings', help: 'Help', region: 'Region', go: 'Go' },
  runner: 'Runner',
  lost: '{n} lost terminals',
  count: '{n} waiting',
  thread: THREAD_WORDS,
  needs: {
    title: 'Needs you', label: 'Waiting on you', emptyTitle: 'All caught up', empty: 'Nothing is waiting on you.', opening: 'Reading what is waiting…',
    reply: 'Reply…', replyLabel: 'Your reply', send: 'Send', cancel: 'Cancel', openTicket: 'Open the ticket (Enter)', onGitHub: 'View on GitHub',
    answering: 'Sending…', refused: 'That answer didn’t reach the runner. The item is back.',
    gone: 'The item you had open is no longer waiting. Choose another to open it.',
    keys: 'J / K move · 1–9 answer · R reply · Enter opens the ticket or pull request',
    ages: { now: 'now', m: '{n}m', h: '{n}h', d: '{n}d' }, tab: 'Far Cooler', tabCount: '({n}) Far Cooler',
  },
})


import { mountFrame } from '../../src/client/glacier-host'
import { shell, type ShellState } from '../../src/client/shell/store'

const TICKET_WORDS: TicketDeps['words'] = {
  tabs: 'Tabs', activity: 'Activity', stop: 'Stop', stopTip: 'Stop', more: 'More', loading: 'Loading', emptyTitle: 'No activity yet', empty: 'Nothing yet', message: 'Message', note: 'Note', send: 'Send',
  notSent: 'Not sent', retry: 'Retry', notAdded: 'Not added', refused: {}, output: 'Output', terminal: { none: 'None', unread: 'Unread', unsent: 'Unsent', bar: '{key}', typing: 'Typing' }, copied: 'Copied',
  menu: { worktree: 'Worktree', files: 'Files', rename: 'Rename', close: 'Close', copy: 'Copy link' },
  rename: { title: 'Rename', field: 'Name', save: 'Save' }, close: { title: 'Close', save: 'Close', body: '' }, done: 'Done', open: 'Open',
}

/// `needs`: how many items Needs you holds, as the frame's `needs` topic would
/// read them from a runner that has that many. `agents`: the Agents list's rows,
/// as the core's `glacierAgents` answers. `asks`: each item is a question this
/// browser can answer, asked in the chosen workspace, so the pane draws it.
/// `ticket`: the ticket page's words, which a terminal's own page draws with too.
/// `rows`: an agent's thread, as the core's `glacierRows` answers it.
/// `news`: Glacier's own Board, Landings (none yet) and ticket page are drawn too, for what a notification
/// opens (ov-1926); `window.reads` lists what was read of them, and `window.tell` is an event of the runner's.
export function harnessShell(state: Partial<ShellState> = {}, needs = 0, agents: Record<string, unknown>[] = [], asks = false, ticket?: () => string, rows?: () => Promise<string>, news = false) {
  const none = () => '{"changes":{}}'
  // What the runner took an answer for, so its next list leaves it out.
  const answered = new Set<string>()
  const waiting = () => JSON.stringify({
    changes: { need: { put: Array.from({ length: needs }, (_, i) => ({
      id: `n${i}`, v: 1, runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: i, key: `ov-${i}`, title: `Question ${i}`,
      about: 'Decision on', body: `Question ${i}`, since: 0, counted: true, glyph: 'ask', answers: [],
      ...(asks ? { text: `Question ${i}`, who: 'An agent asks', workspace: state.space, answers: [{ id: 'yes', title: 'Yes', marked: true, press: { how: 'decide', task: `t${i}`, body: 'yes' } }] } : {}),
    })).filter((_, i) => !answered.has(`t${i}`)) } },
  })
  const listed = () => JSON.stringify({ changes: { agent: { put: agents.map(agent => ({ v: '1', ...agent })) } } })
  const reads: string[] = []
  const hears = new Set<(json: string) => void>()
  if (news) Object.assign(window, { reads, tell: (event: object) => { for (const hear of [...hears]) hear(JSON.stringify(event)) } })
  const opened = {
    subscribe(listener?: (json: string) => void) { if (listener) hears.add(listener) },
    workflow_call: async (method: string) => { reads.push(method); return '{"landings":[],"next":null}' },
    glacierTicket: async (id: string) => {
      reads.push(id)
      return JSON.stringify({ changes: { page: { put: [{ id, v: reads.length, key: id, title: 'A ticket', glyph: 'done', state: 'Landed', tabs: [], brief: [] }] } }, more: null })
    },
  }
  const frame = mountFrame(document.getElementById('shell')!, {
    projections: { agents: agents.length ? listed : none, needs: needs ? waiting : none, board: none, reads: () => '{"first":[],"tabs":{}}', landings: none, ...(rows ? { rows: (page: string) => page } : {}) }, words: () => FRAME_WORDS,
    ...(news ? {
      board: { words: () => JSON.stringify({ label: 'Board', tabs: 'Tabs', loading: 'Loading', emptyTitle: {}, empty: {} }), age: () => '' },
      landings: { words: () => JSON.stringify(LANDINGS_WORDS) }, ticket: { words: () => JSON.stringify(TICKET_WORDS) },
    } : {}),
    ...(ticket ? { ticket: { words: ticket }, board: { words: () => '{}', age: () => '' } } : {}),
  })
  if (needs || agents.length || rows) frame.connect({ ...(rows ? { agentRows: rows } : {}), subscribe() {}, terminals: async () => '[]', needsYou: async () => '{"items":[]}', boardSummary: async () => '{"summaries":[]}', answer: async () => {}, answerDecision: async task => { answered.add(task) }, ...(news ? opened : {}) }, 'Runner 1', 'studio')
  shell.set({ screen: 'work', ...state })
  // As app.ts's show() does: the chosen screen, and no other, is showing.
  const screen = shell.read().screen
  for (const id of ['status', 'enroll', 'compare', 'join']) document.getElementById(id)?.toggleAttribute('hidden', id !== screen)
  return shell
}

export const runnerNamed = (label: string, id = label) => ({ id, label, health: '', runtime: '' })
