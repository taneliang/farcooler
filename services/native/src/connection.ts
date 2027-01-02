/// What a screen in daily use says of the connection to the runner (ov-2111):
/// the runner's own sentence (account/words.ts), whether the line has Connect,
/// and whether anything may still spin. One reading of the source's status, so
/// The runner and every screen say the same thing.
///
/// Only type imports beyond the words: the Node tests load this file as it is.

import { saysStatus } from './account/words'
import type { SourceStatus } from './runner/source'

export interface Said {
  /// The line over the screen; null while connected, and on the stand-in runner.
  line: string | null
  /// The connection waits for the person: Connect is on the line.
  waits: boolean
  /// What isn't read yet may be on its way. False once a try has failed, until one the person asked for is under way.
  spins: boolean
  /// The app came to the front then (ms) and no try has failed since (ov-2365): the usual way back in, and no fault.
  /// Null while it is still in the background.
  since?: number | null
}

export const CONNECTED: Said = { line: null, waits: false, spins: true }

/// Stopped waits for the person. So does a locked phone: before Android 15 a face unlock leaves the key locked, and the
/// passkey still gets in.
export const waitsForPress = (status: SourceStatus | null): boolean =>
  status?.state === 'stopped' || (status?.state === 'lost' && status.why === 'key_locked')

export function saidOf(status: SourceStatus | null): Said {
  if (!status || status.state === 'live' || status.state === 'closed') return CONNECTED
  return {
    line: saysStatus(status),
    waits: waitsForPress(status),
    // A dial after a failed one says why that failed.
    spins: status.state === 'signing-in' || (status.state === 'dialing' && status.why === undefined),
    ...(status.state === 'dialing' && status.since !== undefined ? { since: status.since } : {}),
  }
}

/// How long a loss may take to mend before the line says it (ov-2239).
export const QUIET_MS = 3000
/// How long the app has, from coming to the front, to be connected and read again before the line says it isn't (ov-2365).
export const BACK_MS = 10_000

/// What a line has to say: the connection is lost, or the app has just come to the front and is being connected, or it
/// is connected and the list on show is still being read again.
export type Pending = 'lost' | 'back' | 'updating' | null

/// Whether a line that has something to say is due: not until it has had the same thing to say for `QUIET_MS`
/// without a break, so a connection moved to another path sooner is never seen, nor the read that follows it: that
/// read has its own quiet time. A line shown at once (`now`) is due from then. Once due it stays so until there is
/// nothing left to say, so it never leaves the screen while the loss goes on. `changed` is told when the wait runs
/// out.
///
/// A return to the app (`since`, when it came to the front) has `BACK_MS` from then, and so has the read that follows it.
/// Each return starts from no line, whatever was due before it: the time in the background doesn't count, so nothing is
/// waited for there (`since` is null). A try that fails meanwhile is said as a loss is, or at the end of that time if
/// that is sooner.
export function lateLine(after: (run: () => void, ms: number) => () => void, changed: () => void, clock: () => number = Date.now): { say(pending: Pending, now?: boolean, since?: number | null): void; due(pending?: Pending, since?: number | null): boolean } {
  let cancel: (() => void) | null = null
  let due = false
  let waits: Pending = null
  let at = 0
  let front: number | null | undefined
  const anew = (pending: Pending, since?: number | null): boolean => pending === 'back' && since !== front
  return {
    say(pending, now = false, since) {
      const returned = anew(pending, since)
      if (returned) due = false
      const at0 = clock(), until = at0 + QUIET_MS
      const ends = pending === 'back' ? (since ?? Infinity) + BACK_MS
        : pending === 'updating' ? Math.max(until, (since ?? 0) + BACK_MS)
        : waits === 'back' && cancel ? Math.min(until, at) : until
      if (!pending || now || returned || (!due && pending !== waits)) {
        cancel?.()
        cancel = null
      }
      waits = pending
      front = pending ? since : undefined
      if (!pending || now) due = pending !== null
      else if (!due && !cancel && ends !== Infinity) {
        at = ends
        cancel = after(() => { cancel = null; due = true; changed() }, Math.max(0, ends - at0))
      }
    },
    /// Of what is being drawn, which `say` hears only once it is on screen.
    due: (pending = null, since) => due && !anew(pending, since),
  }
}
