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
  /// A ticket the palette can find (ov-1897): every one on the workspace's
  /// Board, whichever tab it shows on. A kind of its own, so searching puts
  /// nothing on the Board's lists.
  found: Entities['ticket']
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
    /// message, `prose` the agent's (Markdown), `tool` one line for a call,
    /// `files` what the agent sent, with `text` its caption, `notice` anything
    /// nobody typed.
    kind: 'turn' | 'prose' | 'tool' | 'files' | 'ask' | 'notice'
    text: string
    /// What a tool's line opens to (ov-1895); none when there is nothing to show.
    detail?: RowDetail
    /// The files the row draws: a send's, a message's own images, or the
    /// images a reply's Markdown names (each with the `src` it names).
    files?: readonly RowFile[]
    /// The newest turn, while the agent is on it: Send becomes Stop.
    working?: boolean
    /// A `notice` that is a turn nobody typed: it starts and ends the agent's
    /// work like any turn, and with no words it draws no line.
    turn?: boolean
    /// A tool line's state.
    state?: 'run' | 'done' | 'fail'
    /// A tool line's icon, the word before its path ("Read"), and the whole
    /// line while it runs ("Editing chat.css"). A ticket's Activity opens the
    /// line to `detail.result`, and shows it unasked when the call failed.
    icon?: 'file-text' | 'pencil' | 'search' | 'sparkle' | 'square-terminal'
    verb?: string
    doing?: string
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
  /// A landing as a row of the Landings page (ov-1759), as the core groups,
  /// orders and words it (crates/client glacier_landings.rs).
  landingRow: {
    id: string
    v: number
    workspace: string
    /// The group it is drawn under, its head and its place: the gate (a card,
    /// with no head), Waiting to land, Failed, then a group a day.
    group: string
    groupTitle: string
    groupOrder: number
    /// Its place within its group, lowest first.
    rank: number
    glyph: 'todo' | 'run' | 'ask' | 'done' | 'fail'
    /// The gate's fill, 0 to 1.
    progress?: number
    /// The glyph's tooltip: its state and its tickets.
    detail: string
    /// Its first ticket's key, and its tickets' titles.
    key: string
    title: string
    /// How many tickets it carries, in words, when more than one.
    meta?: string
    /// A lone ticket's review rounds, in words, when it had any; a phone leaves them out (ov-1978).
    rounds?: string
    /// Why it waits or failed, or what CI said of one that landed.
    note?: string
    /// When it landed, as a clock says it; `since` is when it last moved.
    time?: string
    since: number
    /// The gate card's steps, in order; `now` is the one it is at.
    steps?: readonly { title: string; glyph: 'todo' | 'run' | 'done' | 'fail'; now: boolean }[]
    /// Each ticket's commit; `rounds` is how many times its reviews requested changes, in words (ov-1978).
    commits: readonly { task: string; key: string; title: string; sha: string; rounds?: string }[]
    /// Its failed tickets can be run again, and its ⋯ menu may hold repairs.
    retry?: boolean
    repairs?: boolean
  }
  /// A section of the Plan (ov-1758): its head, as the core orders and words
  /// it (crates/client glacier_plan.rs).
  planSection: {
    id: string
    v: number
    workspace: string
    order: number
    /// Empty when the Plan has only something to say: `empty` is the page's then.
    title: string
    /// What the head adds: the agent places in use, or a count.
    note: string
    /// Said under the head while it has no rows.
    empty?: string
    /// What this browser may do from it: open today's drag dialog, keep every ruling.
    reorder?: boolean
    keepAll?: boolean
    /// There are more rows than it shows.
    more?: boolean
  }
  /// A line of the Plan: a ticket by its id, whichever section it is in, an
  /// initiative, or a ruling.
  planRow: {
    id: string
    v: number
    workspace: string
    section: string
    rank: number
    title: string
    /// What it is doing, why it waits, or what comes next.
    sub: string
    /// A ticket's status, with how far its run is (0 to 1); an icon on the rest.
    glyph?: 'todo' | 'run' | 'ask' | 'done' | 'fail'
    progress?: number
    icon?: 'route' | 'check'
    key?: string
    /// The ticket it opens.
    task?: string
    /// Its age is from here, or its right column says this.
    since?: number
    meta?: string
    /// When its step began, where the sub says how long that is.
    stepSince?: number
    /// The title's tooltip.
    detail?: string
    /// An initiative's Next line, where this browser may change it.
    edit?: string
    /// What opening a ruling adds, and whether this browser may keep it.
    more?: string
    keep?: boolean
  }
  /// The orchestrator's place while nothing runs in it (ov-1896), by
  /// workspace id: why, and what the core offers about it.
  seat: {
    id: string
    v: number
    state: 'none' | 'ended' | 'unknown'
    line: string
    restart?: Restart & { terminal: string }
    start?: { label: string; agent: string; agents: readonly { id: string; label: string }[]; refused?: string }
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
    /// The ticket this agent works, by id, when it has one: what its row
    /// opens, and what a ticket page highlights in the sidebar.
    ticket?: string
    glyph: 'todo' | 'run' | 'ask' | 'done' | 'fail'
    /// The glyph once its asks are answered, when `glyph` is the ask's: an
    /// answer on Needs you drops the item at once, and the row (and the
    /// collapsed pane's rail) shows this without waiting for the runner
    /// (ov-1755).
    calm?: 'todo' | 'run' | 'done' | 'fail'
    /// Its ticket page's state line ("Building · step 3 of 8"), the line once its asks are answered, and the agent
    /// and model it runs, for the line's tooltip (ov-1757).
    doing?: string
    calmDoing?: string
    harness?: string
    /// A building agent's fill, 0 to 1.
    progress?: number
    /// The orchestrator pane's live line for a started agent, in the core's
    /// words: who, and what it is doing now.
    line?: string
    /// That line once its asks are answered, when it says it asks.
    calmLine?: string
    /// Set while nothing runs in it (ov-1896): the core's word for its state,
    /// and its Restart where the runner could take one.
    stopped?: { state: string; restart?: Restart }
    /// Its place in the list, lowest first: the orchestrator, agents, shells,
    /// stopped agents.
    rank: number
    /// The workspace whose Agents list it is in; none for a shell the runner places in none.
    workspace?: string
  }
  /// A ticket's page (ov-1757), by the ticket's id: the head, the tabs and the
  /// Brief, in the core's words (`glacier_ticket::page`).
  page: {
    id: string
    v: number
    key: string
    title: string
    glyph: 'todo' | 'run' | 'ask' | 'done' | 'fail'
    state: string
    /// An agent may be building it: the state line is the agent's own while one runs.
    live?: boolean
    /// This browser may act here: message the agent, add a note.
    control?: boolean
    /// Since when, and the sentence its age goes in (`now` under a minute).
    since?: { at: number; ago: string; now: string }
    workspace?: string
    branch?: string
    worktree?: string
    /// What the Changes tab can read, and its buttons' words.
    review?: { files?: string | null; changes?: string | null; loading: string }
    /// Opening it marks it read on every device, up to here.
    seen?: number
    tabs: readonly { id: string; label: string }[]
    brief: readonly { id: string; title: string; lines?: readonly string[]; criteria?: readonly { text: string; met: boolean }[]; quiet?: boolean }[]
    /// Why the runner can't show it, as a sentence: nothing else is set then.
    missing?: string
  }
  /// One note on a ticket, as a line of its Activity.
  note: {
    id: string
    v: number
    ticket: string
    at: number
    text: string
    /// What it is and who wrote it; none on a `quiet` line, whose text says it.
    by?: string
    quiet?: boolean
    done?: boolean
  }
  /// How many files a ticket's worktree changes, by the ticket's id.
  changed: { id: string; v: number; files: number }
  /// A thing waiting on a person: one row of Needs you (ov-1755), from each
  /// runner's `needs_you.list` as the core projects it (`glacier_shell::needs`).
  /// Every word is the core's, and each answer carries what pressing it sends,
  /// so the client compares no kind.
  need: {
    id: string
    v: number
    /// The connection it came from: "" for the runner in front.
    runner: string
    /// Its group, the group's head and the group's place (Yours, Everyone
    /// else, On other runners, Runner). A `headed` group shows its head even
    /// when the list doesn't split.
    group: string
    groupTitle: string
    groupOrder: number
    headed?: boolean
    /// Its place in the whole list, lowest first.
    rank: number
    /// The row: the id column (a ticket's key, or the runner's name), its
    /// words, and what it adds at the right (a review's size).
    key: string
    title: string
    meta?: string
    /// The open item: what it is, named once ("Decision"), and its whole text.
    about: string
    body: string
    /// Its ticket: the key the row shows, and the id that opens it, on the board of `workspace`.
    ticket?: string
    task?: string
    ticketTitle?: string
    /// The terminal that asked, if one did: its agent's glyph clears with it.
    terminal?: string
    since: number
    /// The workspace it was asked in, whose orchestrator thread draws it; none for an item the runner places in none.
    workspace?: string
    /// The question's words, which the pane's card and its one-line form draw.
    text: string
    /// Who asks, in the core's words, on an item this browser can answer
    /// (the pane draws those as cards), and what it adds to the question.
    who?: string
    detail?: string
    /// It adds to the count (a quiet note does not).
    counted: boolean
    glyph: 'ask' | 'todo'
    answers: NeedAnswer[]
    /// R writes a reply, sent as the answer to the ticket's question.
    reply?: { task: string }
    /// The pull request or review thread on github.com, which the open item
    /// links in a new tab: the core carries only a link that passes the
    /// `githubLink` rule. A pull request to review has no other way forward.
    link?: string
    /// Set only by an optimistic layer.
    pending?: string
  }
}

