/// One set of sample data for every picture here, now and proposed (ov-2318), in the runner's own shapes.
///
/// It is the app's own stand-in (services/native/src/fixture.ts) with two faults mended, both of which only show once a
/// row says its key: that one repeats ten titles down the Board, and gives ov-1951 another title there than in Needs you.
/// The 24 drafts, the ages, the landings' states and the questions are as the app's own pictures have them.
///
/// `plan` and `agents` are what the client is already told by its `plan` and `agents` topics, which the lists don't draw.

export const WORKSPACE = 'w'
const MINUTE = 60_000

/// key, title, status, agent, [what the plan says of it now], [the agent and model at work], [branch]
export const TICKETS = [
  [1951, 'Board: keep the tab across a reload', 'needs_decision', 'claude', 'Waits on you: allow a command', 'Claude · Opus', 'ov-1951-keep-tab'],
  [1949, 'Plan: move to Glacier', 'needs_decision', '', 'Waits on you: keep the old Plan screen?', '', 'ov-1949-plan'],
  [1944, 'Passkey refusals', 'in_review', 'codex', 'Waits on your review', 'Codex · GPT-5', 'ov-1944-passkeys'],
  [1940, 'Relay regions', 'needs_decision', '', 'Waits on you: which relay region?', '', 'ov-1940-regions'],
  [1955, "Landings: show the gate's repairs", 'in_progress', 'claude', 'Lander · in the gate, tests', 'Claude · Sonnet', 'ov-1955-repairs'],
  [1958, 'Push: one notice per question', 'in_progress', 'claude', 'Failed: conflicts with main', 'Claude · Opus', 'ov-1958-one-notice'],
  [1957, 'Search: rank exact keys first', 'in_progress', 'codex', 'Waits to land, after ov-1955', 'Codex · GPT-5', 'ov-1957-rank'],
  [1959, 'Thread: page older rows by 100', 'in_progress', 'claude', 'Builder · step 2 of 4, writing tests', 'Claude · Opus', 'ov-1959-paging'],
  [1960, 'Composer: keep pasted files on a reload', 'in_progress', 'claude', 'Builder · step 1 of 4, reading', 'Claude · Sonnet', 'ov-1960-pasted'],
  [1952, 'Pane: remember docked or folded', 'in_progress', 'codex', 'Reviewer · step 3 of 4, second round', 'Codex · GPT-5', 'ov-1952-pane'],
  [1948, 'Native app: the session key in the Keystore', 'in_progress', 'claude', 'Builder · step 3 of 4, on an emulator', 'Claude · Opus', 'ov-1948-keystore'],
  [1947, 'Sign-in: name the device in the list', 'in_progress', 'claude', 'Builder · step 2 of 4, building', 'Claude · Sonnet', 'ov-1947-device'],
  [1946, 'Terminal: find words in the scrollback', 'in_progress', 'claude', 'Builder · step 2 of 4, building', 'Claude · Opus', 'ov-1946-find'],
  [1945, 'Changes: keep the place between rounds', 'in_progress', 'codex', 'Reviewer · step 3 of 4, first round', 'Codex · GPT-5', 'ov-1945-place'],
  [1943, 'Runner: log its own CPU once an hour', 'todo', '', 'Starts when a slot frees'],
  [1942, 'Needs you: say who asks', 'todo', '', 'Starts when a slot frees'],
  [1941, 'Landings: open the failed step’s log', 'todo', '', 'Starts when ov-1955 lands'],
  [1939, 'Board: type a key to find a ticket', 'todo', '', 'Starts when ov-1957 lands'],
  [1938, 'Home: agents by how long they have run', 'todo', '', 'Ready to start'],
  [1937, 'Push: badge only what is yours', 'todo', '', 'Starts when ov-1958 lands'],
  [1936, 'Relay: try again after sleep', 'todo', '', 'Starts when ov-1940 lands'],
  [1935, 'Thread: copy a table as Markdown', 'todo', '', 'Ready to start'],
  [1934, 'Brief: show what changed since you read it', 'todo', '', 'Ready to start'],
  [1933, 'Sign-in: one sentence for each refusal', 'todo', '', 'Starts when ov-1944 lands'],
  [1932, 'Plan: move a ticket by keyboard', 'todo', '', 'Starts when ov-1949 lands'],
  [1931, 'Terminal: paste without the last newline', 'todo', '', 'Ready to start'],
  [1930, 'Composer: one line until you type', 'done', '', 'On main'],
  [1929, 'Board: age by the minute', 'done', '', 'On main'],
  [1928, 'Landings: group by day', 'done', '', 'On main'],
  [1927, 'Changes: wrap long lines', 'done', '', 'On main'],
  [1926, 'Thread: fold a long command’s output', 'done', '', 'On main'],
  [1925, 'Runner: say when its disk is nearly full', 'done', '', 'On main'],
  [1924, 'Needs you: oldest first', 'done', '', 'On main'],
  [1923, 'Push: open the question it is about', 'done', '', 'On main'],
]
const DRAFTS = [
  'Board: a menu on each row', 'Landings: say who landed it', 'Thread: jump to the last question', 'Terminal: bigger text by pinch', 'Relay: show which region is used',
  'Home: group agents by stage', 'Plan: fold what is done', 'Changes: next file by key', 'Brief: link tickets by key', 'Sign-in: list passkeys by name', 'Push: quiet hours',
  'Composer: send with a template', 'Runner: show its version', 'Board: filter by agent', 'Needs you: answer from the lock screen', 'Landings: copy a commit’s hash',
  'Thread: show when a day changes', 'Terminal: clear the scrollback', 'Changes: collapse a whole folder', 'Plan: a date for each initiative', 'Home: last seen for each device',
  'Brief: tick an item by hand', 'Search: remember the last five', 'Push: one sound for all',
]
const idOf = n => `t-${n}`, keyOf = n => `ov-${n}`
const titleOf = n => TICKETS.find(([key]) => key === n)[1]

