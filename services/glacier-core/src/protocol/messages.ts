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

import type * as Wire from './wire-types'

export type { NeedAnswer, Restart, RowDetail, RowFile } from './wire-types'

/// What the store holds of a view model: the model, and its `v`.
type Held<T> = T & { v: number }

/// Every kind of entity the store holds. A new entity is added here and in
/// `KINDS` and nowhere else (ARCHITECTURE.md, "Adding an entity").
///
/// They are view models, made by the shared core (crates/client, through
/// the wasm module) from the runner's records, as ruling R-112 has it: the
/// client never maps a status word to a group or a title, it shows what the
/// core says. So a ticket names its group, and a group carries its title,
/// its tab and its place. Their fields are the `#[typeshare]` types of
/// crates/client's glacier_*.rs, generated into wire-types.ts
/// (scripts/gen-wire-types.sh, ov-1997): a field is added in Rust, once.
export interface Entities {
  /// A ticket as a row on the Board, Needs you and Plan (glacier_board.rs).
  /// `pending`: a write on it is on its way to the runner (set only by an
  /// optimistic layer): which action, so the row can say so in the core's words.
  ticket: Held<Wire.Ticket> & { pending?: string }
  /// A ticket the palette can find (ov-1897): every one on the workspace's
  /// Board, whichever tab it shows on. A kind of its own, so searching puts
  /// nothing on the Board's lists.
  found: Entities['ticket']
  /// One of the Board's groups (glacier_board.rs).
  group: Held<Wire.Group>
  /// One row of an agent's thread (glacier_thread.rs).
  row: Held<Wire.Row>
  /// A landing on main or a failed gate, as one line in the orchestrator's thread (glacier_landings.rs).
  landing: Held<Wire.Landing>
  /// A landing as a row of the Landings page (glacier_landings.rs).
  landingRow: Held<Wire.LandingRow>
  /// A section of the Plan, and a line of it (glacier_plan.rs).
  planSection: Held<Wire.PlanSection>
  planRow: Held<Wire.PlanRow>
  /// The orchestrator's place while nothing runs in it (glacier_shell.rs).
  seat: Held<Wire.Seat>
  /// One row of the sidebar's Agents list (glacier_shell.rs).
  agent: Held<Wire.Agent>
  /// A ticket's page (glacier_ticket.rs). `missing`: why the runner can't
  /// show it, as a sentence, set by the client when the read failed: nothing
  /// else is set then.
  page: Held<Wire.Page> & { missing?: string }
  /// One note on a ticket, as a line of its Activity (glacier_ticket.rs).
  note: Held<Wire.Note>
  /// How many files a ticket's worktree changes, by the ticket's id.
  changed: Held<Wire.Changed>
  /// A thing waiting on a person: one row of Needs you (glacier_shell.rs).
  /// `pending` is set only by an optimistic layer.
  need: Held<Wire.Need> & { pending?: string }
  /// A workspace as a row of Workspaces, by the workspace's id (glacier_chats.rs, ov-2246).
  chat: Held<Wire.Chat>
}

/// The presses that send something to a runner.
export type Sends = Extract<Press, { how: 'ask' | 'decide' }>

/// What an answer does on its runner (glacier_shell.rs's `Press`): answers an
/// agent's ask, writes the answer to a ticket's question (a decision, a draft's
/// Approve), opens the agent's terminal and sends nothing, or (a review's
/// button) opens the ticket's Changes view (ov-1894).
export type Press = Wire.NeedAnswer['press']

export type Kind = keyof Entities

export type Entity<K extends Kind = Kind> = Entities[K]
export const KINDS: readonly Kind[] = Object.freeze(['ticket', 'found', 'group', 'row', 'need', 'agent', 'landing', 'landingRow', 'planSection', 'planRow', 'seat', 'page', 'note', 'changed', 'chat'] as const)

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
  /// Every ticket of a board, read while the palette is open (ov-1897) or the app's Board is searched (ov-2208).
  | { kind: 'search'; workspace: string }
  | { kind: 'needs' }
  /// Every workspace as a chat (ov-2246): followed, as a thread is. None from a runner before it.
  | { kind: 'chats' }
  | { kind: 'agents'; workspace: string }
  /// The agents on one ticket, whatever workspace each one's terminal is in (ov-2114).
  | { kind: 'ticketAgents'; ticket: string }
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
    case 'chats': return 'chats'
    case 'agents': return `agents:${topic.workspace}`
    case 'ticketAgents': return `ticketAgents:${topic.ticket}`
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
  /// `partial`: part of the topic isn't read yet, so what is missing from it may still be there.
  | { type: 'snapshot'; topic: string; cursor: string; changes: Changes; more?: string | null; partial?: boolean }
  | { type: 'delta'; topic: string; from: string; cursor: string; changes: Changes }
  | { type: 'reset'; topic: string }

/// One page of history, older than what the topic holds.
export interface Page {
  changes: Changes
  /// Where the next older page starts, or null at the beginning.
  more: string | null
}
