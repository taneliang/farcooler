/// Glacier's frame for a browser check's harness page (ov-1510, ov-1742): the
/// page's views are parked until the frame mounts them in its page slot, so
/// every harness built on index.html mounts it first, then sets what the
/// sidebar and header say. No runner is connected: the Agents list is empty.

/// The core's words for the frame (crates/client glacier_shell), as the wasm
/// would answer.
export const FRAME_WORDS = JSON.stringify({
  sidebar: 'Workspace', page: 'Page', pane: 'Orchestrator', skip: 'Skip to the page',
  screens: { home: 'Home', needs: 'Needs you', board: 'Board', plan: 'Plan', landings: 'Landings' },
  search: 'Search', agents: 'Agents', settings: 'Settings', keyboard: 'Keyboard map',
  orchestrator: 'Orchestrator', foldPane: 'Fold the orchestrator', openPane: 'Open the orchestrator', dockPane: 'Dock the orchestrator',
  closePane: 'Close', hideSidebar: 'Hide the sidebar', showSidebar: 'Show the sidebar', switchWorkspace: 'Switch workspace',
  back: 'Back', tabBar: 'Sections',
  palette: { go: 'Go to', tickets: 'Tickets', agents: 'Agents', workspaces: 'Workspaces', window: 'Window', openWorkspace: 'Open', focusComposer: 'Message the orchestrator', tools: 'Workspace' },
  help: { title: 'Keyboard map', close: 'Done' },
  keys: { palette: 'Search', composer: 'Composer', pane: 'Pane', sidebar: 'Sidebar', workspace: 'Workspace', back: 'Back', settings: 'Settings', help: 'Help', region: 'Region', go: 'Go' },
  runner: 'Runner',
  lost: '{n} lost terminals',
  count: '{n} waiting',
  thread: {
    thread: 'Conversation with the orchestrator', composer: 'Message the orchestrator', send: 'Send', stop: 'Stop',
    older: 'Earlier messages', reply: 'Reply…', openOnNeeds: 'Open on Needs you', openLanding: 'Open on Landings',
    notSent: 'Not sent. The words are still in the box.', noOrchestrator: "The orchestrator starts with this workspace's first ticket.",
    firstRun: {
      intro: "I'm the orchestrator for this workspace. I plan tickets, start an agent on each, and land their work on main when the gate passes.",
      prompt: 'Ask me anything, or start with one of these.',
      asks: ['Plan this week from the open tickets', 'Write a ticket from an idea', 'What landed on main this week?'],
    },
  },
  needs: {
    title: 'Needs you', label: 'Waiting on you', empty: 'Nothing is waiting on you.', opening: 'Reading what is waiting…',
    reply: 'Reply…', replyLabel: 'Your reply', send: 'Send', cancel: 'Cancel', openTicket: 'Open the ticket (Enter)', onGitHub: 'View on GitHub',
    answering: 'Sending…', refused: 'That answer didn’t reach the runner. The item is back.',
    gone: 'The item you had open is no longer waiting. Choose another to open it.',
    keys: 'J / K move · 1–9 answer · R reply · Enter opens the ticket or pull request',
    ages: { now: 'now', m: '{n}m', h: '{n}h', d: '{n}d' }, tab: 'Far Cooler', tabCount: '({n}) Far Cooler',
  },
})


import { mountFrame } from '../../src/client/glacier-host'
import { shell, type ShellState } from '../../src/client/shell/store'

/// `needs`: how many items Needs you holds, as the frame's `needs` topic would
/// read them from a runner that has that many. `agents`: the Agents list's rows,
/// as the core's `glacierAgents` answers. `asks`: each item is a question this
/// browser can answer, asked in the chosen workspace, so the pane draws it.
export function harnessShell(state: Partial<ShellState> = {}, needs = 0, agents: Record<string, unknown>[] = [], asks = false) {
  const none = () => '{"changes":{}}'
  // What the runner took an answer for, so its next list leaves it out.
  const answered = new Set<string>()
  const waiting = () => JSON.stringify({
    changes: { need: { put: Array.from({ length: needs }, (_, i) => ({
      id: `n${i}`, v: 1, runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: i, key: `ov-${i}`, title: `Question ${i}`,
      about: 'Decision on', body: `Question ${i}`, since: 0, counted: true, glyph: 'ask', answers: [],
      ...(asks ? { text: `Question ${i}`, who: 'An agent asks', workspace: state.space, answers: [{ id: 'yes', title: 'Yes', press: { how: 'decide', task: `t${i}`, body: 'yes' } }] } : {}),
    })).filter((_, i) => !answered.has(`t${i}`)) } },
  })
  const listed = () => JSON.stringify({ changes: { agent: { put: agents.map(agent => ({ v: '1', ...agent })) } } })
  const frame = mountFrame(document.getElementById('shell')!, {
    projections: { agents: agents.length ? listed : none, needs: needs ? waiting : none, board: none, reads: () => '{"first":[],"tabs":{}}' }, words: () => FRAME_WORDS,
  })
  if (needs || agents.length) frame.connect({ subscribe() {}, terminals: async () => '[]', needsYou: async () => '{"items":[]}', boardSummary: async () => '{"summaries":[]}', answer: async () => {}, answerDecision: async task => { answered.add(task) } }, 'Runner 1')
  shell.set({ screen: 'work', ...state })
  // As app.ts's show() does: the chosen screen, and no other, is showing.
  const screen = shell.read().screen
  for (const id of ['status', 'enroll', 'compare', 'join', 'work']) document.getElementById(id)?.toggleAttribute('hidden', id !== screen)
  return shell
}

export const runnerNamed = (label: string, id = label) => ({ id, label, health: '', runtime: '' })
