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

export function saidOf(status: SourceStatus | null, scheme: string): Said {
  if (!status || status.state === 'live' || status.state === 'closed') return CONNECTED
  return {
    line: saysStatus(status, scheme),
    waits: waitsForPress(status),
    // A dial after a failed one says why that failed.
    spins: status.state === 'signing-in' || (status.state === 'dialing' && status.why === undefined),
  }
}
