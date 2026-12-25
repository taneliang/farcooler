/// The orchestrator pane's rules as pure functions (ov-1981), so the Node
/// tests check them without React Native: what it says from the store's
/// thread, draft and seat. Where the pane goes at each width is glacier-core's
/// select/layout.ts; the drawing is screens/NativeOrchestrator.tsx.
///
/// The Node tests load this file as it is.

import type { Draft } from '@farcooler/glacier-core/store/store'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { ThreadView } from '@farcooler/glacier-core/select/thread'
import { refusedOf, type ThreadWords } from '@farcooler/glacier-core/select/thread'

/// What the pane says above its thread while the app is on a launch address (ov-2045).
export function localLine(address: string): string {
  return `Local runner at ${address}`
}

/// What the pane draws, beside its thread.
export interface PaneSays {
  /// No row, agent line or question, and the Agents list read: what it does, and three asks.
  firstRun: boolean
  /// Send is Stop: the orchestrator works and the box is empty.
  stopping: boolean
  /// The faint last line: what it is doing.
  doing: string | null
  /// Why the last message didn't go or the last file wasn't attached, in the core's words; null when it did.
  notSent: string | null
  /// There is an orchestrator to send to.
  live: boolean
}

/// `opening` is whether the Agents list (or, with an orchestrator, its thread) is still being read.
export function paneSays(view: ThreadView, draft: Draft, seat: Entity<'seat'> | undefined, terminal: string | null, opening: boolean, words: ThreadWords): PaneSays {
  const empty = !draft.text.trim() && !(draft.files ?? []).length
  return {
    firstRun: view.empty && !opening && seat?.state !== 'ended',
    stopping: !seat && view.working && empty,
    doing: !seat ? view.doing : null,
    notSent: refusedOf(draft, words.refused, words.notSent),
    live: !seat && terminal !== null,
  }
}
