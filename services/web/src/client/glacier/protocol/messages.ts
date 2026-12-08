/// What the subscription layer hears from a runner, whatever carries it
/// (ARCHITECTURE.md, "Protocol and transport"). Every server fact is an
/// entity of one kind, named by an id that never changes, with a `v` that
/// only goes up: a patch that carries an older `v` than the store holds is
/// stale and is dropped.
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
/// landings) and only ever adds entities; it never moves the cursor.

/// Every kind of entity the store holds, and its fields. A new entity is
/// added here and in `KINDS` and nowhere else (ARCHITECTURE.md, "Adding an
/// entity").
export interface Entities {
  /// A ticket as a row on the Board, Needs you and Plan: the summary, never
  /// the whole record (intent, acceptance and notes are `brief`'s).
  ticket: {
    id: string
    v: number
    key: string
    title: string
    status: TicketStatus
    /// Milliseconds since the epoch.
    since: number
    /// The board's order within its group, lowest first.
    rank: number
    agent?: string
  }
  /// One row of an agent's thread (the runner's `agent.rows`), by row id.
  row: {
    id: string
    v: number
    /// The thread it belongs to: its terminal.
    thread: string
    /// Its place, never renumbered: the history cursor.
    ord: number
    kind: 'turn' | 'prose' | 'tool' | 'ask' | 'notice'
    text: string
  }
  /// A thing waiting on a person (`needs_you.list`).
  need: {
    id: string
    v: number
    ticket?: string
    kind: string
    text: string
    since: number
  }
}

export type Kind = keyof Entities
export type Entity<K extends Kind = Kind> = Entities[K]
export const KINDS: readonly Kind[] = Object.freeze(['ticket', 'row', 'need'] as const)

export type TicketStatus =
  | 'needs_decision' | 'in_progress' | 'in_review' | 'todo' | 'backlog' | 'done' | 'cancelled'

/// Upserts and removals of one kind.
export type Changes = { [K in Kind]?: { put?: Entity<K>[]; drop?: string[] } }

/// What a screen asks the runner to keep it told about. `key` is the
/// topic's own name; two screens asking for the same key share one
/// subscription.
export type Topic =
  | { kind: 'board'; workspace: string }
  | { kind: 'needs' }
  | { kind: 'thread'; terminal: string }

export const topicKey = (topic: Topic): string => {
  switch (topic.kind) {
    case 'board': return `board:${topic.workspace}`
    case 'needs': return 'needs'
    case 'thread': return `thread:${topic.terminal}`
  }
}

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
