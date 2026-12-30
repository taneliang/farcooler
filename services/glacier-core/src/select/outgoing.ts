/// The app's messages between its box and the thread's own row of them
/// (ov-2236): plain functions of `State`, with no React. Which row is a
/// message's is the sync layer's to say (sync/arrivals.ts).

import type { Outgoing, State } from '../store/store'

/// Where a message goes: a terminal's thread, or a ticket's notes.
export const toThread = (terminal: string): string => `thread:${terminal}`
export const toNotes = (ticket: string): string => `note:${ticket}`

/// The key of a message's bubble among a thread's lines.
export const outLine = (id: string): string => `out:${id}`

/// `lines` with the messages in `out` where their rows will be: after what was said, over the agents at work and the questions.
/// One that was delivered somewhere other than `to` has its row there, and none here.
export function withOutgoing(lines: readonly string[], out: readonly Outgoing[] | undefined, to: string): readonly string[] {
  const mine = out?.filter(each => each.state !== 'sent' || each.to === to)
  if (!mine?.length) return lines
  let at = lines.length
  while (at > 0 && /^(agent|need):/.test(lines[at - 1])) at--
  return [...lines.slice(0, at), ...mine.map(each => outLine(each.id)), ...lines.slice(at)]
}

export const outgoingOf = (key: string, id: string) => (state: State): Outgoing | undefined => state.ui.drafts[key]?.out?.find(each => each.id === id)
