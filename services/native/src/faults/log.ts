/// The crashes, errors and failed screens this phone keeps (ov-2103), until its
/// owner's runner has them and, for the Account screen, after. The same one
/// again is one item with a count. At most `LIMIT`; the ones already sent go
/// first.
///
/// They are one account's: the one signed in, or the last that was. Another
/// signing in here drops them (`claim`), so its runner is never sent them and its
/// Account screen never lists them. A sign-in can end without a sign-out, when
/// the relay refuses its token (account/relay.ts).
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

/// One send of an item: its own id, and how many times it says. The runner counts an id once
/// (crates/store/src/crash_signatures.rs), so both stay as they are until it answers.
export interface Send { id: string; times: number }

export interface Item {
  report: Report
  /// How many times it happened, and how many of those the runner has been told of.
  times: number
  sent: number
  /// The last time, by this phone's clock. A crash's is when the phone heard of it, on the launch after.
  at: number
  sentAt?: number
  /// The send the runner hasn't answered. It may have counted it.
  send?: Send
  /// The ticket the runner filed it on.
  ticket?: string
  /// The runner will never take it.
  refused?: boolean
}

export const keyOf = ({ frames, ...rest }: Report): string =>
  JSON.stringify([rest.kind, rest.exception_name, rest.exception_type, rest.exception_code, rest.signal, rest.screen, rest.app_version, rest.app_build, ...frames.map(f => [f.binary, f.offset])])

const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
function parsed(text: string | null): { account: string | null; items: Item[] } {
  try {
    const { account, items } = JSON.parse(text ?? '{}') as { account?: unknown; items?: unknown }
    return {
      account: typeof account === 'string' ? account : null,
      items: Array.isArray(items) ? items.filter((i): i is Item => Array.isArray(i?.report?.frames) && time(i.times) && time(i.sent) && time(i.at)) : [],
    }
  } catch {
    return { account: null, items: [] }
  }
}

export class FaultLog {
  private now: readonly Item[] = []
  /// Whose they are, by the account's id; null for no one's yet, from before any sign-in or after a sign-out.
  private account: string | null = null
  private read = false
  private readonly listeners = new Set<() => void>()

  constructor(private readonly kept: Kept, private readonly newId: () => string, private readonly clock: () => number = Date.now) {}

  /// The kept ones join those already in memory once the store can be read: it can't before the phone's first unlock.
  private load(): void {
    if (this.read) return
    let text: string | null
    try { text = this.kept.get(KEY) } catch { return }
    this.read = true
    const kept = parsed(text)
    if (this.account !== null && kept.account !== null && kept.account !== this.account) {
      // Claimed by another account before the store could be read. The early ones may be from before that too.
      this.now = []
      return this.write()
    }
    this.account ??= kept.account
    const early = this.now
    this.now = kept.items
    for (const { report, times } of early) this.put(report, times)
  }

  /// `account` is signed in: they are its from here on. Another account's are dropped, and this answers whether they were.
  claim(account: string): boolean {
    this.load()
    if (this.account === account) return false
    const others = this.account !== null
    if (others) this.now = []
    this.account = account
    this.save()
    return others
  }

  /// Oldest first; the same list until it changes.
  get items(): readonly Item[] {
    this.load()
    return this.now
  }

  /// The ones the runner hasn't had, or hasn't had all of. None before the store can be read, which couldn't keep a send.
  get waiting(): Item[] {
    const items = this.items
    return this.read ? items.filter(item => item.times > item.sent && !item.refused) : []
  }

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

  /// What to send of `item`, kept before it goes: the send still unanswered, on this launch or one before, or a new one.
  begin({ report, times, sent, send }: Item): Send {
    if (send) return send
    const made = { id: this.newId(), times: Math.min(times - sent, MAX_TIMES) }
    this.change(report, item => ({ ...item, send: made }))
    return made
  }

  /// The runner has counted `send`, and filed it on `ticket` ('' for nowhere). An item let go and kept anew since isn't it.
  sent(report: Report, { id, times }: Send, ticket: string): void {
    this.change(report, ({ send, ...item }) => send?.id === id ? { ...item, sent: item.sent + times, sentAt: this.clock(), ...(ticket ? { ticket } : {}) } : { ...item, ...(send && { send }) })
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
    this.account = null
    this.read = true
    this.save()
  }

  private write(): void {
    // Kept in memory if the store refuses. What it holds and this hasn't read is never written over.
    try { if (this.read) this.kept.set(KEY, JSON.stringify({ account: this.account, items: this.now })) } catch {}
  }

  private save(): void {
    this.write()
    for (const listener of [...this.listeners]) listener()
  }
}
