/// The subscription layer (ARCHITECTURE.md, "Sync"): the only code that
/// hears the runner. Screens say which topics they read (`want`); the layer
/// opens each topic once however many screens read it, applies snapshots and
/// deltas to the store, notices a gap and re-reads, and pages history on
/// request. No screen holds a timer or a connection of its own.
///
/// Messages that arrive in the same task are applied in one store batch, so
/// a burst of deltas renders once.

import type { Changes, Message, Topic } from '../protocol/messages'
import { scopeOf, topicKey } from '../protocol/messages'
import type { Transport } from '../protocol/transport'
import type { Store } from '../store/store'
import { Files } from './files'

/// The cursor of a topic put aside while the app ran: read a moment ago, so what it says can be acted on as it was then.
const asideCursor = (at: number): string => `aside:${at}`

interface Open {
  readonly topic: Topic
  readers: number
  close: (() => void) | null
  /// A close waiting out `linger`, so a screen switch and back keeps it.
  closing: ReturnType<typeof setTimeout> | null
  paging: Promise<void> | null
  /// How many snapshots it has had: a page asked for before the last one
  /// belongs to the history that snapshot replaced.
  snapshots: number
  /// How many times it has been connected: a page asked of an earlier
  /// connection says nothing about this one.
  generation: number
  /// While a tab's first page is on its way: what deltas have touched since.
  opening: Set<string> | null
}

export interface SyncOptions {
  /// How long a topic nobody reads stays open (ms). A screen switched away
  /// from and back within it costs no snapshot.
  linger?: number
  /// What keeps the threads' files, where that isn't a browser's Blobs (ov-2205).
  files?: Files
  /// Whether a topic's newest part stays in the store, as a copy, once nobody has read it for `linger` (ov-2246): what the
  /// app shows at once as the person comes back to it, until it is read again.
  keeps?: (topic: Topic) => ((held: Changes) => Changes) | null
  now?: () => number
}

export class Sync {
  private readonly open = new Map<string, Open>()
  private queue: { key: string; message: Message }[] = []
  /// A tab is read beside the topic that hears its changes, so its page can
  /// land after a newer delta. Each such read in flight collects what deltas
  /// of its own board touch (`kind:id`), and its answer leaves those alone.
  /// Another board's say nothing of it: a ticket that left there may be here.
  private readonly reads = new Map<Set<string>, string>()
  private readonly linger: number
  private readonly keeps: NonNullable<SyncOptions['keeps']>
  private readonly now: () => number
  private online = true
  /// The files the threads draw, over the same transport (ov-1895).
  readonly files: Files

  constructor(private readonly store: Store, private readonly transport: Transport, options: SyncOptions = {}) {
    this.linger = options.linger ?? 30_000
    this.keeps = options.keeps ?? (() => null)
    this.now = options.now ?? Date.now
    this.files = options.files ?? new Files(transport)
  }

  /// Read `topic` until the returned function is called.
  want(topic: Topic): () => void {
    const key = topicKey(topic)
    let open = this.open.get(key)
    if (!open) {
      open = { topic, readers: 0, close: null, closing: null, paging: null, snapshots: 0, generation: 0, opening: null }
      this.open.set(key, open)
      this.connect(key, open, null)
    }
    if (open.closing) clearTimeout(open.closing)
    open.closing = null
    open.readers++
    let released = false
    return () => {
      if (released) return
      released = true
      this.unwant(key)
    }
  }

  /// The next older page of `topic`'s history, if there is one. Calls made
  /// while a page is on its way share it.
  older(topic: Topic): Promise<void> {
    const key = topicKey(topic)
    const open = this.open.get(key)
    const held = this.store.read().topics[key]
    const more = held?.more
    // While it is being read again, `more` is the old read's.
    if (!open || !more || held.status !== 'live') return Promise.resolve()
    if (open.paging) return open.paging
    const asked = open.snapshots
    const connection = open.generation
    const touched = new Set<string>()
    this.reads.set(touched, scopeOf(key))
    // Before the store is told: what hears of this page may ask for the next
    // at once, and must not be handed this one again.
    const done = (): boolean => {
      this.reads.delete(touched)
      // Released or connected again since: the answer is nobody's.
      if (this.open.get(key) !== open || open.generation !== connection) return false
      if (open.paging === paging) open.paging = null
      return true
    }
    const paging: Promise<void> = this.transport.older(topic, more).then(page => {
      if (!done()) return
      // A new snapshot since: the page is of the history it replaced, and would leave a hole under it.
      if (open.snapshots !== asked) return
      this.store.batch(() => {
        this.store.page(key, page.changes, touched)
        this.store.topic(key, { more: page.more })
      })
    }, error => {
      done()
      throw error
    })
    open.paging = paging
    return paging
  }

