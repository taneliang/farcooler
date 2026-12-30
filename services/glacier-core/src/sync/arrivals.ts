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
/// - A message sent to a busy agent has several lines, one after the other: one
///   that waits, and the turn it becomes. They are nobody else's: each message
///   knows what waited before it (`waits`). In the agent's own queue a line goes
///   as its turn comes, in one change. One the runner itself holds goes when the
///   runner types it, and the agent's own line of it, a turn or one that waits
///   in its queue, comes from the agent's log in a change before or after. So
///   what the runner held is waited for until that line has come, also by a
///   message sent in between (`Holds`).
/// - A line's place isn't for good: a runner that reads the thread again puts
///   what it holds at the end (`Holds::replay`,
///   crates/daemon/src/session_projectors_holds.rs). So a line that waited
///   before a message is known by its id, and is never that message's own.
/// - Nor is any other's: `ord` counts the rows that were taken back, and a thread
///   read again has none of those, so every row after one moves down. So the end
///   of a thread is kept as the newest rows there, by id (`known`), and is where
///   the newest of them is now. Ids the runner only counts out (`COUNTED`) change
///   as well: one is never kept for that, and a line in the agent's queue that has
///   another number is known by its words.
///
/// One the runner took is also let go for the next line nobody else has,
/// whatever that says: an agent's log has its own way to write a file. Nor does
/// one the runner took leave its own words to a held line that is gone: the
/// runner may have given that up, and no line of it comes. One that only may
/// have arrived does, and so at worst asks before it is sent again.

import type { Outgoing, State, Waited } from '../store/store'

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

/// How much of a waiting message its line shows, and an ellipsis (LINE_CHARS, crates/core/src/session_log/projector/fold.rs).
const CUT = 200
const became = (turn: string, waited: string): boolean =>
  turn === waited || (waited.length > CUT && waited.endsWith('\u2026') && turn.startsWith(waited.slice(0, -1)))

/// The agent's own queue (`queued:`, crates/core/src/session_log/projector/fold.rs), whose line goes in the change that brings its
/// turn, or for good. Any other line that waits is the runner's (`held:`, projector/runner_holds.rs).
const inQueue = ({ id }: { id: string }): boolean => id.startsWith('queued:')
/// Whether `line` can be what a line the runner held has become. Another that the runner holds is another message.
const follows = (line: Said, held: { text: string }): boolean => (!line.waiting || inQueue(line)) && became(line.text, held.text)

/// Those of `waits` that are there still, and the line each is now. One in the agent's own queue may have a new number, which is
/// never higher: a higher one is a later message.
function stillThere(waits: readonly Waited[], said: readonly Said[]): Map<Waited, Said> {
  const there = new Map<Waited, Said>(), used = new Set<string>()
  const lines = said.filter(line => line.waiting)
  const find = (waited: Waited, is: (line: Said) => boolean): void => {
    const line = there.has(waited) ? undefined : lines.find(each => !used.has(each.id) && is(each))
    if (line) { there.set(waited, line); used.add(line.id) }
  }
  const number = ({ id }: { id: string }): number => Number(id.slice('queued:'.length))
  for (const waited of waits) find(waited, line => line.id === waited.id && (!inQueue(line) || line.text === waited.text))
  for (const waited of waits) if (inQueue(waited)) find(waited, line => inQueue(line) && line.text === waited.text && number(line) < number(waited))
  return there
}

/// A line the runner held: what it was after, and the agent's own lines that waited there.
interface Held extends Said { place: Place; queue: readonly Waited[] }

/// The lines the runner held that were seen, by where they are, so that a message sent after one has gone and before the
/// agent's own line of it has come is told of it.
export class Holds {
  private rows: unknown
  private readonly seen = new Map<string, Map<string, Held>>()

  /// Called as the store changes.
  read(state: State): void {
    const { byId } = state.server.row
    if (byId === this.rows) return
    this.rows = byId
    for (const row of byId.values()) {
      if (row.kind !== 'turn' || !row.note || inQueue(row)) continue
      const to = `thread:${row.thread}`
      if (!this.seen.has(to)) this.seen.set(to, new Map())
      const queue = saidAt(state, to).filter(line => line.waiting && inQueue(line) && line.at < row.ord).map(({ id, text }) => ({ id, text }))
      this.seen.get(to)!.set(row.id, { id: row.id, at: row.ord, text: plain(row.text), waiting: true, place: placeOf(state, to, row.ord), queue })
    }
  }

