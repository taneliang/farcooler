/// The Board's reads over a runner (ov-1756; ov-1754's data plan): what
/// `runnerLink` answers for a `board` topic.
///
/// - The first tab (`{kind: 'board', workspace}`) is read once with the core's
///   `first` reads, in `task.list`'s summary form (ov-1763), and keeps the
///   board's revision. When an event says the board moved, it asks only what
///   changed `since` that revision: a few hundred bytes per change, not the
///   board. The runner saying `readAgain` (a restart, too much to send) is
///   the only thing that reads it whole again. Every ticket that changed,
///   whichever tab it shows on, arrives this way. The rows are kept, so when
///   the day turns they are projected again with no read (`local`, and the
///   next event): yesterday's landings leave "Landed today".
/// - "Landed today" is every landing since midnight: the first tab pages Done
///   until a page ends before today.
/// - Another tab (`{kind: 'board', workspace, tab}`) reads its first page when
///   it opens, and each next one as the list nears its end (`older`). It is
///   never read again on an event, only when the board is read again
///   (`readAgain`), since what changed meanwhile is unknown.
/// - A page starts after the last ticket of the one before. A ticket that
///   has since left its column, or moved within it, is no place to start: the
///   next page is asked from the last one before it that hasn't, or from the
///   column's start.
/// - The palette's search (`search`, ov-1897) is every ticket, in the same
///   summary form, read when the palette first opens.
/// - Rows are projected by the core (`glacierBoard`), each with a `v` that is
///   a hash of what it says, so the push transport hands the store only the
///   rows whose `v` moved, and only those rows draw again.
///
/// A runner without `board_summary` has no revision: the first tab is read
/// whole again on its events, and still never on a clock.

import { startOfDay, type Page, type TopicRead } from './glacier/app'

export { startOfDay }

type Changes = TopicRead['changes']
type Ticket = NonNullable<NonNullable<Changes['ticket']>['put']>[number]
type Group = NonNullable<NonNullable<Changes['group']>['put']>[number]

/// The parts of a `WebRunner` the Board reads.
export interface BoardRunner {
  boardSummary(workspace: string, read: string): Promise<string>
}

/// The core's side: the reads each tab is made of, and the projection.
export interface BoardCore {
  /// `glacierBoardReads`: `{first: [read], tabs: {id: [read]}}`.
  reads(): string
  /// `glacierBoard`: `{today, workspace, summaries, drop}` to `{changes}`.
  board(request: string): string
}

interface Read { status?: string; pageSize?: number; pageAfter?: string; since?: number }
interface Reads { first: Read[]; tabs: Record<string, Read[]> }
/// A summary row: what says where it sits in its column. The rest of it is
/// the core's to read.
interface Summary { id: string; since: number; status: string; rank: number }
interface Reply { summaries: Summary[]; revision: number | null; next: string | null; removed: string[]; readAgain: boolean }

interface Held {
  workspace: string
  revision: number | null
  groups: Group[]
  tickets: Map<string, Ticket>
  /// The summary each ticket was projected from, and the day it was.
  rows: Map<string, Summary>
  day: number
  /// Held because a tab's page brought them, not the first tab's reads.
  paged: Set<string>
  /// Removed since the board was read, so a late page doesn't bring one back.
  gone: Set<string>
}

interface Index {
  revision: number | null
  tickets: Map<string, Ticket>
}

/// How many tickets of the last page are tried as a cursor before the column
/// is read from its start.
const CURSORS = 3

/// The most pages the first tab reads of a finished column: a stop for a
/// runner whose cursors never hold, far past a day's landings.
const DAY_PAGES = 200

export class BoardLink {
  private readonly held = new Map<string, Held>()
  private readonly indexes = new Map<string, Index>()
  private plan: Reads | null = null
  /// The last page of each tab's reads, as it came: where the next may start.
  private readonly trails = new Map<string, Summary[]>()

  constructor(private readonly runner: BoardRunner, private readonly core: BoardCore, private readonly today: () => number = startOfDay) {}

