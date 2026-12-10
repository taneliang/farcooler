/// The Board's reads over a runner (ov-1756; ov-1754's data plan): what
/// `runnerLink` answers for a `board` topic.
///
/// - The first tab (`{kind: 'board', workspace}`) is read once with the core's
///   `first` reads, in `task.list`'s summary form (ov-1763), and keeps the
///   board's revision. When an event says the board moved, it asks only what
///   changed `since` that revision: a few hundred bytes per change, not the
///   board. The runner saying `readAgain` (a restart, too much to send) is
///   the only thing that reads it whole again. Every ticket that changed,
///   whichever tab it shows on, arrives this way.
/// - Another tab (`{kind: 'board', workspace, tab}`) reads its first page when
///   it opens, and each next one as the list nears its end (`older`). It is
///   never read again on an event.
/// - Rows are projected by the core (`glacierBoard`), each with a `v` that is
///   a hash of what it says, so the push transport hands the store only the
///   rows whose `v` moved, and only those rows draw again.
///
/// A runner without `board_summary` has no revision: the first tab is read
/// whole again on its events, and still never on a clock.

import type { Page, TopicRead } from './glacier/app'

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
  /// `glacierBoard`: `{today, summaries, drop}` to `{changes}`.
  board(request: string): string
}

interface Read { status?: string; pageSize?: number; pageAfter?: string; since?: number }
interface Reads { first: Read[]; tabs: Record<string, Read[]> }
interface Reply { summaries: unknown[]; revision: number | null; next: string | null; removed: string[]; readAgain: boolean }

interface Held {
  revision: number | null
  groups: Group[]
  tickets: Map<string, Ticket>
}

/// The start of the viewer's day, which decides what "Landed today" holds.
export function startOfDay(now = new Date()): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

export class BoardLink {
  private readonly held = new Map<string, Held>()
  private plan: Reads | null = null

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
    const replies = await Promise.all(this.reads().first.map(read => this.ask(workspace, read)))
    const fresh: Held = { revision: null, groups: [], tickets: new Map() }
    // The earliest revision of the reads: asking since it misses nothing.
    const revisions = replies.map(reply => reply.revision)
    fresh.revision = revisions.every(r => typeof r === 'number') ? Math.min(...(revisions as number[])) : null
    this.take(fresh, replies.flatMap(reply => reply.summaries), [])
    const gone = held ? [...held.tickets.keys()].filter(id => !fresh.tickets.has(id)) : []
    this.held.set(workspace, fresh)
    return { changes: whole(fresh, gone), more: null }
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
    const reply = await this.ask(workspace, after ? { ...read, pageAfter: after } : read)
    const changes = this.project(reply.summaries, [])
    const more = reply.next ? `${index}:${reply.next}` : index + 1 < reads.length ? `${index + 1}:` : null
    return { changes, more }
  }

  private reads(): Reads {
    return this.plan ??= JSON.parse(this.core.reads()) as Reads
  }

  private async ask(workspace: string, read: Read): Promise<Reply> {
    return JSON.parse(await this.runner.boardSummary(workspace, JSON.stringify(read))) as Reply
  }

  private project(summaries: unknown[], drop: string[]): Changes {
    return (JSON.parse(this.core.board(JSON.stringify({ today: this.today(), summaries, drop }))) as { changes: Changes }).changes
  }

  private take(held: Held, summaries: unknown[], removed: string[]): void {
    const changes = this.project(summaries, removed)
    held.groups = changes.group?.put ?? held.groups
    for (const ticket of changes.ticket?.put ?? []) held.tickets.set(ticket.id, ticket)
    for (const id of changes.ticket?.drop ?? []) held.tickets.delete(id)
  }
}

/// Everything held, and what went: the push transport hands the store only
/// what differs from what it last delivered, and the drops by name, since a
/// ticket a tab paged in was never this topic's to diff away.
function whole(held: Held, gone: string[]): Changes {
  const ticket: { put: Ticket[]; drop?: string[] } = { put: [...held.tickets.values()] }
  if (gone.length) ticket.drop = gone
  return { group: { put: held.groups }, ticket }
}
