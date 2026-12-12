/// What the subscription layer hears from a runner, whatever carries it
/// (ARCHITECTURE.md, "Protocol and transport"). Every server fact is an
/// entity of one kind, named by an id that never changes, with a `v` that is
/// different whenever the entity says something else (the core's is a hash of
/// what it says). `v` is not an order: order comes from the cursor, and a
/// snapshot or a delta replaces what is held.
///
/// Three messages, the same for every topic:
/// - `snapshot`: the whole topic as of `cursor`. It replaces what the store
///   held for that topic (entities missing from it are removed).
/// - `delta`: what changed after `from`, up to `cursor`. Applied only when
///   `from` is the cursor the layer holds; otherwise the layer asks again.
/// - `reset`: the runner lost the thread (a restart, `events_missed`, a new
///   projection epoch): re-read the topic.
///
/// A `page` answers a history request (older rows of a thread, earlier
/// landings) and only ever adds entities, never changing one already held;
/// it never moves the cursor.

/// Every kind of entity the store holds, and its fields. A new entity is
/// added here and in `KINDS` and nowhere else (ARCHITECTURE.md, "Adding an
/// entity").
///
/// They are view models, made by the shared core (crates/client, through
/// the wasm module) from the runner's records, as ruling R-112 has it: the
/// client never maps a status word to a group or a title, it shows what the
/// core says. So a ticket names its group, and a group carries its title,
/// its tab and its place.
export interface Entities {
  /// A ticket as a row on the Board, Needs you and Plan: the summary, never
  /// the whole record (intent, acceptance and notes are the brief's read).
  ticket: {
    id: string
    v: number
    key: string
    title: string
    /// The `group` it is drawn under on the Board.
    group: string
    /// Milliseconds since the epoch, for its age.
    since: number
    /// Its place within its group, lowest first, as the core orders it.
    rank: number
    agent?: string
    /// The workspace whose Board it is on.
    workspace?: string
    /// The row's status glyph and the tooltip that names its state (and its
    /// agent), as the core chose them (ov-1756). The client never maps a
    /// status word to either.
    glyph?: 'todo' | 'run' | 'ask' | 'done' | 'fail'
    detail?: string
    /// A write on it is on its way to the runner (set only by an optimistic
    /// layer): which action, so the row can say so in the core's words.
    pending?: string
  }
  /// One of the Board's groups (ov-1751: Needs you, In progress, Up next,
  /// Landed today; Backlog and Done as tabs), as the core names and orders
  /// them.
  group: {
    id: string
    v: number
    title: string
    /// The tab it is on, and that tab's name.
    tab: string
    tabTitle: string
    /// Its place among all groups: tabs in the order of their first group.
    order: number
  }
  /// One row of an agent's thread (the runner's `agent.rows`), by row id,
  /// as the core projects it for the pane (crates/client glacier_thread.rs).
  row: {
    id: string
    v: number
    /// The thread it belongs to: its terminal.
    thread: string
    /// Its place, never renumbered: the history cursor.
    ord: number
    /// How it is drawn; the words are the core's. `turn` is the person's
    /// message, `prose` the agent's, `tool` one line for a call, `notice`
    /// anything nobody typed.
    kind: 'turn' | 'prose' | 'tool' | 'ask' | 'notice'
    text: string
    /// The newest turn, while the agent is on it: Send becomes Stop.
    working?: boolean
    /// A `notice` that is a turn nobody typed: it starts and ends the agent's
    /// work like any turn, and with no words it draws no line.
    turn?: boolean
    /// A tool line's state.
    state?: 'run' | 'done' | 'fail'
    /// A note under the row, in the core's words ("Waiting to send").
    note?: string
    /// When it happened (ms), where the row says: what places a landing
    /// among the rows.
    at?: number
  }
  /// A landing on main or a failed gate, as one line in the orchestrator's
  /// thread (ov-1751): what landed, its counts, and when. It opens the
  /// landing on the Landings page.
  landing: {
    id: string
    v: number
    /// The ticket it landed or failed, and the core's line and counts.
    ticket?: string
    text: string
    detail?: string
    /// The workspace it landed in: the thread draws only its own.
    workspace: string
    /// When, in milliseconds since the epoch, and the core's words for it.
    at: number
    time: string
    failed?: boolean
  }
  /// One row of the sidebar's Agents list (ov-1751 §2): the orchestrator,
  /// each agent with its status glyph, and plain shells, as the core orders
  /// and words them. The glyph is the core's: the client never maps a status
  /// word to one.
  agent: {
    id: string
    v: number
    /// The terminal it is: where its thread and its Terminal tab read.
    terminal: string
    /// The core's words for the row (a ticket's title, "Orchestrator", "Shell · main").
    label: string
    /// What the tooltip adds: the ticket's id and the agent's role.
    detail?: string
    /// The core's own flags, so the client never compares a status word:
    /// this row is the orchestrator's (the pane's place in the list), and it
    /// has something to say (a question, a failure or work in hand), which
    /// the collapsed pane's rail shows as the glyph.
    orchestrator?: boolean
    urgent?: boolean
    /// A plain shell, not an agent: drawn with a terminal icon, not a glyph.
    shell?: boolean
    /// The ticket this agent works, when it has one: what a ticket page
    /// highlights in the sidebar.
    ticket?: string
    glyph: 'todo' | 'run' | 'ask' | 'done' | 'fail'
    /// A building agent's fill, 0 to 1.
    progress?: number
    /// The orchestrator pane's live line for a started agent, in the core's
    /// words: who, and what it is doing now.
    line?: string
    /// Its place in the list, lowest first: the orchestrator, agents, shells.
    rank: number
    /// The workspace whose Agents list it is in; none for a shell the runner places in none.
    workspace?: string
  }
  /// A thing waiting on a person (`needs_you.list`).
  need: {
    id: string
    v: number
    ticket?: string
    kind: string
    text: string
    since: number
    /// The workspace it was asked in, whose orchestrator thread draws it; none for an item the runner places in none.
    workspace?: string
    /// A question the pane draws as a card: who asks, in the core's words,
    /// what it adds, and the buttons that answer it. Absent for an item this
    /// browser can't answer.
    who?: string
    detail?: string
    options?: readonly { id: string; label: string; primary: boolean }[]
    /// How the core says an answer goes: to an ask's held hook on its
    /// terminal, or as a note on a task (a decision).
    via?: { terminal: string; ask: string } | { task: string }
  }
}