/// What a call was called with, the lines an edit changed, and what it
/// answered, as the runner cut them.
export interface RowDetail {
  name: string
  input?: string
  diff?: readonly (readonly string[])[]
  result?: string
}

/// One file of a thread's row: what the runner is asked for (a send's file, or
/// a message's image, by its row and place, never a path), and how the runner
/// says to draw it.
export interface RowFile {
  from: 'file' | 'image'
  row: string
  index: number
  name: string
  mime: string
  /// Its size in words, "48 KB"; empty when the runner doesn't say.
  size: string
  /// A picture to draw, and whether to draw it before it is asked for.
  image: boolean
  auto: boolean
  /// Small enough to fetch at all.
  fetchable: boolean
  /// The destination a reply's Markdown names it by.
  src?: string
}

/// One of an item's answers: its words and what pressing it sends.
export interface NeedAnswer {
  id: string
  title: string
  /// Needs you's recommended answer: every open item has one.
  primary?: boolean
  /// The runner (or a draft) names it primary: what the pane's card fills.
  marked?: boolean
  destructive?: boolean
  press: Press
}

/// The presses that send something to a runner.
export type Sends = Extract<Press, { how: 'ask' | 'decide' }>

/// What an answer does on its runner: answers an agent's ask, writes the
/// answer to a ticket's question (a decision, a draft's Approve), or opens the
/// agent's terminal and sends nothing.
export type Press =
  | { how: 'ask'; terminal: string; ask: string; option: string }
  | { how: 'decide'; task: string; body: string }
  | { how: 'open'; terminal: string }
  /// A review's button: the ticket's Changes view (ov-1894). Nothing is sent to the runner.
  | { how: 'changes'; task: string }