  /// The first tab as it is now: a `since` read when a revision is held.
  async first(workspace: string): Promise<TopicRead> {
    const held = this.held.get(workspace)
    if (held && held.revision !== null) {
      const reply = await this.ask(workspace, { since: held.revision })
      if (!reply.readAgain) {
        this.take(held, reply.summaries, reply.removed)
        held.revision = reply.revision ?? held.revision
        return { changes: whole(held, reply.removed), more: null }
      }
    }
    // A board that had a revision and is read whole again lost track of what
    // changed: what its tabs hold can't be trusted either.
    const again = held !== undefined && held.revision !== null
    const replies = await Promise.all(this.reads().first.map(read => this.throughToday(workspace, read)))
    const fresh: Held = { workspace, revision: null, groups: [], tickets: new Map(), rows: new Map(), day: this.today(), paged: new Set(), gone: new Set() }
    // The earliest revision of the reads: asking since it misses nothing.
    const revisions = replies.map(reply => reply.revision)
    fresh.revision = revisions.every(r => typeof r === 'number') ? Math.min(...(revisions as number[])) : null
    this.take(fresh, replies.flatMap(reply => reply.summaries), [])
    // What only a tab's page brought is beyond these reads, not gone.
    for (const id of held?.paged ?? []) {
      const row = held!.rows.get(id)
      if (!row || fresh.rows.has(id)) continue
      this.take(fresh, [row], [])
      fresh.paged.add(id)
    }
    const gone = held ? [...held.tickets.keys()].filter(id => !fresh.tickets.has(id)) : []
    this.held.set(workspace, fresh)
    return { changes: whole(fresh, gone), more: null, again }
  }

  /// Every ticket on the board, for the palette (ov-1897): read whole once,
  /// in summary form, then only what changed since that revision. Held after
  /// the palette closes, so opening it again asks for little.
  async search(workspace: string): Promise<TopicRead> {
    let index = this.indexes.get(workspace)
    let reply = index && index.revision !== null ? await this.ask(workspace, { since: index.revision }) : null
    if (!reply || reply.readAgain) {
      reply = await this.ask(workspace, {})
      index = { revision: null, tickets: new Map() }
    }
    const held = index!
    held.revision = reply.revision ?? held.revision
    const changes = this.project(workspace, reply.summaries, reply.removed)
    for (const ticket of changes.ticket?.put ?? []) held.tickets.set(ticket.id, ticket)
    for (const id of changes.ticket?.drop ?? []) held.tickets.delete(id)
    this.indexes.set(workspace, held)
    return { changes: { found: { put: [...held.tickets.values()] } }, more: null }
  }

  /// The first tab from the rows held, projected again if the day has turned.
  local(workspace: string): TopicRead | null {
    const held = this.held.get(workspace)
    if (!held) return null
    if (this.today() !== held.day) this.take(held, [], [])
    return { changes: whole(held, []), more: null }
  }

  /// A tab's first page.
  async tab(workspace: string, tab: string): Promise<TopicRead> {
    const page = await this.page(workspace, tab, 0, null)
    return { changes: page.changes, more: page.more }
  }

  /// The page of `tab` after `before` (a `more` this answered).
  older(workspace: string, tab: string, before: string): Promise<Page> {
    const at = before.indexOf(':')
    return this.page(workspace, tab, Number(before.slice(0, at)), before.slice(at + 1) || null)
  }

  private async page(workspace: string, tab: string, index: number, after: string | null): Promise<Page> {
    const reads = this.reads().tabs[tab] ?? []
    const read = reads[index]
    if (!read) return { changes: {}, more: null }
    const trail = `${workspace}\n${tab}\n${index}`
    const reply = await this.pageAfter(workspace, read, trail, after)
    this.trails.set(trail, reply.summaries)
    const changes = this.project(workspace, reply.summaries, [])
    // A row that dates from today is one midnight can move, so it is held
    // with the first tab's: "Landed today" may hold it only from this page.
    const held = this.held.get(workspace)
    const recent = held ? reply.summaries.filter(row => row.since >= held.day && !held.rows.has(row.id) && !held.gone.has(row.id)) : []
    if (held && recent.length) {
      this.take(held, recent, [])
      for (const row of recent) held.paged.add(row.id)
    }
    const more = reply.next ? `${index}:${reply.next}` : index + 1 < reads.length ? `${index + 1}:` : null
    return { changes, more }
  }

