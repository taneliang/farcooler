// The budget check's inputs (ov-1754): a board and an orchestrator thread
// shaped like a real runner's, and the converters that feed them to today's
// client and to Glacier's.
//
// Made, not stored: `board(n)` writes `farcooler task list --json`'s shape
// with the field sizes measured on the ov board (1,761 tickets, 1,625 bytes
// a ticket, 81% done or cancelled), and `rows(n)` the runner's `agent.rows`
// with the kinds and sizes of the ov orchestrator's 1,882 rows (867 bytes a
// row: Tool 37%, Thinking 23%, Gap 16%, Prose 13%, Turn 10%). Seeded, so a
// run is the same every time. `--board FILE` and `--rows FILE` on the check
// use a real runner's output instead (glacier_wire_probe writes both).

const WORDS = ('the runner board ticket agent landing gate review web client store thread row status ' +
  'orchestrator plan needs answer approve retry build test check browser chrome measure budget frame ' +
  'scroll list virtual page bytes memory delta snapshot cursor subscription layer selector screen pane ' +
  'worktree branch commit main merge tmux session daemon protocol wire field paging history keyboard').split(' ')

/// A small deterministic generator (mulberry32).
export function random(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const words = (rand, n) => Array.from({ length: n }, () => WORDS[Math.floor(rand() * WORDS.length)]).join(' ')
const hex = (rand, n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('')
const uuid = rand => `${hex(rand, 8)}-${hex(rand, 4)}-7${hex(rand, 3)}-8${hex(rand, 3)}-${hex(rand, 12)}`

const NOW = 1_796_760_000_000

/// `done` tickets done or cancelled, and `active` others across the board's
/// other statuses, as `task list --json` prints them.
export function board({ done = 1500, active = 60, seed = 1754 } = {}) {
  const rand = random(seed)
  const workspace = uuid(rand)
  const repository = uuid(rand)
  const statuses = ['needs_decision', 'in_progress', 'in_review', 'todo', 'backlog']
  const tasks = []
  for (let i = 0; i < done + active; i++) {
    const status = i < done ? (rand() < 0.89 ? 'done' : 'cancelled') : statuses[i % statuses.length]
    const at = NOW - Math.floor(rand() * 90 * 86_400_000)
    tasks.push({
      acceptance: Array.from({ length: 2 + Math.floor(rand() * 5) }, () => ({ id: uuid(rand), met: rand() < 0.7, text: words(rand, 18) })),
      constraints: Array.from({ length: Math.floor(rand() * 3) }, () => words(rand, 10)),
      created_at: at - 86_400_000,
      id: uuid(rand),
      intent: words(rand, 70 + Math.floor(rand() * 60)),
      key: `ov-${i + 1}`,
      labels: rand() < 0.2 ? ['web'] : [],
      repository_id: repository,
      resource_version: 1,
      short: hex(rand, 8),
      stale_for_seconds: Math.floor(rand() * 10_000),
      status,
      status_since: at,
      title: words(rand, 5 + Math.floor(rand() * 7)).replace(/^./, c => c.toUpperCase()),
      updated_at: at,
      wait: null,
      waiting_on: [],
      workers: [],
      workspace,
      worktree_id: null,
    })
  }
  return { reads: { floor_ms: NOW - 30 * 86_400_000, opened: [] }, tasks }
}

/// `n` rows of an orchestrator's thread, oldest first, as `agent.rows`
/// pages carry them: `{ id, ord, rev, row }` with `row` the row's JSON.
export function rows(n = 10_000, seed = 1500) {
  const rand = random(seed)
  const out = []
  let turn = null
  for (let ord = 0; ord < n; ord++) {
    const pick = rand()
    let id
    let kind
    if (pick < 0.10 || turn === null) {
      id = `turn:${uuid(rand)}`
      turn = id
      kind = { Turn: { prompt: words(rand, 10 + Math.floor(rand() * 40)), origin: 'Typed', outcome: 'Finished', activity: 'Idle', background_running: 0 } }
    } else if (pick < 0.47) {
      id = `tool:${uuid(rand)}`
      kind = { Tool: { name: rand() < 0.5 ? 'Bash' : 'Read', status: 'Done', summary: words(rand, 8), input: words(rand, 40), result: words(rand, 60), diff: [] } }
    } else if (pick < 0.70) {
      id = `think:${uuid(rand)}:0`
      kind = { Thinking: { started_ms: NOW, ended_ms: NOW + 1000 } }
    } else if (pick < 0.86) {
      id = `gap:${uuid(rand)}`
      kind = { Gap: { reason: 'compacted' } }
    } else {
      id = `prose:${uuid(rand)}`
      kind = { Prose: { text: words(rand, 20 + Math.floor(rand() * 120)), conclusion: false } }
    }
    const row = { ord, rev: ord + 1, id, turn: kind.Turn ? null : turn, provisional: false, kind }
    out.push({ id, ord, rev: ord + 1, row: JSON.stringify(row) })
  }
  return out
}

// What the shared core will send as the Board's groups (ov-1751's layout;
// ov-1742 adds the real projection to crates/client): the harness stands in
// for it, so the words here are the fixture's, not the client's.
const GROUPS = [
  { id: 'needs', title: 'Needs you', tab: 'active', tabTitle: 'Active', statuses: ['needs_decision'] },
  { id: 'progress', title: 'In progress', tab: 'active', tabTitle: 'Active', statuses: ['in_progress', 'in_review'] },
  { id: 'next', title: 'Up next', tab: 'active', tabTitle: 'Active', statuses: ['todo'] },
  { id: 'backlog', title: 'Backlog', tab: 'backlog', tabTitle: 'Backlog', statuses: ['backlog'] },
  { id: 'done', title: 'Done', tab: 'done', tabTitle: 'Done', statuses: ['done', 'cancelled'] },
]

/// The Board's groups as Glacier's group entities.
export function groups() {
  return GROUPS.map(({ statuses, ...group }, order) => ({ ...group, v: 1, order }))
}

/// The board as Glacier's ticket entities: the summary only.
export function tickets(boardJson) {
  const groupOf = new Map(GROUPS.flatMap(group => group.statuses.map(status => [status, group.id])))
  return boardJson.tasks.filter(task => groupOf.has(task.status)).map((task, rank) => ({
    id: task.id, v: task.resource_version * 1e13 + task.updated_at, key: task.key, title: task.title,
    group: groupOf.get(task.status), since: task.status_since, rank,
  }))
}

/// A reply as agents write one (ov-1895): the same words with a bold lead and some code, and by turns a list, a table or a
/// block of code after them, which `--markdown` measures the thread's budget with.
function markdown(text, ord) {
  const words = text.split(' ')
  const lead = `**${words.slice(0, 3).join(' ')}** ${words.slice(3, 6).join(' ')} \`${words[6]}\` ${words.slice(7).join(' ')}`
  const some = words.slice(0, 12)
  if (ord % 4 === 0) return `${lead}\n\n${some.slice(0, 4).map(word => `- ${word} [${word}](https://example.com/${word})`).join('\n')}`
  if (ord % 8 === 1) return `## ${words[0]}\n\n${lead}\n\n| Ticket | State |\n| --- | --- |\n${some.slice(0, 4).map((word, i) => `| ov-${i} | ${word} |`).join('\n')}`
  if (ord % 8 === 5) return `${lead}\n\n\`\`\`\n${some.join('\n')}\n\`\`\``
  return lead
}

/// A thread's rows as Glacier's row entities, shaped as crates/client's
/// glacier_thread.rs `page` makes them. Every row is kept (thinking and gaps
/// drawn as notices), so the thread is the full 10,000 lines. `styled` writes the replies in Markdown.
export function threadRows(rowsJson, thread, styled = false) {
  return rowsJson.map(r => {
    const row = JSON.parse(r.row)
    const [name, body] = Object.entries(row.kind)[0]
    const kind = name === 'Turn' ? 'turn' : name === 'Tool' ? 'tool' : name === 'Prose' ? 'prose' : 'notice'
    const text = body?.prompt ?? (styled && kind === 'prose' ? markdown(body.text, r.ord) : null) ?? body?.text ?? (body?.summary ? `${body.name} · ${body.summary}` : body?.description ?? name)
    const at = body?.started_ms ?? body?.at_ms
    return { id: r.id, v: r.rev, thread, ord: r.ord, kind, text, ...(kind === 'tool' ? { state: 'done', detail: { name: body.name, input: body.input, result: body.result } } : {}), ...(at ? { at } : {}) }
  })
}

// The board's columns, as crates/client/src/web_board.rs `board` makes them
// for today's client (STATUSES in crates/client/src/task_board_view.rs).
const COLUMNS = [
  ['needs_decision', 'Needs Decision'], ['backlog', 'Backlog'], ['todo', 'To Do'], ['in_progress', 'In Progress'],
  ['in_review', 'In Review'], ['done', 'Done'], ['cancelled', 'Canceled'],
]

/// Today's board projection (web_board::board), so the harness hands
/// today's Board exactly what the wasm session would.
export function webBoard(boardJson) {
  const columns = COLUMNS.map(([, title]) => ({ title, rows: [] }))
  for (const task of boardJson.tasks) {
    const i = COLUMNS.findIndex(([wire]) => wire === task.status)
    if (i < 0) continue
    columns[i].rows.push({ id: task.id, key: task.key, title: task.title })
  }
  return { title: 'Board', refresh: 'Refresh', empty: 'No tickets', unread: '0 unread', columns }
}
