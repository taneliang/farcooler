/// Which of the app's own messages (`Draft.out`, ov-2236) have a row in their
/// thread now: plain functions of `State`. Where a message goes, `to`, is
/// `toThread`'s or `toNotes`'s (select/outgoing.ts).
///
/// The runner names no message it took, so which row is a message's own is a
/// guess, by where the row is and what it says. A guess never takes words away:
///
/// - Only a message the runner said it took is let go for a row. The agent has
///   its words then, and a wrong guess only draws its bubble too short or too
///   long.
/// - One that may have arrived is let go by the person alone. No row can say
///   that it did: a line with its words can be older, where this phone's copy of
///   the thread was behind as it was sent; it can be another message's; and one
///   sent from another device can wait with the runner, unseen here, and become a
///   turn after it. The row's own time (`Row.at`) tells none of these apart: it is
///   when the turn began, by the runner's clock.
/// - One the runner hasn't answered for only keeps its line (`row`), which is
///   drawn in its place. The answer lets it go, or it is back.
///
/// A message's row is newer than the end of the thread as the runner was given
/// it. That end is kept as the newest rows there, by id (`known`), and is where
/// the newest of them is now: a thread read again numbers its rows anew. Ids the
/// runner only counts out (`COUNTED`) change as well, and none is kept. A line
/// that waited there (`waits`) is an older message, though the runner puts what
/// it holds last each time it reads the thread again (`Holds::replay`,
/// crates/daemon/src/session_projectors_holds.rs).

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

/// Ids that another reading of the same thread may give to another row or to none: those the runner numbers as it goes
/// (`next_seq`, crates/core/src/session_log/projector/fold.rs), those with a row's place in them (`codex_item_id`, codex.rs), and
/// rows that no transcript has.
const COUNTED = /^(held|hprose|gap):|^\w+:(\w+:)?(\d+|-|r\d+)(:|$)/
/// How many rows are kept: a row an agent's hook wrote may never be in its log.
const KNOWN = 8

type Place = Required<Pick<Outgoing, 'after' | 'known'>> & { after: number }

/// The place in `to` that is after all up to `upTo`, but for lines that wait, which are known by themselves.
function placeOf(state: State, to: string, upTo: number): Place {
  if (to.startsWith('note:')) return { after: upTo, known: [] }
  const rows = [...state.server.row.byId.values()].filter(row => row.thread === to.slice(7) && row.ord <= upTo).sort((a, b) => b.ord - a.ord)
  const known: string[] = []
  let after: number | undefined
  for (const row of rows) {
    if (known.length === KNOWN) break
    if (row.kind === 'turn' && row.note) continue
    if (!COUNTED.test(row.id)) known.push(row.id)
    // Below a line that can't be known again, a place would let that line pass for a newer one.
    else if (row.kind === 'turn') { after ??= row.ord; break }
    else continue
    after ??= row.ord
  }
  // With nothing there to know it by, the start of a whole thread is as good.
  return { after: after ?? (state.topics[to]?.more ? upTo : -1), known }
}

/// Where a place is now. Its number, where none of its rows is there: too high after another reading, so nothing is wrongly let go.
function whereIs(state: State, to: string, { after, known = [] }: { after?: number | null; known?: readonly string[] }): number {
  for (const id of known) {
    const row = state.server.row.byId.get(id)
    if (row && row.thread === to.slice(7)) return row.ord
  }
  return after ?? -1
}

/// Those of `said` that wait up to `after`, by id, and `before`, which did already.
const waitsAt = (said: readonly Said[], after: number, before: readonly string[] = []): readonly string[] =>
  [...new Set([...before, ...said.filter(line => line.waiting && line.at <= after).map(line => line.id)])]

/// Where the lines at `to` end now, for a message the runner is about to be given.
export function placeAt(state: State, to: string): Required<Pick<Outgoing, 'after' | 'known' | 'waits'>> {
  if (!isRead(state, to)) return { after: null, known: [], waits: [] }
  const said = saidAt(state, to), newest = newestAt(state, to, said)
  return { ...placeOf(state, to, newest), waits: waitsAt(said, newest) }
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
  for (const message of out) if (message.row !== undefined && message.state === 'sent') letGo(message, message.row)
  for (const to of new Set(out.map(each => each.to))) {
    if (!isRead(state, to)) continue
    const mine = out.filter(each => each.to === to && !gone.has(each.id) && each.row === undefined && each.after !== undefined && each.state !== 'failed')
    if (!mine.length) continue
    const said = saidAt(state, to), used = new Set<string>()
    const places = new Map(mine.map(each => [each.id, whereIs(state, to, each)]))
    const free = (message: Outgoing, after: number): Said[] => said.filter(line => line.at > after && !used.has(line.id) && !message.waits?.includes(line.id))
    let newest = -1
    const take = (message: Outgoing, line: Said): void => {
      used.add(line.id)
      newest = Math.max(newest, line.at)
      if (message.state === 'sending') changed.set(message.id, { ...message, row: line.id })
      else letGo(message, line.id)
    }
    // Of two that say the same, the line is the one's that surely arrived.
    for (const message of [...mine.filter(each => each.state === 'sent'), ...mine.filter(each => each.state === 'sending')]) {
      const words = plain(message.text)
      const line = message.after !== null && words ? free(message, places.get(message.id)!).find(each => each.text === words) : undefined
      if (line) take(message, line)
    }
    // One the runner took is also let go for the next line nobody else has, whatever that says: an agent's log has its own way to write a file.
    for (const message of mine) {
      if (message.state !== 'sent' || gone.has(message.id)) continue
      // Sent before the thread was read, which now has it.
      if (message.after === null) { gone.add(message.id); continue }
      const [line] = free(message, Math.max(places.get(message.id)!, newest))
      if (line) take(message, line)
    }
    // The lines that were matched are nobody else's from now on.
    for (const message of mine) {
      if (gone.has(message.id) || changed.has(message.id) || message.after === null || newest <= places.get(message.id)!) continue
      changed.set(message.id, { ...message, ...placeOf(state, to, newest), waits: waitsAt(said, newest, message.waits) })
    }
  }
  if (!gone.size && !changed.size) return { left: out }
  return { left: out.filter(each => !gone.has(each.id)).map(each => changed.get(each.id) ?? each), delivered }
}
