/// The subscription layer (ARCHITECTURE.md, "Sync"): the only code that
/// hears the runner. Screens say which topics they read (`want`); the layer
/// opens each topic once however many screens read it, applies snapshots and
/// deltas to the store, notices a gap and re-reads, and pages history on
/// request. No screen holds a timer or a connection of its own.
///
/// Messages that arrive in the same task are applied in one store batch, so
/// a burst of deltas renders once.

import type { Message, Topic } from '../protocol/messages'
import { topicKey } from '../protocol/messages'
import type { Transport } from '../protocol/transport'
import type { Store } from '../store/store'

interface Open {
  readonly topic: Topic
  readers: number
  close: (() => void) | null
  /// A close waiting out `linger`, so a screen switch and back keeps it.
  closing: ReturnType<typeof setTimeout> | null
  paging: Promise<void> | null
}

export interface SyncOptions {
  /// How long a topic nobody reads stays open (ms). A screen switched away
  /// from and back within it costs no snapshot.
  linger?: number
}

export class Sync {
  private readonly open = new Map<string, Open>()
  private queue: { key: string; message: Message }[] = []
  private readonly linger: number

  constructor(private readonly store: Store, private readonly transport: Transport, options: SyncOptions = {}) {
    this.linger = options.linger ?? 30_000
  }

  /// Read `topic` until the returned function is called.
  want(topic: Topic): () => void {
    const key = topicKey(topic)
    let open = this.open.get(key)
    if (!open) {
      open = { topic, readers: 0, close: null, closing: null, paging: null }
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
    const more = this.store.read().topics[key]?.more
    if (!open || !more) return Promise.resolve()
    open.paging ??= this.transport.older(topic, more).then(page => {
      this.store.batch(() => {
        this.store.apply(page.changes, key)
        this.store.topic(key, { more: page.more })
      })
    }).finally(() => {
      open.paging = null
    })
    return open.paging
  }

  /// Close everything: the page is going.
  dispose(): void {
    for (const [key, open] of this.open) {
      if (open.closing) clearTimeout(open.closing)
      open.close?.()
      this.store.release(key)
    }
    this.open.clear()
  }

  private connect(key: string, open: Open, cursor: string | null): void {
    open.close?.()
    this.store.topic(key, { status: cursor === null && this.store.read().topics[key] ? 'resyncing' : 'opening' })
    open.close = this.transport.open(open.topic, cursor, message => this.hear(key, message))
  }

  private unwant(key: string): void {
    const open = this.open.get(key)
    if (!open || --open.readers > 0) return
    open.closing = setTimeout(() => {
      open.closing = null
      if (open.readers > 0) return
      open.close?.()
      this.open.delete(key)
      this.store.release(key)
    }, this.linger)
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
        this.store.replace(key, message.changes)
        this.store.topic(key, { status: 'live', cursor: message.cursor, more: message.more ?? null })
        return
      case 'delta':
        if (held?.status !== 'live' || held.cursor !== message.from) {
          // A gap: something between what we hold and this was lost.
          if (held?.status === 'live') this.connect(key, open, null)
          return
        }
        this.store.apply(message.changes, key)
        this.store.topic(key, { cursor: message.cursor })
        return
      case 'reset':
        this.connect(key, open, null)
        return
    }
  }
}
