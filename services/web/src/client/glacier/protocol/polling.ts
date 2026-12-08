/// A `Transport` over a runner that does not push yet (ARCHITECTURE.md,
/// "Migration"). It reads each open topic whole on one shared clock and
/// hands the sync layer what changed as a delta, so screens are written
/// against deltas from the start and the store's update cost is already
/// proportional to the change. The bytes are not: each read is still the
/// whole topic, which is what the data plan's runner tickets remove. When
/// they land, this file goes and a push transport takes its place.
///
/// One timer for every topic, and none while nothing is open or the page is
/// hidden.

import type { Changes, Kind, Message, Page, Topic } from './messages'
import { topicKey } from './messages'
import type { Transport, Write } from './transport'

export interface PollSources {
  /// The whole topic as the runner has it now.
  read(topic: Topic): Promise<Changes>
  older(topic: Topic, before: string): Promise<Page>
  write(action: Write): Promise<void>
}

export interface Clock {
  every(run: () => void, ms: number): unknown
  stop(handle: unknown): void
  visible(): boolean
}

interface Polled {
  topic: Topic
  cursor: number
  held: Map<Kind, Map<string, { id: string; v: number }>> | null
  deliver: (message: Message) => void
  reading: boolean
}

export class PollingTransport implements Transport {
  private readonly polled = new Map<string, Polled>()
  private handle: unknown = null

  constructor(private readonly sources: PollSources, private readonly clock: Clock, private readonly ms = 5000) {}

  open(topic: Topic, _cursor: string | null, deliver: (message: Message) => void): () => void {
    const key = topicKey(topic)
    const polled: Polled = { topic, cursor: 0, held: null, deliver, reading: false }
    this.polled.set(key, polled)
    void this.poll(polled)
    this.handle ??= this.clock.every(() => this.tick(), this.ms)
    return () => {
      if (this.polled.get(key) === polled) this.polled.delete(key)
      if (!this.polled.size && this.handle !== null) {
        this.clock.stop(this.handle)
        this.handle = null
      }
    }
  }

  older(topic: Topic, before: string): Promise<Page> {
    return this.sources.older(topic, before)
  }

  async write(action: Write): Promise<Message | null> {
    await this.sources.write(action)
    return null
  }

  /// Read every open topic now; the clock calls this.
  tick(): void {
    if (!this.clock.visible()) return
    for (const polled of this.polled.values()) void this.poll(polled)
  }

  private async poll(polled: Polled): Promise<void> {
    if (polled.reading) return
    polled.reading = true
    try {
      const now = await this.sources.read(polled.topic)
      if (this.polled.get(topicKey(polled.topic)) !== polled) return
      const fresh = index(now)
      const key = topicKey(polled.topic)
      if (!polled.held) {
        polled.held = fresh
        polled.deliver({ type: 'snapshot', topic: key, cursor: String(polled.cursor), changes: now })
        return
      }
      const changes = diff(polled.held, fresh)
      polled.held = fresh
      if (!changes) return
      const from = String(polled.cursor++)
      polled.deliver({ type: 'delta', topic: key, from, cursor: String(polled.cursor), changes })
    } catch {
      // A failed read is the next tick's to retry; the store keeps what it had.
    } finally {
      polled.reading = false
    }
  }
}

function index(changes: Changes): Map<Kind, Map<string, { id: string; v: number }>> {
  const out = new Map<Kind, Map<string, { id: string; v: number }>>()
  for (const [kind, change] of Object.entries(changes) as [Kind, { put?: { id: string; v: number }[] }][]) {
    out.set(kind, new Map((change.put ?? []).map(entity => [entity.id, entity])))
  }
  return out
}

/// What changed from `was` to `now`, by `v`, or null for nothing.
export function diff(
  was: Map<Kind, Map<string, { id: string; v: number }>>,
  now: Map<Kind, Map<string, { id: string; v: number }>>,
): Changes | null {
  const changes: Record<string, { put?: unknown[]; drop?: string[] }> = {}
  let any = false
  for (const kind of new Set([...was.keys(), ...now.keys()])) {
    const before = was.get(kind) ?? new Map()
    const after = now.get(kind) ?? new Map()
    const put = [...after.values()].filter(entity => before.get(entity.id)?.v !== entity.v)
    const drop = [...before.keys()].filter(id => !after.has(id))
    if (!put.length && !drop.length) continue
    any = true
    changes[kind] = { ...(put.length ? { put } : {}), ...(drop.length ? { drop } : {}) }
  }
  return any ? (changes as Changes) : null
}
