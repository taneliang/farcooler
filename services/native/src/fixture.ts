/// What the app's stand-in runner says (ov-1945, ov-1963): a `needs_you.list`,
/// a Board read and a landings read, in the runner's own shapes. The core (fc-web's
/// `glacierNeeds`, `glacierBoard` and `glacierLandings`, over the bridge: core/bridge.ts) makes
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

/// One landings read (`landing.list`'s entries, each with the day and clock time glacier-landings-link.ts adds): one
/// in the gate, two that wait, one that failed, and forty on main, the newest with three tickets.
export function landingsRead(now: number): { workspace: string; today: string; landings: object[] } {
  const two = (n: number) => String(n).padStart(2, '0')
  const dayOf = (at: Date) => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
  const commit = (n: number, title: string, review_rounds = 0) => ({ task: `t-${n}`, key: `ov-${n}`, title, sha: (0x1a2b3c4d5e + n * 7919).toString(16), review_rounds })
  const landing = (n: number, since: number, phase: string, commits: object[], more: object = {}) => {
    const at = new Date(since)
    return { id: `l-${n}`, version: 1, state: phase, phase, phase_since: since, state_since: since, day: dayOf(at), clock: `${two(at.getHours())}:${two(at.getMinutes())}`, title: 'Landing', commits, ...more }
  }
  const step = (id: string, kind: string, progress: string) => ({ id, kind, progress })
  return {
    workspace: WORKSPACE, today: dayOf(new Date(now)),
    landings: [
      landing(1955, now - 14 * MINUTE, 'gating_locally', [commit(1955, "Landings: show the gate's repairs")], {
        steps: [step('base', 'AwaitBase', 'done'), step('fold', 'Fold', 'done'), step('gate', 'Run', 'active'), step('push', 'Push', 'unstarted'), step('ci', 'AwaitCi', 'unstarted')],
      }),
      landing(1956, now - 52 * MINUTE, 'ready_to_land', [commit(1956, 'Relay regions', 3)]),
      landing(1957, now - 30 * MINUTE, 'waiting_for_previous_landing', [commit(1957, 'Search: rank exact keys first')]),
      landing(1958, now - 80 * MINUTE, 'stalled', [commit(1958, 'Push: one notice per question', 5)], { reason: 'The merge conflicts with main in services/web/src/client/app.tsx' }),
      ...Array.from({ length: 40 }, (_, i) => landing(1940 - i, now - (i * 3 + 2) * 60 * MINUTE, 'landed',
        i ? [commit(1940 - i, TITLES[i % TITLES.length], i % 4)] : [commit(1940, TITLES[0], 2), commit(1941, TITLES[1]), commit(1942, TITLES[2])],
        i ? {} : { summary: 'The Keystore, the kept tab and the Plan' })),
    ],
  }
}
/// One `plan.sections` read (crates/client's glacier_plan.rs): what runs, what is next, an initiative and a ruling.
export function planRead(now: number): object {
  const ticket = (n: number, title: string, more: object) => ({ task: `t-${n}`, key: `ov-${n}`, title, ...more })
  return {
    // As a device with control sees it: a write is taken and changes nothing.
    workspace: WORKSPACE, edit: true, keep: true, reorder: true, themes: true,
    running: { used: 2, slots: 4, tickets: [
      ticket(1951, 'Board: keep the tab across a reload', { status: 'in_progress', role: 'builder', step: 3, steps: 4, doing: 'running the tests', since: now - 38 * MINUTE, stepSince: now - 9 * MINUTE, run: { stage: '"Build"', phase: 'Running' } }),
      ticket(1955, "Landings: show the gate's repairs", { status: 'landing', landing: true, step: 4, steps: 4, checking: 'Tests', since: now - 90 * MINUTE, stepSince: now - 14 * MINUTE, run: { stage: '"Land"', phase: 'Running' } }),
    ] },
    next: { total: 3, tickets: [
      ticket(1949, 'Plan: move to Glacier', { asks: true, question: 'Keep the old Plan screen for one more release?', status: 'needs_decision' }),
      ticket(1954, TITLES[1], { status: 'todo', forSlot: true, step: 1 }),
      ticket(1953, TITLES[2], { status: 'todo', after: ['ov-1954'] }),
    ] },
    initiatives: { initiatives: [
      { id: 'i-1', place: 1, name: 'The app looks native', done: 14, total: 17, next: 'Home, motion and touch', outcome: 'Each platform’s own look.' },
      { id: 'i-2', place: 2, name: 'One screen for both', done: 4, total: 6, next: 'The Plan' },
    ] },
    rulings: { total: 1, rulings: [{ id: 'r-1', number: 160, keys: ['R-160'], decision: 'Screens are shared between the app and the web', why: 'One screen is fixed once', reversal: 'Each platform draws its own again.', at: now - 26 * 60 * MINUTE }] },
  }
}
/// What the failed one's ⋯ menu offers.
export const LANDING_REPAIRS = [
  { item: 'a', kind: 'resolve', guard: 'g', label: 'Resolve Step · ov-1958', confirm: 'The step’s result is read again from what it left.', destructive: false, reasonLabel: null },
  { item: null, kind: null, guard: '', label: 'Close Landing', confirm: 'Closes the failed landing’s record. Its history stays, and its commits and tickets aren’t touched.', destructive: true, reasonLabel: 'Why It Is Over' },
]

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