/// `needs_you.list`.
export function needsList(now) {
  const since = n => now - (n + 1) * 7 * MINUTE
  const at = (n, yours) => ({ since: since(n), rank: n, concern: { yours }, workspace_id: WORKSPACE })
  const task = n => ({ id: idOf(n), key: keyOf(n), title: titleOf(n) })
  return { items: [
    { id: 'n-permission', kind: 'ask', ...at(0, true), question: 'Allow `cargo test -p farcooler-client`?\n\nThe builder wants to run the client crate\'s tests.', detail: 'The command reads and writes only its own target directory.',
      task: task(1951), terminal: { id: 'builder-1', label: 'builder-1' }, ask_id: 'a1', actions: [{ id: 'yes', title: 'Allow', primary: true }, { id: 'no', title: 'Deny', destructive: true }] },
    { id: 'n-decision', kind: 'decision', ...at(1, true), question: 'Keep the old Plan screen for one more release?\n\nThe new Plan draws every section the old one did except the archive.\n\nKeeping the old screen costs one more route; dropping it now loses the archive until ov-1950 lands.',
      task: task(1949), actions: [{ id: 'Keep it', title: 'Keep it', primary: true }, { id: 'Drop it now', title: 'Drop it now' }] },
    { id: 'n-review', kind: 'review', ...at(2, true), question: 'Ready for review', detail: 'Four files change. The landing gate is green.', task: task(1944), worktree: { insertions: 212, deletions: 40 }, actions: [{ id: 'approve', title: 'Approve' }] },
    { id: 'n-other', kind: 'decision', ...at(3, false), question: 'Which relay region should the EU runners use?\n\nFrankfurt is 9 ms closer for both EU runners; Amsterdam is where the TURN server already runs.',
      task: task(1940), actions: [{ id: 'Frankfurt', title: 'Frankfurt', primary: true }, { id: 'Amsterdam', title: 'Amsterdam' }] },
    ...DRAFTS.map((title, i) => ({ id: `n-bulk-${i}`, kind: 'decision', ...at(4 + i, false), question: `Approve the draft for ticket ${1900 - i}?\n\nThe orchestrator drafted this ticket from the plan. Approve to put it in To Do.`,
      task: { id: idOf(1900 - i), key: keyOf(1900 - i), title }, actions: [{ id: 'Approve', title: 'Approve', primary: true }] })),
  ] }
}

