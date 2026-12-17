/// The one seam between the client and a runner (ARCHITECTURE.md,
/// "Protocol and transport"). The wasm session (`WebRunner`) is a `Transport`
/// through `push.ts`, over its event stream; a test or the budget check plays
/// one with `memory.ts`.
///
/// Nothing above the sync layer imports this file: screens never call the
/// runner, they read the store and call actions.

import type { Message, Page, Sends, Topic } from './messages'

export interface Transport {
  /// Start telling `deliver` about `topic`, from `cursor` when the caller
  /// still holds one (a resume), or from a snapshot. The returned function
  /// stops it.
  open(topic: Topic, cursor: string | null, deliver: (message: Message) => void): () => void
  /// An older page of a topic's history, before `before`.
  older(topic: Topic, before: string): Promise<Page>
  /// A write: answer, approve, retry, move. Resolves with what the runner
  /// says changed, which the store applies as the write's own truth.
  write(action: Write): Promise<Message | null>
}

export type Write =
  /// Answer a Needs you item on the runner it came from (`runner`, "" for
  /// the one in front): one of its answers, or a reply (a `decide` press
  /// whose body is what the person wrote).
  | { action: 'answer'; need: string; runner: string; press: Sends }
  | { action: 'retry'; ticket: string }
  | { action: 'move'; ticket: string; status: string }
  /// A message to an agent, as the person typed it (ov-1739): `pasted` is
  /// what of `text` they pasted, which the runner puts in as a paste.
  | { action: 'say'; terminal: string; text: string; pasted: readonly string[] }
  /// Stop the turn the agent is on.
  | { action: 'stop'; terminal: string }
  /// Bring back a terminal that failed, exited or was lost.
  | { action: 'restart'; terminal: string }
  /// Open an orchestrator for a workspace that has none running.
  | { action: 'start'; workspace: string; agent: string }

/// Bytes a transport has carried, for the budget's bytes-per-minute.
export interface Metered {
  readonly bytesIn: number
}
