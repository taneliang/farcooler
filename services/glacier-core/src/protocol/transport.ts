/// The one seam between the client and a runner (ARCHITECTURE.md,
/// "Protocol and transport"). The wasm session (`WebRunner`) is a `Transport`
/// through `push.ts`, over its event stream; a test or the budget check plays
/// one with `memory.ts`.
///
/// Nothing above the sync layer imports this file: screens never call the
/// runner, they read the store and call actions.

import type { Message, Outcome, Page, Repair, RowFile, Sends, Topic } from './messages'

export interface Transport {
  /// Start telling `deliver` about `topic`, from `cursor` when the caller
  /// still holds one (a resume), or from a snapshot. The returned function
  /// stops it.
  open(topic: Topic, cursor: string | null, deliver: (message: Message) => void): () => void
  /// An older page of a topic's history, before `before`.
  older(topic: Topic, before: string): Promise<Page>
  /// A write: answer, approve, retry, move. Resolves with what the runner
  /// says changed, which the store applies as the write's own truth. A change
  /// to the Plan that was taken resolves once the Plan's read after it is
  /// delivered, or none will be (ov-2074).
  write(action: Write): Promise<Message | null>
  /// The bytes of a file a thread's row draws (ov-1895).
  file?(terminal: string, file: RowFile): Promise<Uint8Array>
  /// The connection in use, or null while there is none; only ever compared.
  linked?(): object | null
  /// Whose runner the link in use, or the last one, is to; undefined where a transport only ever has one.
  runner?(): string | undefined
  /// Resolves when a write that got no answer on `than` is worth making again (ov-2239): on the next connection, or
  /// shortly, should `than` still be in use.
  relinked?(than: object | null): Promise<void>
  /// What the runner takes beside a message, or null when it can't say.
  limits?(): Limits | null
  /// The words a person left unsent in `terminal`'s own box, empty for none (ov-2235). Only where `limits().over`.
  boxDraft?(terminal: string): Promise<string>
  /// What a landing's ⋯ menu offers now, asked when it opens (ov-1759).
  repairs?(at: LandingAt, failed: boolean): Promise<Repair[]>
  /// Send one of them, with the person's reason where it asks for one, or (null) run its failed tickets again.
  repair?(at: LandingAt, repair: Repair | null, reason?: string): Promise<Outcome>
  /// Take `terminal`'s input from the device that writes to it, so a message sent here goes (ov-2034). False when
  /// the runner keeps no lease for it or refused.
  takeOver?(terminal: string): Promise<boolean>
  /// Tell `told` how this device holds `terminal`'s input each time that moves, once this device has written to it:
  /// so a device another took the terminal from says it only watches now. Returns the function that stops it.
  watchWriter?(terminal: string, told: (state: WriterState) => void): () => void
}

/// This device's hold on a terminal's input: whether it writes, and if not, its label and why, in the core's words
/// ("Viewer", "Another client took over this terminal.").
export interface WriterState {
  readonly writable: boolean
  readonly label: string
  readonly reason: string
}

export interface LandingAt { readonly workspace: string; readonly landing: string }

/// What a runner takes beside a message (`WebRunner.composeLimits`).
export interface Limits {
  readonly images: boolean
  readonly files: boolean
  /// Whether a message sent twice under one `key` is typed once (ov-2239).
  readonly once?: boolean
  /// It sends a message in place of a draft left in the agent's box (ov-2235).
  readonly over?: boolean
  /// The most bytes in one, and in all of a message's images or of its files.
  readonly each: number
  readonly total: number
}

/// A file waiting in the composer, or sent with its message. An `image` goes
/// into the agent's box as one; anything else is put on the runner, and the
/// agent is given its path.
export interface Attachment {
  readonly id: number
  readonly name: string
  readonly mime: string
  readonly image: boolean
  readonly data: Uint8Array
}

/// What a file is attached from: a browser's `File`, or what the app's picker gave.
export type Attachable = Pick<File, 'name' | 'type' | 'size' | 'arrayBuffer'>

/// What a message goes in place of (ov-2235).
export interface Over { readonly expected: string | null }

export type Write =
  /// Answer a Needs you item on the runner it came from (`runner`, "" for
  /// the one in front): one of its answers, or a reply (a `decide` press
  /// whose body is what the person wrote).
  | { action: 'answer'; need: string; runner: string; press: Sends }
  | { action: 'retry'; ticket: string }
  | { action: 'move'; ticket: string; status: string }
  /// A message to an agent, as the person typed it (ov-1739): `pasted` is
  /// what of `text` they pasted, which the runner puts in as a paste.
  /// `files` is what they attached, when they did. With `over`, it goes in place of the draft in the agent's box:
  /// those words as `boxDraft` read them, or null for one that can't be read, which claude puts aside itself.
  | { action: 'say'; terminal: string; text: string; pasted: readonly string[]; files?: readonly Attachment[]; over?: Over; key?: string }
  /// Add a note to a ticket, on the runner it is on ("" for the one in front).
  | { action: 'note'; ticket: string; runner: string; text: string }
  /// An open ticket was read, up to `through` by the runner's clock.
  | { action: 'seen'; workspace: string; ticket: string; through: number }
  /// A workspace's chat was read, up to `at` by the runner's clock: its row's own (ov-2246).
  | { action: 'chatRead'; workspace: string; at: number }
  | { action: 'rename'; terminal: string; name: string }
  /// Stop the terminal and take it away.
  | { action: 'close'; terminal: string }
  /// Keep one ruling, or every standing one, of a board (ov-1758).
  | { action: 'keep'; workspace: string; ruling: string }
  | { action: 'keepAll'; workspace: string }
  /// Set an initiative's Next line.
  | { action: 'next'; workspace: string; initiative: string; text: string }
  /// Put a ticket that is next before another of the board's, or after it, and an initiative at place `to` of the
  /// ranking, 1 being first (ov-2074).
  | { action: 'moveTicket'; workspace: string; ticket: string; anchor: string; after: boolean }
  | { action: 'moveTheme'; workspace: string; initiative: string; to: number }
  /// Stop the turn the agent is on.
  | { action: 'stop'; terminal: string }
  /// Bring back a terminal that failed, exited or was lost.
  | { action: 'restart'; terminal: string }
  /// Open an agent on a ticket that has none (ov-2033), in the ticket's worktree or in one made for it.
  | { action: 'startAgent'; ticket: string; agent: string }
  /// Open an orchestrator for a workspace that has none running.
  | { action: 'start'; workspace: string; agent: string }

/// The writes the Plan makes.
export type PlanWrite = Extract<Write, { action: 'keep' | 'keepAll' | 'next' | 'moveTicket' | 'moveTheme' }>

/// Bytes a transport has carried, for the budget's bytes-per-minute.
export interface Metered {
  readonly bytesIn: number
}
