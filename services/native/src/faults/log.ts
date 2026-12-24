/// The crashes, errors and failed screens this phone keeps (ov-2103), until its
/// owner's runner has them and, for the Account screen, after. The same one
/// again is one item with a count. At most `LIMIT`; the ones already sent go
/// first.
///
/// No React Native imports: the Node tests run it. native.ts has the platform's
/// half.

import type { Report } from './report'

const KEY = 'faults'
export const LIMIT = 10
/// The most times one report says it happened, which the runner holds it to.
export const MAX_TIMES = 1000

/// Where they are kept. `get` answers null for nothing kept, and throws when it can't say (updates.ts `Kept`).
export interface Kept {
  get(key: string): string | null
  set(key: string, value: string): void
}

export interface Item {
  report: Report
  /// How many times it happened, and how many of those the runner has been told of.
  times: number
  sent: number
  /// The last time, by this phone's clock. A crash's is when the phone heard of it, on the launch after.
  at: number
  sentAt?: number
  /// The ticket the runner filed it on.
  ticket?: string
  /// The runner will never take it.
  refused?: boolean
}

export const keyOf = ({ frames, ...rest }: Report): string =>
  JSON.stringify([rest.kind, rest.exception_name, rest.exception_type, rest.exception_code, rest.signal, rest.screen, rest.app_version, rest.app_build, ...frames.map(f => [f.binary, f.offset])])

const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
function parsed(text: string | null): Item[] {
  try {
    const all: unknown = JSON.parse(text ?? '[]')
    return Array.isArray(all) ? all.filter((i): i is Item => Array.isArray(i?.report?.frames) && time(i.times) && time(i.sent) && time(i.at)) : []
  } catch {
    return []
  }
}

export class FaultLog {
  private now: readonly Item[] = []
  private read = false
  private readonly listeners = new Set<() => void>()

  constructor(private readonly kept: Kept, private readonly clock: () => number = Date.now) {}

  /// The kept ones join those already in memory once the store can be read: it can't before the phone's first unlock.
  private load(): void {
    if (this.read) return
    let text: string | null
    try { text = this.kept.get(KEY) } catch { return }
    this.read = true
    const early = this.now
    this.now = parsed(text)
    for (const { report, times } of early) this.put(report, times)
  }

  /// Oldest first; the same list until it changes.
  get items(): readonly Item[] {
    this.load()
    return this.now
  }

  /// The ones the runner hasn't had, or hasn't had all of.
  get waiting(): Item[] { return this.items.filter(item => item.times > item.sent && !item.refused) }

  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private put(report: Report, times: number): void {
    const key = keyOf(report)
    const had = this.now.find(item => keyOf(item.report) === key)
    const rest = this.now.filter(item => item !== had)
    if (rest.length >= LIMIT) rest.splice(Math.max(0, rest.findIndex(item => item.sent >= item.times || item.refused)), 1)
    this.now = [...rest, { ...(had ?? { report, sent: 0 }), times: (had?.times ?? 0) + times, at: this.clock() }]
  }

  add(report: Report): void {
    this.load()
    const key = keyOf(report)
    const had = this.now.find(item => keyOf(item.report) === key)
    // An error thrown on every frame writes no more than this.
    if (had && had.times - had.sent >= MAX_TIMES) return
    this.put(report, 1)
    this.save()
  }

  /// The runner has heard of `times` of it, and filed it on `ticket` ('' for nowhere).
  sent(report: Report, times: number, ticket: string): void {
    this.change(report, item => ({ ...item, sent: times, sentAt: this.clock(), ...(ticket ? { ticket } : {}) }))
  }

  refuse(report: Report): void { this.change(report, item => ({ ...item, refused: true })) }

  private change(report: Report, to: (item: Item) => Item): void {
    const key = keyOf(report)
    this.now = this.items.map(item => keyOf(item.report) === key ? to(item) : item)
    this.save()
  }

  /// Signing out: another account's runner is never sent this one's.
  forget(): void {
    this.now = []
    this.read = true
    this.save()
  }

  private save(): void {
    // Kept in memory if the store refuses. What it holds and this hasn't read is never written over.
    try { if (this.read) this.kept.set(KEY, JSON.stringify(this.now)) } catch {}
    for (const listener of [...this.listeners]) listener()
  }
}
