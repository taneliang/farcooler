/// The one seam between the client and a runner (ARCHITECTURE.md,
/// "Protocol and transport"). Today's wasm session (`WebRunner`) is wrapped
/// in a `Transport` by `polling.ts` until the runner pushes (ov-1754's data
/// plan); a test or the budget check plays one with `memory.ts`.
///
/// Nothing above the sync layer imports this file: screens never call the
/// runner, they read the store and call actions.

import type { Message, Page, Topic } from './messages'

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
  | { action: 'answer'; need: string; option: string }
  | { action: 'approve'; need: string }
  | { action: 'retry'; ticket: string }
  | { action: 'move'; ticket: string; status: string }

/// Bytes a transport has carried, for the budget's bytes-per-minute.
export interface Metered {
  readonly bytesIn: number
}