  /// Those at `to` that are gone, and whose next line hasn't come.
  owed(state: State, to: string, said: readonly Said[]): Waited[] {
    const seen = this.seen.get(to), used = new Set<string>(), owed: Waited[] = []
    for (const held of [...seen?.values() ?? []].sort((a, b) => a.at - b.at)) {
      if (said.some(line => line.id === held.id && line.waiting)) continue
      const after = whereIs(state, to, held.place), before = new Set([...stillThere(held.queue, said).values()].map(line => line.id))
      const next = said.find(line => line.at > after && !used.has(line.id) && !before.has(line.id) && follows(line, held))
      if (next) { used.add(next.id); seen!.delete(held.id) }
      else owed.push({ id: held.id, text: held.text })
    }
    return owed
  }
}

/// The lines that wait up to `after`, and of `before`, what is still to come.
function waitsAt(said: readonly Said[], after: number, before: readonly Waited[] = []): readonly Waited[] {
  const here = said.filter(line => line.waiting && line.at <= after)
  return [...before.filter(({ id }) => !here.some(line => line.id === id)), ...here.map(({ id, text }) => ({ id, text, ...(before.find(each => each.id === id)?.came ? { came: true as const } : {}) }))]
}

/// Where the lines at `to` end now, for a message the runner is about to be given.
export function placeAt(state: State, to: string, holds: Holds): Required<Pick<Outgoing, 'after' | 'known' | 'waits'>> {
  if (!isRead(state, to)) return { after: null, known: [], waits: [] }
  const said = saidAt(state, to), newest = newestAt(state, to, said)
  return { ...placeOf(state, to, newest), waits: waitsAt(said, newest, holds.owed(state, to, said)) }
}

/// What waited before a message, whether its line is there still, and the line it has become since.
interface Followed { waited: Waited; here: boolean; line?: Said }

function followed({ waits = [] }: Outgoing, after: number, said: readonly Said[]): Followed[] {
  const there = stillThere(waits, said)
  const used = new Set([...there.values()].map(line => line.id))
  const each = waits.map((waited): Followed => {
    const line = there.get(waited)
    return { waited: line && line.id !== waited.id ? { ...waited, id: line.id } : waited, here: !!line }
  })
  // The agent's own first: what came as one went is surely that one's.
  for (const own of [true, false]) for (const one of each) {
    if (inQueue(one.waited) !== own || one.waited.came || (own && one.here)) continue
    one.line = said.find(line => line.at > after && !used.has(line.id) && (own ? !line.waiting && became(line.text, one.waited.text) : follows(line, one.waited)))
    if (one.line) used.add(one.line.id)
  }
  return each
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
    const places = new Map(mine.map(each => [each.id, whereIs(state, to, each)]))
    const befores = new Map(mine.map(each => [each.id, each.after === null ? [] : followed(each, places.get(each.id)!, said)]))
    /// Without what waited before it, wherever that is now, and what that became. `sure`: also without those that may be a held line's which is gone.
    const free = (message: Outgoing, after: number, sure = true): Said[] => said.filter(line => line.at > after && !used.has(line.id)
      && !befores.get(message.id)!.some(each => (each.waited.id === line.id && (each.here || !inQueue(line))) || (each.line === line && (sure || each.here || inQueue(each.waited)))))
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
      const line = message.after !== null && words ? free(message, places.get(message.id)!, message.state !== 'sent').find(each => each.text === words) : undefined
      if (line) take(message, line)
    }
    for (const message of mine) {
      if (message.state !== 'sent' || gone.has(message.id)) continue
      // Sent before the thread was read, which now has it.
      if (message.after === null) { gone.add(message.id); continue }
      const [line] = free(message, Math.max(places.get(message.id)!, newest))
      if (line) take(message, line)
    }
    // The lines that were matched are nobody else's from now on, nor are those that what waited has become.
    for (const message of mine) {
      if (gone.has(message.id) || changed.has(message.id) || message.after === null) continue
      const place = places.get(message.id)!
      let after = Math.max(place, newest)
      const left: Waited[] = []
      for (const { waited, here, line } of befores.get(message.id)!) {
        const own = inQueue(waited)
        // The runner's answer says whose it is. A line that was another message's isn't this one's.
        const open = !!line && !own && ((message.state === 'sending' && !here && line.at > newest) || used.has(line.id))
        if (line && !open) after = Math.max(after, line.at)
        if (here) left.push(line && !open ? { ...waited, came: true } : waited)
        else if (!own && !waited.came && (!line || open)) left.push(waited)
      }
      const waits = waitsAt(said, after, left)
      const was = { after: message.after!, known: message.known ?? [] }
      const now = after === place && after === was.after ? was : placeOf(state, to, after)
      if (JSON.stringify([now.after, now.known, waits]) !== JSON.stringify([was.after, was.known, message.waits ?? []])) changed.set(message.id, { ...message, ...now, waits })
    }
  }
  if (!gone.size && !changed.size) return { left: out }
  return { left: out.filter(each => !gone.has(each.id)).map(each => changed.get(each.id) ?? each), delivered }
}
