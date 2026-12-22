/// What the app's stand-in runner says (ov-1945, ov-1963): a `needs_you.list`
/// and a Board read, in the runner's own shapes. The core (fc-web's
/// `glacierNeeds` and `glacierBoard`, over the bridge: core/bridge.ts) makes
/// the screens' items from them, as it does for the web client, so nothing
/// here is a copy of the core's projection or its words.
///
/// Pure data, with no imports: the Node tests read it as it is.

export const WORKSPACE = 'w'

const MINUTE = 60_000

/// `needs_you.list`, each item's `since` measured back from `now`.
export function needsList(now: number): { items: object[] } {
  const since = (n: number) => now - (n + 1) * 7 * MINUTE
  const yours = { yours: true }
  const items: object[] = [
    {
      id: 'n-permission', kind: 'ask', since: since(0), rank: 0, concern: yours, workspace_id: WORKSPACE,
      question: 'Allow `cargo test -p farcooler-client`?\n\nThe builder wants to run the client crate\'s tests.',
      detail: 'The command reads and writes only its own target directory.',
      task: { id: 't-1951', key: 'ov-1951', title: 'Board: keep the tab across a reload' },
      terminal: { id: 'builder-1', label: 'builder-1' }, ask_id: 'a1',
      actions: [{ id: 'yes', title: 'Allow', primary: true }, { id: 'no', title: 'Deny', destructive: true }],
    },
    {
      id: 'n-decision', kind: 'decision', since: since(1), rank: 1, concern: yours, workspace_id: WORKSPACE,
      question: 'Keep the old Plan screen for one more release?\n\nThe new Plan draws every section the old one did except the archive.\n\nKeeping the old screen costs one more route; dropping it now loses the archive until ov-1950 lands.',
      task: { id: 't-1949', key: 'ov-1949', title: 'Plan: move to Glacier' },
      actions: [{ id: 'Keep it', title: 'Keep it', primary: true }, { id: 'Drop it now', title: 'Drop it now' }],
    },
    {
      id: 'n-review', kind: 'review', since: since(2), rank: 2, concern: yours, workspace_id: WORKSPACE,
      question: 'Ready for review', detail: 'Four files change. The landing gate is green.',
      task: { id: 't-1944', key: 'ov-1944', title: 'Passkey refusals' },
      worktree: { insertions: 212, deletions: 40 },
      actions: [{ id: 'approve', title: 'Approve' }],
    },
    {
      id: 'n-other', kind: 'decision', since: since(3), rank: 3, concern: { yours: false }, workspace_id: WORKSPACE,
      question: 'Which relay region should the EU runners use?\n\nFrankfurt is 9 ms closer for both EU runners; Amsterdam is where the TURN server already runs.',
      task: { id: 't-1940', key: 'ov-1940', title: 'Relay regions' },
      actions: [{ id: 'Frankfurt', title: 'Frankfurt', primary: true }, { id: 'Amsterdam', title: 'Amsterdam' }],
    },
    ...Array.from({ length: 24 }, (_, i) => ({
      id: `n-bulk-${i}`, kind: 'decision', since: since(4 + i), rank: 4 + i, concern: { yours: false }, workspace_id: WORKSPACE,
      question: `Approve the draft for ticket ${1900 - i}?\n\nThe orchestrator drafted this ticket from the plan. Approve to put it in To Do.`,
      task: { id: `t-${1900 - i}`, key: `ov-${1900 - i}`, title: `Draft ${1900 - i}` },
      actions: [{ id: 'Approve', title: 'Approve', primary: true }],
    })),
  ]
  return { items }
}

const TITLES = [
  'Native app: the session key in the Keystore', 'Board: keep the tab across a reload', 'Plan: move to Glacier',
  'Passkey refusals', 'Relay regions', 'Landings: show the gate\'s repairs', 'Thread: page older rows by 100',
  'Search: rank exact keys first', 'Pane: remember docked or folded', 'Composer: keep pasted files on a reload',
]
const AGENTS = ['claude', 'codex', '']

/// One Board read (`Session::web_board_summary`'s rows, with the start of the
/// viewer's day as `today`): sixty tickets across Needs you, In progress, Up
/// next, Landed today and the Backlog.
export function boardRead(now: number): { today: number; workspace: string; summaries: object[] } {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  const today = day.getTime()
  const summaries = Array.from({ length: 60 }, (_, i) => {
    const status = i < 4 ? 'needs_decision' : i < 14 ? 'in_progress' : i < 30 ? 'todo' : i < 40 ? 'done' : 'backlog'
    // A landed ticket is today's (since >= today): a few minutes apart, back from now.
    const since = status === 'done' ? Math.max(today, now - (i - 29) * 3 * MINUTE) : now - (i + 1) * 47 * MINUTE
    return { id: `t-${1960 - i}`, key: `ov-${1960 - i}`, title: TITLES[i % TITLES.length], status, since, rank: i, agent: AGENTS[i % AGENTS.length] }
  })
  return { today, workspace: WORKSPACE, summaries }
}

/// The orchestrator's seat and its thread (ov-2025): long enough to scroll, with each kind of line the pane draws
/// often, so the pane is drawn without a runner.
export const ORCHESTRATOR = 'orchestrator'
export function orchestratorAgent(): object {
  return { id: 'a-orch', v: 1, terminal: ORCHESTRATOR, label: 'Orchestrator', orchestrator: true, glyph: 'run', rank: 0, workspace: WORKSPACE }
}
const SAID = [
  'Two landings overnight, both green.\n\n- **ov-1907** keeps the tab across a reload.\n- **ov-1931** pages older rows by 100.\n\nThe push notifications ticket failed its gate on one flaky test; it is running again.',
  'The Keystore ticket is waiting on you: the emulator has no secure hardware, so its key says it is software-backed. The code and the check are done.',
  'Started **ov-1954** and **ov-1953**. Each has a worktree of its own, and I will say when either asks for something.',
  'Nothing new since the last landing. The backlog has twenty tickets, and the next four in To Do are small.',
]
const ASKED = ['What landed overnight?', 'What is waiting on me?', 'Start the next two tickets.', 'Anything else?']
export function orchestratorThread(): object[] {
  return Array.from({ length: 48 }, (_, i) => {
    const row = { id: `r${i}`, v: 1, thread: ORCHESTRATOR, ord: i + 1 }
    return i % 2 ? { ...row, kind: 'prose', text: SAID[(i >> 1) % SAID.length] } : { ...row, kind: 'turn', text: ASKED[(i >> 1) % ASKED.length] }
  })
}