  /// Whether the runner is connected, from an app that keeps its screens through a loss (ov-2111). While it isn't,
  /// what was read stays though nobody reads it, since it couldn't be read again. Connected again, each such topic
  /// has its `linger` from then.
  connected(online: boolean): void {
    if (online === this.online) return
    this.online = online
    if (!online) return
    for (const [key, open] of this.open) if (open.readers === 0 && !open.closing) this.close(key, open)
  }

  /// Close everything: the page is going.
  dispose(): void {
    for (const [key, open] of this.open) {
      if (open.closing) clearTimeout(open.closing)
      open.close?.()
      this.store.release(key)
    }
    this.open.clear()
    this.reads.clear()
    this.files.dispose()
  }

  private connect(key: string, open: Open, cursor: string | null): void {
    open.close?.()
    this.opened(open)
    open.generation++
    open.paging = null
    if (open.topic.kind === 'board' && open.topic.tab) this.reads.set(open.opening = new Set(), scopeOf(key))
    this.store.topic(key, { status: cursor === null && this.store.read().topics[key] ? 'resyncing' : 'opening' })
    open.close = this.transport.open(open.topic, cursor, message => this.hear(key, message))
  }

  private unwant(key: string): void {
    const open = this.open.get(key)
    if (!open || --open.readers > 0) return
    this.close(key, open)
  }

  /// Let `open` go once nobody has read it for `linger`.
  private close(key: string, open: Open): void {
    open.closing = setTimeout(() => {
      open.closing = null
      if (open.readers > 0) return
      // A cursor comes with the first read: without one there is nothing to keep.
      if (!this.online && typeof this.store.read().topics[key]?.cursor === 'string') return
      open.close?.()
      this.opened(open)
      this.open.delete(key)
      this.putAway(key, open)
    }, this.linger)
  }

  /// Nobody reads `open` any more: it goes from the store, or stays there as a copy.
  private putAway(key: string, { topic }: Open): void {
    const { status, cursor } = this.store.read().topics[key] ?? {}
    const keep = typeof cursor === 'string' ? this.keeps(topic) : null, held = keep && this.store.held(key)
    if (!keep || !held) return this.store.release(key)
    this.store.batch(() => {
      this.store.replace(key, keep(held))
      // Already a copy: it is as old as it was.
      this.store.topic(key, { status: 'aside', cursor: status === 'live' ? asideCursor(this.now()) : cursor, more: null, partial: undefined })
    })
  }

  /// `open`'s first page is in, or no longer coming.
  private opened(open: Open): void {
    if (open.opening) this.reads.delete(open.opening)
    open.opening = null
  }

  private touched(key: string, changes: Changes): void {
    if (!this.reads.size) return
    const scope = scopeOf(key)
    for (const [kind, change] of Object.entries(changes) as [string, { put?: { id: string }[]; drop?: string[] }][]) {
      for (const id of [...(change.put ?? []).map(entity => entity.id), ...(change.drop ?? [])]) {
        for (const [read, of] of this.reads) if (of === scope) read.add(`${kind}:${id}`)
      }
    }
  }

  private hear(key: string, message: Message): void {
    this.queue.push({ key, message })
    if (this.queue.length === 1) queueMicrotask(() => this.drain())
  }

  private drain(): void {
    const queue = this.queue
    this.queue = []
    this.store.batch(() => {
      for (const { key, message } of queue) this.take(key, message)
    })
  }

  private take(key: string, message: Message): void {
    const open = this.open.get(key)
    if (!open) return
    const held = this.store.read().topics[key]
    switch (message.type) {
      case 'snapshot':
        open.snapshots++
        open.paging = null
        this.store.replace(key, message.changes, open.opening ?? undefined)
        this.opened(open)
        this.store.topic(key, { status: 'live', cursor: message.cursor, more: message.more ?? null, partial: message.partial })
        return
      case 'delta':
        if (held?.status !== 'live' || held.cursor !== message.from) {
          // A gap: something between what we hold and this was lost.
          if (held?.status === 'live') this.connect(key, open, null)
          return
        }
        this.store.apply(message.changes, key)
        this.touched(key, message.changes)
        this.store.topic(key, { cursor: message.cursor })
        return
      case 'reset':
        this.connect(key, open, null)
        return
    }
  }
}