/// The stand-in's other workspaces (ov-2246): each with a chat, a Board and questions of its own, so that what is one's can be
/// told from another's on every screen. `says` is its orchestrator's last words.
export interface OtherSpace { id: string; name: string; repository: string; ago: number; unread?: boolean; working?: boolean; key: string; says: string; tickets: string[]; asks: string[] }
export const OTHERS: readonly OtherSpace[] = [
  { id: 'kitchen', name: 'Main', repository: 'kitchen-robot', ago: 9, unread: true, key: 'kr', says: 'The gripper holds a wet plate now. Two choices for you before I order the second arm.',
    tickets: ['Hold a wet plate', 'Find the sink in the dark', 'Stop when a hand is near', 'Order the second arm', 'Stack bowls by size', 'Wipe the counter after'], asks: ['Order the arm with the longer reach?', 'Let it run while nobody is home?'] },
  { id: 'notes', name: 'Main', repository: 'notes-app', ago: 1, working: true, key: 'na', says: 'Working on the import from paper notebooks',
    tickets: ['Read a photo of a page', 'Search by what was drawn', 'Share one note by a link', 'Keep a note offline'], asks: [] },
  { id: 'shop', name: 'Main', repository: 'flower-shop', ago: 27 * 60, key: 'fs', says: 'The spring prices are on the site, and the old ones are gone.',
    tickets: ['Show what is in season', 'Take orders by phone', 'Print the cards'], asks: ['Deliver on Sundays too?'] },
]
export const orchestratorOf = (workspace: string): string => workspace === WORKSPACE ? ORCHESTRATOR : `${ORCHESTRATOR}-${workspace}`

/// What the others ask, as `needsList` has them.
export const otherNeeds = (now: number): object[] => OTHERS.flatMap(({ id, key, asks }, nth) => asks.map((question, i) => ({
  id: `n-${id}-${i}`, kind: 'decision', since: now - (i + 2) * 11 * MINUTE, rank: 100 + nth * 10 + i, concern: { yours: true }, workspace_id: id, question,
  task: { id: `${key}-${i + 1}`, key: `${key}-${i + 1}`, title: question.replace('?', '') }, actions: [{ id: 'yes', title: 'Yes', primary: true }, { id: 'no', title: 'Not yet' }],
})))

/// One's Board, in `boardRead`'s shape.
export function otherBoard(now: number, { id, key, tickets }: OtherSpace): object {
  const day = new Date(now)
  return { today: day.setHours(0, 0, 0, 0), workspace: id, summaries: tickets.map((title, i) => ({ id: `${key}-${i + 10}`, key: `${key}-${i + 10}`, title, status: i < 2 ? 'in_progress' : 'todo', since: now - (i + 1) * 31 * MINUTE, rank: i, agent: AGENTS[i % AGENTS.length] })) }
}
export const otherAgent = ({ id, working }: OtherSpace): object => ({ ...orchestratorAgent(), id: `a-orch-${id}`, terminal: orchestratorOf(id), workspace: id, ...(working && { doing: 'Working' }) })
export function otherThread(now: number, { id, ago, says, tickets }: OtherSpace): object[] {
  const row = (i: number, back: number) => ({ id: `${id}-r${i}`, v: 1, thread: orchestratorOf(id), ord: i + 1, at: now - back * MINUTE })
  return [...tickets.flatMap((title, i) => [
    { ...row(i * 2, ago + 200 - i * 9), kind: 'turn', text: `How far is “${title}”?` },
    { ...row(i * 2 + 1, ago + 198 - i * 9), kind: 'prose', text: `“${title}” has a plan and a place to work.\n\nI will say when it asks for something, and what it costs before anything is bought.` },
  ]), { ...row(tickets.length * 2, ago), kind: 'prose', text: says }]
}

/// Every workspace's row (glacier_chats.rs's `Chat`), with what waits in each by `waiting`.
export const chatRow = (now: number, id: string, waiting: number): object => {
  const at = OTHERS.findIndex(each => each.id === id), { ago, unread, working, ...other } = OTHERS[at] ?? { name: 'Main', repository: 'farcooler', ago: 4, says: 'Nothing new since the last landing.' }
  return {
    id, v: now, rank: at + 1, name: other.name, repository: other.repository, line: working ? 'Working…' : other.says, says: working ? 'working' : 'words', at: now - ago * MINUTE, unread,
    needs: waiting, ...(waiting && { waiting: waiting === 1 ? '1 needs you' : `${waiting} need you` }),
  }
}
