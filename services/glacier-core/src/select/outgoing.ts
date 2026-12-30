/// The app's messages between its box and the thread's own row of them
/// (ov-2236): plain functions of `State`, with no React.
///
/// The runner names no message it took, so a message's row is found by where
/// it is and what it says: a line a person wrote, newer than the newest one
/// when the message was sent, with the same words. Each line is one message's.
/// One the runner took is also let go for the next such line, whatever that
/// says: an agent's log has its own way to write a file. One that only may
/// have arrived needs its very words, and one that was refused is never let go,
/// so no words are lost to a guess.

import type { Outgoing, State } from '../store/store'

/// Where a message goes: a terminal's thread, or a ticket's notes.
export const toThread = (terminal: string): string => `thread:${terminal}`
export const toNotes = (ticket: string): string => `note:${ticket}`

interface Said { id: string; at: number; text: string }

/// What people wrote at `to`, oldest first.
function saidAt(state: State, to: string): Said[] {
  const colon = to.indexOf(':'), id = to.slice(colon + 1)
  const out: Said[] = []
  if (to.startsWith('note:')) {
    for (const note of state.server.note.byId.values()) if (note.ticket === id && !note.quiet) out.push({ id: note.id, at: note.at, text: note.text })
  } else for (const row of state.server.row.byId.values()) if (row.thread === id && row.kind === 'turn') out.push({ id: row.id, at: row.ord, text: row.text })
  return out.sort((a, b) => a.at - b.at)
}

const isRead = (state: State, to: string): boolean => to.startsWith('note:')
  ? Object.entries(state.topics).some(([key, { status }]) => status === 'live' && (key === `ticket:${to.slice(5)}` || key.startsWith(`ticket:${to.slice(5)}@`)))
  : state.topics[to]?.status === 'live'

/// The place of the newest line at `to`, or null while it isn't read. Any line of a thread, so that one paged in or still being
/// written is not taken for newer.
export function newestAt(state: State, to: string): number | null {
  if (!isRead(state, to)) return null
  if (to.startsWith('note:')) return saidAt(state, to).at(-1)?.at ?? -1
  let newest = -1
  for (const row of state.server.row.byId.values()) if (row.thread === to.slice(7) && row.ord > newest) newest = row.ord
  return newest
}

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim()

/// `out` without the messages that have a line of their own now, and the line of the newest of those. `out` itself when none has.
export function arrivals(state: State, out: readonly Outgoing[]): { left: readonly Outgoing[]; delivered?: string } {
  const gone = new Set<string>()
  const from = new Map<string, number>()
  let delivered: string | undefined
  for (const to of new Set(out.map(each => each.to))) {
    if (!isRead(state, to)) continue
    const said = saidAt(state, to), used = new Set<string>()
    const mine = out.filter(each => each.to === to && (each.state !== 'failed' || each.unsure))
    const take = (message: Outgoing, line: Said): void => {
      gone.add(message.id)
      used.add(line.id)
      delivered = line.id
      from.set(to, Math.max(from.get(to) ?? -1, line.at))
    }
    for (const [i, message] of mine.entries()) {
      const words = plain(message.text)
      const line = message.after !== null && words ? said.find(each => each.at > message.after! && !used.has(each.id) && plain(each.text) === words) : undefined
      if (!line) continue
      take(message, line)
      // What the runner took before it is in the thread, or, as a command, never will be.
      for (const before of mine.slice(0, i)) if (before.state === 'sent') gone.add(before.id)
    }
    for (const message of mine) {
      if (message.state !== 'sent' || gone.has(message.id)) continue
      // Sent before the thread was read, which now has it.
      if (message.after === null) { gone.add(message.id); continue }
      const line = said.find(each => each.at > Math.max(message.after!, from.get(to) ?? -1) && !used.has(each.id))
      if (line) take(message, line)
    }
  }
  if (!gone.size) return { left: out }
  // The lines that were matched are nobody else's from now on.
  return { left: out.filter(each => !gone.has(each.id)).map(each => from.has(each.to) && each.after !== null ? { ...each, after: Math.max(each.after, from.get(each.to)!) } : each), delivered }
}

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