/// One Board read.
export function boardRead(now) {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  const today = day.getTime()
  const row = ([n, title, status, agent], i) => ({ id: idOf(n), key: keyOf(n), title, status, since: status === 'done' ? Math.max(today, now - (i - 25) * 31 * MINUTE) : now - (i + 1) * 47 * MINUTE, rank: i, agent })
  const backlog = DRAFTS.slice(0, 20).map((title, i) => ({ id: idOf(1900 - i), key: keyOf(1900 - i), title, status: 'backlog', since: now - (i + 20) * 60 * MINUTE, rank: 100 + i, agent: '' }))
  return { today, workspace: WORKSPACE, summaries: [...TICKETS.map(row), ...backlog] }
}

/// One landings read.
export function landingsRead(now) {
  const two = n => String(n).padStart(2, '0')
  const dayOf = at => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
  const commit = (n, title, review_rounds = 0) => ({ task: idOf(n), key: keyOf(n), title, sha: (0x1a2b3c4d5e + n * 7919919).toString(16), review_rounds })
  const landing = (n, since, phase, commits, more = {}) => {
    const at = new Date(since)
    return { id: `l-${n}`, version: 1, state: phase, phase, phase_since: since, state_since: since, day: dayOf(at), clock: `${two(at.getHours())}:${two(at.getMinutes())}`, title: 'Landing', commits, ...more }
  }
  const step = (id, kind, progress) => ({ id, kind, progress })
  const OLDER = ['Terminal: keep its size when folded', 'Board: a tab for the backlog', 'Sign-in: a passkey on a new phone', 'Thread: links open the ticket', 'Push: no notice for your own answer', 'Runner: update without a restart', 'Changes: comment on a line', 'Plan: keep a decision']
  return { workspace: WORKSPACE, today: dayOf(new Date(now)), landings: [
    landing(1955, now - 14 * MINUTE, 'gating_locally', [commit(1955, titleOf(1955))], { steps: [step('base', 'AwaitBase', 'done'), step('fold', 'Fold', 'done'), step('gate', 'Run', 'active'), step('push', 'Push', 'unstarted'), step('ci', 'AwaitCi', 'unstarted')] }),
    landing(1944, now - 52 * MINUTE, 'ready_to_land', [commit(1944, titleOf(1944), 3)]),
    landing(1957, now - 30 * MINUTE, 'waiting_for_previous_landing', [commit(1957, titleOf(1957))]),
    landing(1958, now - 80 * MINUTE, 'stalled', [commit(1958, titleOf(1958), 5)], { reason: 'The merge conflicts with main in services/web/src/client/app.tsx' }),
    ...Array.from({ length: 24 }, (_, i) => {
      const n = 1930 - i
      if (i === 0) return landing(n, now - 74 * MINUTE, 'landed', [commit(1930, titleOf(1930), 2), commit(1929, titleOf(1929)), commit(1928, titleOf(1928))], { summary: 'The message box, ages and days' })
      return landing(n - 2, now - (i * 96 + 74) * MINUTE, 'landed', [commit(n - 2, TICKETS.find(([key]) => key === n - 2)?.[1] ?? OLDER[i % OLDER.length], i % 4)])
    }),
  ] }
}

/// The other workspaces on this runner. The app's stand-in has one, so the sidebar's others are added here.
export const WORKSPACES = [
  { id: WORKSPACE, name: 'farcooler', line: 'Building 7 tickets, one in the gate', needs: 28, current: true },
  { id: 'v', name: 'verdela', line: '2 agents at work', needs: 1 },
  { id: 'n', name: 'notes-site', line: 'Idle', needs: 0 },
]