  /// The page of `read` after `after`. The runner refuses a cursor that has
  /// left the column, and takes one that moved within it, which would skip
  /// what now sits before it: so the last page's tickets that haven't moved
  /// are tried, newest first, then the start. Rows asked twice are ignored.
  private async pageAfter(workspace: string, read: Read, trail: string, after: string | null): Promise<Reply> {
    if (!after) return this.ask(workspace, read)
    const held = this.held.get(workspace)
    const last = this.trails.get(trail)
    const cursors = last
      ? last.filter(row => !moved(row, held)).map(row => row.id).reverse().slice(0, CURSORS)
      : [after]
    for (const cursor of cursors) {
      try {
        return await this.ask(workspace, { ...read, pageAfter: cursor })
      } catch {
        // Gone since the last event heard, or the runner can't be reached,
        // in which case the start fails too and says so.
      }
    }
    return this.ask(workspace, read)
  }

  /// One of the first tab's reads. A paged one is a finished column, newest
  /// first, so it goes on while its last row is from today: "Landed today"
  /// is all of today's.
  private async throughToday(workspace: string, read: Read): Promise<Reply> {
    let reply = await this.ask(workspace, read)
    if (!read.pageSize) return reply
    const day = this.today()
    // The first page's revision: asking since it misses nothing.
    const { revision } = reply
    const summaries = [...reply.summaries]
    for (let page = 1; page < DAY_PAGES && reply.next && (reply.summaries.at(-1)?.since ?? 0) >= day; page++) {
      // The cursor is the runner's own, one ask old, so it is used as it is:
      // the rows held may be from before the board was lost track of. One
      // refused has just left the column: read it from its start again.
      reply = await this.ask(workspace, { ...read, pageAfter: reply.next }).catch(() => this.ask(workspace, read))
      summaries.push(...reply.summaries)
    }
    return { ...reply, revision, summaries }
  }

  private reads(): Reads {
    return this.plan ??= JSON.parse(this.core.reads()) as Reads
  }

  private async ask(workspace: string, read: Read): Promise<Reply> {
    return JSON.parse(await this.runner.boardSummary(workspace, JSON.stringify(read))) as Reply
  }

  private project(workspace: string, summaries: Summary[], drop: string[], today = this.today()): Changes {
    return (JSON.parse(this.core.board(JSON.stringify({ today, workspace, summaries, drop }))) as { changes: Changes }).changes
  }

  private take(held: Held, summaries: Summary[], removed: string[]): void {
    for (const row of summaries) {
      held.rows.set(row.id, row)
      held.gone.delete(row.id)
    }
    for (const id of removed) {
      held.rows.delete(id)
      held.gone.add(id)
    }
    const day = this.today()
    // A new day moves rows that did not change: project them all.
    const changes = this.project(held.workspace, day === held.day ? summaries : [...held.rows.values()], removed, day)
    held.day = day
    held.groups = changes.group?.put ?? held.groups
    for (const ticket of changes.ticket?.put ?? []) held.tickets.set(ticket.id, ticket)
    for (const id of changes.ticket?.drop ?? []) held.tickets.delete(id)
  }
}

/// Whether a ticket is no longer where a page had it.
function moved(row: Summary, held: Held | undefined): boolean {
  if (!held) return false
  if (held.gone.has(row.id)) return true
  const now = held.rows.get(row.id)
  return now !== undefined && (now.status !== row.status || now.rank !== row.rank || now.since !== row.since)
}

/// Everything held, and what went: the push transport hands the store only
/// what differs from what it last delivered, and the drops by name, since a
/// ticket a tab paged in was never this topic's to diff away.
function whole(held: Held, gone: string[]): Changes {
  const ticket: { put: Ticket[]; drop?: string[] } = { put: [...held.tickets.values()] }
  if (gone.length) ticket.drop = gone
  return { group: { put: held.groups }, ticket }
}
