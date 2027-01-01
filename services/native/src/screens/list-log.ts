/// What a ticket's Activity heard and did, in the order the app had it, for the Mac's walk to print (scripts/mac-columns.mjs, ov-2341):
/// made, given its place, laid out, put somewhere, scrolled and by whom, and taken down. Null in a normal build.

import { testSetup } from '../test-setup'

/// The one list that is logged, by its testID.
const LOGGED = 'ticket-activity'
/// A scroll is an event each frame, and a note is a request each.
const SENT_MS = 250

let lines: object[] = [], sends = false, last = ''
/// The same thing again is said once: a list being laid out is put at its place for each of its rows.
const say = (what: string, detail: object = {}): void => {
  const now = JSON.stringify([what, detail])
  if (now === last) return
  last = now
  lines.push({ at: Math.round(performance.now()), what, ...detail })
  if (sends) return
  sends = true
  setTimeout(() => { testSetup?.note('list: ticket', { lines }); lines = []; sends = false }, SENT_MS)
}

export const windowLog = testSetup ? say : null
export const listLog = (testID: string | undefined): typeof say | null => testID === LOGGED ? windowLog : null
