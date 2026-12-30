/// A runner held in memory, speaking the push protocol the data plan asks
/// for: a snapshot on open, then deltas. The unit tests and the budget check
/// (test/browser/budget-check.mjs) play the runner with it; it is also the
/// reference for what a real runner's push adapter must do. Bytes are
/// counted as the JSON each message would be on the wire.

import type { Changes, Kind, Message, Page, RowFile, Topic } from './messages'
import { topicKey } from './messages'
import type { Limits, Metered, Transport, Write } from './transport'

interface Held {
  cursor: number
  /// Every entity of the topic, by kind and id.
  entities: Map<Kind, Map<string, { id: string }>>
  /// History not yet sent: oldest first, served from the end.
  history: { id: string }[]
  historyKind: Kind | null
  listeners: Set<(message: Message) => void>
}

export class MemoryRunner implements Transport, Metered {
  bytesIn = 0
  opens = 0
  readonly writes: Write[] = []
  /// What the next write does: answer with a message, or refuse.
  onWrite: (write: Write) => Promise<Message | null> = async () => null
  private readonly topics = new Map<string, Held>()

  private held(key: string): Held {
    let held = this.topics.get(key)
    if (!held) {
      held = { cursor: 0, entities: new Map(), history: [], historyKind: null, listeners: new Set() }
      this.topics.set(key, held)
    }
    return held
  }

  /// Put entities on a topic before anyone opens it, or after, as a delta.
  push(topic: Topic, changes: Changes): void {
    const held = this.held(topicKey(topic))
    const from = String(held.cursor)
    held.cursor++
    for (const [kind, change] of Object.entries(changes) as [Kind, { put?: { id: string }[]; drop?: string[] }][]) {
      let byId = held.entities.get(kind)
      if (!byId) held.entities.set(kind, (byId = new Map()))
      for (const entity of change.put ?? []) byId.set(entity.id, entity)
      for (const id of change.drop ?? []) byId.delete(id)
    }
    if (!held.listeners.size) return
    this.send(held, { type: 'delta', topic: topicKey(topic), from, cursor: String(held.cursor), changes })
  }

  /// History the topic serves a page at a time, older than what it holds.
  keepHistory(topic: Topic, kind: Kind, oldestFirst: { id: string }[]): void {
    const held = this.held(topicKey(topic))
    held.history = oldestFirst
    held.historyKind = kind
  }

  /// The runner lost the thread: everyone open on `topic` re-reads.
  reset(topic: Topic): void {
    const held = this.held(topicKey(topic))
    this.send(held, { type: 'reset', topic: topicKey(topic) })
  }

  open(topic: Topic, cursor: string | null, deliver: (message: Message) => void): () => void {
    const key = topicKey(topic)
    const held = this.held(key)
    this.opens++
    held.listeners.add(deliver)
    if (cursor !== String(held.cursor)) {
      const changes: Changes = {}
      for (const [kind, byId] of held.entities) (changes as Record<string, unknown>)[kind] = { put: [...byId.values()] }
      const more = held.history.length ? String(held.history.length) : null
      queueMicrotask(() => this.send(held, { type: 'snapshot', topic: key, cursor: String(held.cursor), changes, more }, deliver))
    }
    return () => held.listeners.delete(deliver)
  }

  async older(topic: Topic, before: string): Promise<Page> {
    const held = this.held(topicKey(topic))
    const end = Number(before)
    const start = Math.max(0, end - 200)
    const page: Page = {
      changes: held.historyKind ? { [held.historyKind]: { put: held.history.slice(start, end) } } : {},
      more: start > 0 ? String(start) : null,
    }
    this.bytesIn += JSON.stringify(page).length
    return page
  }

  /// The bytes `file` answers with, by `from row#index`; `fetched` is each one asked for.
  readonly files = new Map<string, Uint8Array>()
  readonly fetched: string[] = []
  onFile: (key: string) => Promise<void> = async () => {}

  async file(_terminal: string, file: RowFile): Promise<Uint8Array> {
    const key = `${file.from} ${file.row}#${file.index}`
    this.fetched.push(key)
    await this.onFile(key)
    const bytes = this.files.get(key)
    if (!bytes) throw new Error('refused')
    return bytes
  }

  takes: Limits = { images: true, files: true, over: true, each: 16 * 1024 * 1024, total: 50 * 1024 * 1024 }
  limits(): Limits {
    return this.takes
  }

  /// What the agent's own box holds, unsent (ov-2235).
  boxed: string | Error = ''
  async boxDraft(_terminal: string): Promise<string> {
    if (typeof this.boxed !== 'string') throw this.boxed
    return this.boxed
  }

  async write(write: Write): Promise<Message | null> {
    this.writes.push(write)
    return await this.onWrite(write)
  }

  private send(held: Held, message: Message, only?: (message: Message) => void): void {
    const listeners = only ? [only] : [...held.listeners]
    if (!listeners.length) return
    this.bytesIn += JSON.stringify(message).length * listeners.length
    for (const listener of listeners) listener(message)
  }
}
