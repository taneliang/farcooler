/// The app's messages between its box and the thread's own row of them
/// (ov-2236): plain functions of `State`, with no React. Which row is a
/// message's is the sync layer's to say (sync/arrivals.ts).

import type { Outgoing, State } from '../store/store'

/// Where a message goes: a terminal's thread, or a ticket's notes.
export const toThread = (terminal: string): string => `thread:${terminal}`
export const toNotes = (ticket: string): string => `note:${ticket}`

/// The key of a message's bubble among a thread's lines.
export const outLine = (id: string): string => `out:${id}`

/// `lines` with the messages in `out` last, beside the box they came from and under the agents at work and the questions, so what
/// becomes of one is on show. Its own row then goes with what was said. One that has a row already is drawn there, and one that was
/// delivered somewhere other than `to` has its row there, and none here.
export function withOutgoing(lines: readonly string[], out: readonly Outgoing[] | undefined, to: string): readonly string[] {
  const mine = out?.filter(each => each.row === undefined && (each.state !== 'sent' || each.to === to))
  return mine?.length ? [...lines, ...mine.map(each => outLine(each.id))] : lines
}

/// Those of `lines` that are messages which failed, a line each.
export const failedAmong = (lines: readonly string[]) => (state: State): string => {
  const failed = new Set(Object.values(state.ui.drafts).flatMap(({ out = [] }) => out.filter(each => each.state === 'failed').map(each => outLine(each.id))))
  return failed.size ? lines.filter(line => failed.has(line)).join('\n') : ''
}

export const outgoingOf = (key: string, id: string) => (state: State): Outgoing | undefined => state.ui.drafts[key]?.out?.find(each => each.id === id)

/// Whether a message from the box `key` waits for the connection (ov-2239).
export const waitsIn = (key: string) => (state: State): boolean => !!state.ui.drafts[key]?.out?.some(each => each.state === 'sending' && each.waiting)
