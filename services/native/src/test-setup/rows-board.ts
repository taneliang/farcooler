/// The board the list check draws (ov-2088): the stand-in runner's first tab,
/// with hundreds of tickets, and the counts of what its list draws. Nothing
/// here is React: the Node tests load this file as it is.

import type { Changes, Entity } from '@farcooler/glacier-core/protocol/messages'

type Ticket = Entity<'ticket'>

/// The projected board's groups, with `count` tickets spread over its first tab's. Each has a `since` of its own, so a
/// row that asks for its age says which row it is.
export function manyTickets(board: Changes, count: number, now: number): { changes: Changes; tickets: Ticket[] } {
  const groups = [...board.group?.put ?? []].sort((a, b) => a.order - b.order)
  const own = board.ticket?.put ?? []
  const like = groups.filter(group => group.tab === groups[0]?.tab).flatMap(group => own.find(ticket => ticket.group === group.id) ?? [])
  if (!like.length) throw new Error('the core made no board to copy')
  const tickets = Array.from({ length: count }, (_, i): Ticket => {
    const from = like[Math.floor(i * like.length / count)]
    return { ...from, id: `t-many-${i}`, key: `ov-${3000 + i}`, title: `${i + 1}: ${from.title}`, rank: i, since: now - (i + 1) * 60_000 }
  })
  return { changes: { group: { put: groups }, ticket: { put: tickets } }, tickets }
}

export interface Said {
  kit: string
  tickets: number
  /// Rows made now, and the most at once.
  mounted: number
  mostMounted: number
  /// The furthest ticket down the board whose row was made, from 1.
  deepest: number
  /// Tickets changed while no row came or went, and the most rows one of them drew.
  changes: number
  mostDrawn: number
  leastDrawn: number
  /// For the report, not a limit (ov-1773): JavaScript's own time to the first row, from a change to its row, and the longest between two frames.
  firstRowMs: number | null
  changeMs: number | null
  longestFrameMs: number
}

/// Counts one list's rows as they come, go and draw.
export class RowCounts {
  private readonly rows = new Map<string, number>()
  private readonly drew = new Map<number, number>()
  private moves = 0
  private most = 0
  private deepest = 0
  private changes = 0
  private mostDrawn = 0
  private leastDrawn = Infinity
  private first: number | null = null
  private readonly changeMs: number[] = []
  private longest = 0
  private readonly began: number

  constructor(private readonly kit: string, private readonly tickets: readonly Ticket[], private readonly clock: () => number) {
    this.began = clock()
  }

  /// A row was made for `line`; the answer is called when it goes.
  made = (line: string): (() => void) => {
    this.first ??= this.clock() - this.began
    this.moves++
    this.rows.set(line, (this.rows.get(line) ?? 0) + 1)
    this.most = Math.max(this.most, this.mounted())
    if (line.startsWith('ticket:t-many-')) this.deepest = Math.max(this.deepest, Number(line.slice('ticket:t-many-'.length)) + 1)
    return () => {
      this.moves++
      const left = (this.rows.get(line) ?? 1) - 1
      if (left) this.rows.set(line, left)
      else this.rows.delete(line)
    }
  }

  /// A row drew, by its ticket's `since`.
  drawn(since: number): void {
    if (!this.drew.has(since)) this.drew.set(since, this.clock())
  }

  frame(ms: number): void { this.longest = Math.max(this.longest, ms) }

  /// Changes one ticket that has a row, by `push`. The answer, called once the rows have drawn, counts them. A row that came or
  /// went meanwhile drew for its own reasons, so that change says nothing and isn't counted.
  change(push: (ticket: Ticket) => void): (() => void) | null {
    const shown = this.tickets.filter(ticket => this.rows.has(`ticket:${ticket.id}`))
    const ticket = shown[shown.length >> 1]
    if (!ticket) return null
    const { moves } = this
    this.drew.clear()
    const at = this.clock()
    push(ticket)
    return () => {
      if (moves !== this.moves) return
      this.changes++
      this.mostDrawn = Math.max(this.mostDrawn, this.drew.size)
      this.leastDrawn = Math.min(this.leastDrawn, this.drew.size)
      const drew = this.drew.get(ticket.since)
      if (drew !== undefined) this.changeMs.push(drew - at)
    }
  }

  said(): Said {
    const times = [...this.changeMs].sort((a, b) => a - b)
    const ms = (n: number): number => Math.round(n * 10) / 10
    return {
      kit: this.kit, tickets: this.tickets.length, mounted: this.mounted(), mostMounted: this.most, deepest: this.deepest,
      changes: this.changes, mostDrawn: this.mostDrawn, leastDrawn: this.changes ? this.leastDrawn : 0,
      firstRowMs: this.first === null ? null : ms(this.first), changeMs: times.length ? ms(times[times.length >> 1]) : null, longestFrameMs: ms(this.longest),
    }
  }

  private mounted(): number {
    let n = 0
    for (const many of this.rows.values()) n += many
    return n
  }
}
