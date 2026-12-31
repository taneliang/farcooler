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
  }
}

/// How long a loss may take to mend before the line says it (ov-2239).
export const QUIET_MS = 3000

/// What a line has to say: the connection is lost, or it is back and the list on show is still being read again.
export type Pending = 'lost' | 'updating' | null

/// Whether a line that has something to say is due: not until it has had the same thing to say for `QUIET_MS`
/// without a break, so a connection moved to another path sooner is never seen, nor the read that follows it: that
/// read has its own quiet time. A line shown at once (`now`) is due from then. Once due it stays so until there is
/// nothing left to say, so it never leaves the screen while the loss goes on. `changed` is told when the wait runs
/// out.
export function lateLine(after: (run: () => void, ms: number) => () => void, changed: () => void): { say(pending: Pending, now?: boolean): void; due(): boolean } {
  let cancel: (() => void) | null = null
  let due = false
  let waits: Pending = null
  return {
    say(pending, now = false) {
      if (!pending || now || (!due && pending !== waits)) {
        cancel?.()
        cancel = null
      }
      waits = pending
      if (!pending || now) due = pending !== null
      else if (!due && !cancel) cancel = after(() => { cancel = null; due = true; changed() }, QUIET_MS)
    },
    due: () => due,
  }
}