export type Kind = keyof Entities

/// A Restart button in the core's words; `refused` is why it is off.
export interface Restart { label: string; name: string; refused?: string }
export type Entity<K extends Kind = Kind> = Entities[K]
export const KINDS: readonly Kind[] = Object.freeze(['ticket', 'found', 'group', 'row', 'need', 'agent', 'landing', 'landingRow', 'planSection', 'planRow', 'seat', 'page', 'note', 'changed'] as const)

/// Upserts and removals of one kind.
export type Changes = { [K in Kind]?: { put?: Entity<K>[]; drop?: string[] } }

/// One of a landing's rare repairs, as its ⋯ menu offers it (crates/client
/// landing_repairs.rs): the words, and what goes back to the runner unread.
export interface Repair {
  item: string | null
  kind: string | null
  guard: string
  label: string
  /// What it does, said before the person confirms.
  confirm: string
  destructive: boolean
  /// It records the person's own words, asked for by this label.
  reasonLabel: string | null
}

/// What came of a repair or a retry, in the core's sentences; `detail` is the runner's own.
export interface Outcome {
  ok: boolean
  message: string
  detail: string | null
}

/// What a screen asks the runner to keep it told about. `key` is the
/// topic's own name; two screens asking for the same key share one
/// subscription.
export type Topic =
  /// The Board's groups and the tickets of its first tab, kept told of every
  /// change on the board; with `tab`, a tab read a page at a time (Backlog,
  /// Done), whose changes arrive through the first.
  | { kind: 'board'; workspace: string; tab?: string }
  /// Every ticket of a board, read while the palette is open (ov-1897).
  | { kind: 'search'; workspace: string }
  | { kind: 'needs' }
  | { kind: 'agents'; workspace: string }
  | { kind: 'thread'; terminal: string }
  | { kind: 'landings'; workspace: string }
  /// The Plan's sections (ov-1758). More of Next is `older`.
  | { kind: 'plan'; workspace: string }
  /// An open ticket: its page and its newest notes, older ones a page at a
  /// time. `runner` is a runner behind the one in front, when it is on one.
  | { kind: 'ticket'; id: string; runner?: string }
  /// How many files its worktree changes: apart, for git can be slow.
  | { kind: 'changed'; ticket: string; worktree: string }

export const topicKey = (topic: Topic): string => {
  switch (topic.kind) {
    case 'board': return topic.tab ? `board:${topic.workspace}:${topic.tab}` : `board:${topic.workspace}`
    case 'search': return `search:${topic.workspace}`
    case 'needs': return 'needs'
    case 'agents': return `agents:${topic.workspace}`
    case 'thread': return `thread:${topic.terminal}`
    case 'landings': return `landings:${topic.workspace}`
    case 'plan': return `plan:${topic.workspace}`
    case 'ticket': return `ticket:${topic.id}${topic.runner ? `@${topic.runner}` : ''}`
    case 'changed': return `changed:${topic.ticket}:${topic.worktree}`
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