export type Kind = keyof Entities
export type Entity<K extends Kind = Kind> = Entities[K]
export const KINDS: readonly Kind[] = Object.freeze(['ticket', 'group', 'row', 'need', 'agent', 'landing'] as const)

/// Upserts and removals of one kind.
export type Changes = { [K in Kind]?: { put?: Entity<K>[]; drop?: string[] } }

/// What a screen asks the runner to keep it told about. `key` is the
/// topic's own name; two screens asking for the same key share one
/// subscription.
export type Topic =
  /// The Board's groups and the tickets of its first tab, kept told of every
  /// change on the board; with `tab`, a tab read a page at a time (Backlog,
  /// Done), whose changes arrive through the first.
  | { kind: 'board'; workspace: string; tab?: string }
  | { kind: 'needs' }
  | { kind: 'agents'; workspace: string }
  | { kind: 'thread'; terminal: string }
  | { kind: 'landings'; workspace: string }

export const topicKey = (topic: Topic): string => {
  switch (topic.kind) {
    case 'board': return topic.tab ? `board:${topic.workspace}:${topic.tab}` : `board:${topic.workspace}`
    case 'needs': return 'needs'
    case 'agents': return `agents:${topic.workspace}`
    case 'thread': return `thread:${topic.terminal}`
    case 'landings': return `landings:${topic.workspace}`
  }
}

/// The topics that speak for the same entities as `key`: a board's first tab
/// and its other tabs hear of one board, so what one says of a ticket holds
/// for all of them. Any other topic speaks for itself.
export const scopeOf = (key: string): string => (key.startsWith('board:') ? key.split(':', 2).join(':') : key)

export type Message =
  | { type: 'snapshot'; topic: string; cursor: string; changes: Changes; more?: string | null }
  | { type: 'delta'; topic: string; from: string; cursor: string; changes: Changes }
  | { type: 'reset'; topic: string }

/// One page of history, older than what the topic holds.
export interface Page {
  changes: Changes
  /// Where the next older page starts, or null at the beginning.
  more: string | null
}
