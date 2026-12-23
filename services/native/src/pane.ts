/// The orchestrator pane's rules as pure functions (ov-1981), so the Node
/// tests check them without React Native: where the pane goes at a window
/// width, and what it says from the store's thread, draft and seat. The
/// drawing is screens/NativeOrchestrator.tsx.
///
/// The pane is the app's main surface (R-159): from 744 px it is docked
/// beside the page, upright and landscape, and the page drills in and back
/// beside it (ov-1976, ov-1910 option 2). Its width grows with the window:
/// 340 at the smallest iPad, 360 from 952, 400 from 1100 and 456, the web's
/// docked pane, from 1376. Under 744 (a phone) it is a screen of its own,
/// the first after Needs you.
///
/// No imports beyond types: the Node tests load this file as it is.

import type { Draft } from '@farcooler/glacier-core/store/store'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { ThreadView } from '@farcooler/glacier-core/select/thread'
import type { ThreadWords } from '@farcooler/web-client/glacier/components/composer/words'

/// The narrowest window the pane is docked in: the smallest iPad, upright.
export const DOCK_MIN = 744

/// The docked pane's width at a window `width` (points), or null below DOCK_MIN.
export function paneWidth(width: number): number | null {
  if (width < DOCK_MIN) return null
  if (width < 952) return 340
  if (width < 1100) return 360
  if (width < 1376) return 400
  return 456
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
