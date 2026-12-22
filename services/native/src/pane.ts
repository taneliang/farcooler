/// The orchestrator pane's rules as pure functions (ov-1981), so the Node
/// tests check them without React Native: what it says from the store's
/// thread, draft and seat, and where its thread is scrolled to after the
/// window turns. Where the pane goes at each width is glacier-core's
/// select/layout.ts; the drawing is screens/NativeOrchestrator.tsx.
///
/// No imports beyond types: the Node tests load this file as it is.

import type { Draft } from '@farcooler/glacier-core/store/store'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { ThreadView } from '@farcooler/glacier-core/select/thread'
import type { ThreadWords } from '@farcooler/web-client/glacier/components/composer/words'

/// A place in the thread: a line, and how far through it (0 to 1).
export interface Place { line: string; through: number }

/// The line at `offset` from the start of the list. `lines` are in the list's order (newest first: it is inverted), and
/// every one between its start and what is on screen has been drawn, so has a height. Null past the ones that have.
export function placeAt(lines: readonly string[], heights: ReadonlyMap<string, number>, offset: number): Place | null {
  let at = 0
  for (const line of lines) {
    const height = heights.get(line)
    if (height === undefined) return null
    if (height > 0 && offset < at + height) return { line, through: Math.max(0, offset - at) / height }
    at += height
  }
  return null
}

/// How far from the start of the list `place` is now, or null when its line has gone.
export function offsetOf(lines: readonly string[], heights: ReadonlyMap<string, number>, place: Place): number | null {
  let at = 0
  for (const line of lines) {
    if (line === place.line) return at + place.through * (heights.get(line) ?? 0)
    at += heights.get(line) ?? 0
  }
  return null
}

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
  /// Why the last message didn't go, in the core's words; null when it went.
  notSent: string | null
  /// There is an orchestrator to send to.
  live: boolean
}

/// `opening` is whether the Agents list (or, with an orchestrator, its thread) is still being read.
export function paneSays(view: ThreadView, draft: Draft, seat: Entity<'seat'> | undefined, terminal: string | null, opening: boolean, words: ThreadWords): PaneSays {
  const empty = !draft.text.trim() && !(draft.files ?? []).length
  const why = draft.why ?? ''
  // A slash command's refusal has its own words, as the web pane's.
  const notSent = draft.notSent ? ((draft.text.trimStart().startsWith('/') && words.refused[`${why}:command`]) || words.refused[why] || words.notSent) : null
  return {
    firstRun: view.empty && !opening && seat?.state !== 'ended',
    stopping: !seat && view.working && empty,
    doing: !seat ? view.doing : null,
    notSent,
    live: !seat && terminal !== null,
  }
}
