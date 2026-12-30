/// Which of the app's own messages (`Draft.out`, ov-2236) have a row in their
/// thread now: plain functions of `State`. Where a message goes, `to`, is
/// `toThread`'s or `toNotes`'s (select/outgoing.ts).
///
/// The runner names no message it took, so a message's row is found by where
/// it is and what it says: a line a person wrote, newer than the newest one
/// when the runner was given the message, with the same words. Each line is one
/// message's. No words are lost to that guess:
///
/// - One the runner wasn't given yet can't have arrived, so it has no line.
/// - One the runner hasn't answered for only keeps its line (`row`), which is
///   drawn in its place. It is let go with the answer, or is back if refused.
/// - One that only may have arrived needs its very words, and one that was
///   refused is never let go.
/// - A message sent to a busy agent has two lines, one after the other: one
///   that waits, and, as that goes, the turn it became. The second is nobody
///   else's: each message knows what waited before it (`waits`).
///
/// One the runner took is also let go for the next line nobody else has,
/// whatever that says: an agent's log has its own way to write a file.

import type { Outgoing, State } from '../store/store'

/// `waiting`: the agent hasn't taken it up. Only those turns have a note (crates/client/src/glacier_thread.rs).
interface Said { id: string; at: number; text: string; waiting: boolean }

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim()

/// What people wrote at `to`, oldest first.
function saidAt(state: State, to: string): Said[] {
  const colon = to.indexOf(':'), id = to.slice(colon + 1)
  const out: Said[] = []
  if (to.startsWith('note:')) {
    for (const note of state.server.note.byId.values()) if (note.ticket === id && !note.quiet) out.push({ id: note.id, at: note.at, text: plain(note.text), waiting: false })
  } else for (const row of state.server.row.byId.values()) if (row.thread === id && row.kind === 'turn') out.push({ id: row.id, at: row.ord, text: plain(row.text), waiting: !!row.note })
  return out.sort((a, b) => a.at - b.at)
}

const isRead = (state: State, to: string): boolean => to.startsWith('note:')
  ? Object.entries(state.topics).some(([key, { status }]) => status === 'live' && (key === `ticket:${to.slice(5)}` || key.startsWith(`ticket:${to.slice(5)}@`)))
  : state.topics[to]?.status === 'live'

/// The place of the newest line at `to`. Any line of a thread, so that one paged in or still being written is not taken for newer.
function newestAt(state: State, to: string, said: readonly Said[]): number {
  if (to.startsWith('note:')) return said.at(-1)?.at ?? -1
  let newest = -1
  for (const row of state.server.row.byId.values()) if (row.thread === to.slice(7) && row.ord > newest) newest = row.ord
  return newest
}

const waitsAt = (said: readonly Said[], after: number): readonly string[] => said.filter(line => line.waiting && line.at <= after).map(line => line.text)

/// Where the lines at `to` end now, for a message the runner is about to be given.
export function placeAt(state: State, to: string): Required<Pick<Outgoing, 'after' | 'waits'>> {
  if (!isRead(state, to)) return { after: null, waits: [] }
  const said = saidAt(state, to), after = newestAt(state, to, said)
  return { after, waits: waitsAt(said, after) }
}

/// How much of a waiting message its line shows, and an ellipsis (LINE_CHARS, crates/core/src/session_log/projector/fold.rs).
const CUT = 200
const became = (turn: string, waited: string): boolean =>
  turn === waited || (waited.length > CUT && waited.endsWith('\u2026') && turn.startsWith(waited.slice(0, -1)))

/// The turns that what waited before `message` has become since.
function turnsOf(message: Outgoing, said: readonly Said[]): Said[] {
  const still = [...waitsAt(said, message.after!)]
  const turns: Said[] = []
  for (const words of message.waits ?? []) {
    const at = still.indexOf(words)
    if (at >= 0) { still.splice(at, 1); continue }
    // None where a turn under way took it in, or it was taken back.
    const turn = said.find(line => line.at > message.after! && !line.waiting && !turns.includes(line) && became(line.text, words))
    if (turn) turns.push(turn)
  }
  return turns
}

/// `out` without the messages that have a line of their own now, and the line of the newest of those. `out` itself when nothing changed.
export function arrivals(state: State, out: readonly Outgoing[]): { left: readonly Outgoing[]; delivered?: string } {
  const gone = new Set<string>(), changed = new Map<string, Outgoing>()
  let delivered: string | undefined
  const letGo = (message: Outgoing, line: string): void => {
    gone.add(message.id)
    delivered = line
    // What the runner took before it is in the thread, or, as a command, never will be.
    for (const before of out.slice(0, out.indexOf(message))) if (before.state === 'sent' && before.to === message.to) gone.add(before.id)
  }
  // Its line came before the runner's answer, and that is in now.
  for (const message of out) if (message.row !== undefined && message.state !== 'sending') letGo(message, message.row)
  for (const to of new Set(out.map(each => each.to))) {
    if (!isRead(state, to)) continue
    const mine = out.filter(each => each.to === to && !gone.has(each.id) && each.row === undefined && each.after !== undefined && (each.state !== 'failed' || each.unsure))
    if (!mine.length) continue
    const said = saidAt(state, to), used = new Set<string>()
    const turns = new Map(mine.map(each => [each.id, each.after === null ? [] : turnsOf(each, said)]))
    const free = (message: Outgoing, after: number): Said[] => said.filter(line => line.at > after && !used.has(line.id) && !turns.get(message.id)!.includes(line))
    let newest = -1
    const take = (message: Outgoing, line: Said): void => {
      used.add(line.id)
      newest = Math.max(newest, line.at)
      if (message.state === 'sending') changed.set(message.id, { ...message, row: line.id })
      else letGo(message, line.id)
    }
    // Of two that say the same, the line is the one's that surely arrived.
    const surest = [...mine.filter(each => each.state === 'sent'), ...mine.filter(each => each.state === 'sending'), ...mine.filter(each => each.state === 'failed')]
    for (const message of surest) {
      const words = plain(message.text)
      const line = message.after !== null && words ? free(message, message.after!).find(each => each.text === words) : undefined
      if (line) take(message, line)
    }
    for (const message of mine) {
      if (message.state !== 'sent' || gone.has(message.id)) continue
      // Sent before the thread was read, which now has it.
      if (message.after === null) { gone.add(message.id); continue }
      const [line] = free(message, Math.max(message.after!, newest))
      if (line) take(message, line)
    }
    // The lines that were matched are nobody else's from now on, nor are the turns that what waited has become.
    for (const message of mine) {
      if (gone.has(message.id) || changed.has(message.id) || message.after === null) continue
      const after = Math.max(message.after!, newest, ...turns.get(message.id)!.map(line => line.at)), waits = waitsAt(said, after)
      if (after !== message.after || waits.join('\n') !== (message.waits ?? []).join('\n')) changed.set(message.id, { ...message, after, waits })
    }
  }
  if (!gone.size && !changed.size) return { left: out }
  return { left: out.filter(each => !gone.has(each.id)).map(each => changed.get(each.id) ?? each), delivered }
}
