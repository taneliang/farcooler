/// A `Transport` over a runner's event stream (ov-1762; ARCHITECTURE.md,
/// "Sync"). A topic is read when it is opened and again only when an event
/// says it moved, and what changed is handed to the sync layer as a delta.
/// Nothing is read on a clock, so a runner where nothing happens is sent
/// nothing.
///
/// Which event moves which topic is `touches`. A thread has no event: its
/// rows are followed (`agent.rows_follow`, which the runner holds open while
/// nothing changes).
///
/// When the runner says events were missed, and when a new connection
/// replaces a lost one, every open topic is reset: the sync layer opens each
/// again, from a snapshot. A followed topic read again (its follow was reset,
/// or failed) is a snapshot too: the newest page and where the history above
/// it starts, so nothing between can be missed.
///
/// An answer or an approval the runner took keeps its item out: the runner's
/// event comes a quarter second later (daemon watch.rs), and until a read of
/// Needs you that began after the runner took it, the list may still hold it.

import type { Changes, Kind, Message, Outcome, Page, Repair, RowFile, Topic } from './messages'
import { topicKey } from './messages'
import type { LandingAt, Limits, Transport, Write, WriterState } from './transport'

/// What a `PushLink`'s subscription says, as crates/client's `event_json`
/// writes it: the runner's `Event`, named by its field, with the ids that say
/// what moved. `lost` is the connection's own: no more events will come.
export interface RunnerEvent {
  kind: string
  /// The board a `task_changed` is on, and the one it just left. Neither, from
  /// a runner without `workstreams`: any board may have moved.
  workspace?: string | null
  fromWorkspace?: string | null
  terminal?: string | null
  /// The ticket a `task_changed` is about.
  task?: string | null
  worktree?: string | null
  /// The runner it came from, when that is one behind the runner in front.
  runner?: string
}

/// One whole read of a topic.
export interface TopicRead {
  changes: Changes
  /// Where older history starts, or null for none.
  more?: string | null
  /// For a followed topic: where to follow from.
  after?: string
  /// A board's first tab was read whole again, so its other tabs' pages no
  /// longer stand: each open one is read again.
  again?: boolean
  /// The read holds only the newest of this kind (a ticket's notes): older
  /// ones a topic already had still stand.
  newest?: Kind
  /// Part of it isn't read yet, or is what was read before since reading that
  /// part failed: the rest is delivered, and the topic is read again a little
  /// later.
  partial?: boolean
}

/// One connection to a runner: the reads, and the event stream. The app layer
/// makes one over each `WebRunner` and hands it to `connect`.
export interface PushLink {
  /// Whose runner this link is to; absent where a transport only ever has one runner's (ov-2239).
  readonly runner?: string
  /// `WebRunner.subscribe`: `listener` gets each event as JSON.
  subscribe(listener: (json: string) => void): void
  /// An event that moves `topic` for this link alone, besides those `touches` names. Asked of each open topic, so
  /// the link may also start a read of its own that the event calls for.
  moves?(topic: Topic, event: RunnerEvent): boolean
  /// The whole topic as the runner has it now.
  read(topic: Topic): Promise<TopicRead>
  /// For a topic `read` answered `after` for: what changed since, held by the
  /// runner while nothing has. Null when it can't say, and the topic is to be
  /// read again whole.
  follow(topic: Topic, after: string): Promise<{ changes: Changes; after: string } | null>
  older(topic: Topic, before: string): Promise<Page>
  write(action: Write): Promise<void>
  /// The whole topic again from what the link already holds, asking the
  /// runner nothing, or null when it holds nothing to say it from.
  local?(topic: Topic): TopicRead | null
  /// `Transport.file` and `Transport.limits`, on this connection.
  file?(terminal: string, file: RowFile): Promise<Uint8Array>
  limits?(): Limits | null
  boxDraft?(terminal: string): Promise<string>
  /// `Transport.repairs` and `Transport.repair`. After a repair the runner took, the topic is read again.
  repairs?(at: LandingAt, failed: boolean): Promise<Repair[]>
  repair?(at: LandingAt, repair: Repair | null, reason?: string): Promise<Outcome>
  /// `Transport.takeOver` and `Transport.watchWriter`, on this connection.
  takeOver?(terminal: string): Promise<boolean>
  watchWriter?(terminal: string, told: (state: WriterState) => void): () => void
}

/// The one timer this needs, from outside: a failed read is tried again.
export interface Delay {
  after(run: () => void, ms: number): () => void
}

/// Whether `event` says `topic` may have changed.
export function touches(topic: Topic, event: RunnerEvent): boolean {
  // What a runner behind the one in front says is of its asks and its own open ticket alone.
  if (event.runner && topic.kind !== 'needs' && topic.kind !== 'ticket') return false
  switch (topic.kind) {
    case 'needs': return event.kind === 'needs_you_changed'
    // A tab read in pages learns of changes through the first tab's topic,
    // which asks for only what moved: it is never read again on an event.
    case 'board':
      return !topic.tab && event.kind === 'task_changed'
        && (!event.workspace || event.workspace === topic.workspace || event.fromWorkspace === topic.workspace)
    // The palette's tickets ask only what changed, so any change on the board is worth it.
    case 'search':
      return event.kind === 'task_changed'
        && (!event.workspace || event.workspace === topic.workspace || event.fromWorkspace === topic.workspace)
    // An agent's row moves with its terminal, the fleet, or its ticket, and
    // its ask glyph and urgent flag come from Needs You: that event moves it too
    // (the runner debounces it, so this costs one re-read).
    case 'agents':
      return event.kind === 'terminal_changed' || event.kind === 'fleet_changed' || event.kind === 'needs_you_changed'
        || (event.kind === 'task_changed'
          && (!event.workspace || event.workspace === topic.workspace || event.fromWorkspace === topic.workspace))
    case 'ticketAgents':
      return event.kind === 'terminal_changed' || event.kind === 'fleet_changed' || event.kind === 'needs_you_changed'
        || (event.kind === 'task_changed' && (!event.task || event.task === topic.ticket))
    case 'thread': case 'chats': return false
    case 'ticket': return event.kind === 'task_changed' && (!event.task || event.task === topic.id) && (event.runner ?? '') === (topic.runner ?? '')
    case 'changed': return event.kind === 'change_set_changed' && event.worktree === topic.worktree
    // ov-1765's event, which carries the landing: the link has taken it by now, and the read asks the runner nothing.
    case 'landings':
      return event.kind === 'landing_changed' && (!event.workspace || event.workspace === topic.workspace)
    // The runner says `plan_changed` for an agent, the engine, an initiative and a ruling; a ticket says its own.
    case 'plan':
      return (event.kind === 'plan_changed' || event.kind === 'task_changed')
        && (!event.workspace || event.workspace === topic.workspace || event.fromWorkspace === topic.workspace)
  }
}

/// The first wait before a failed read is tried again, doubling to the last.
const RETRY_MS = 1000
const RETRY_MAX_MS = 30_000

type Held = Map<Kind, Map<string, { id: string; v: number }>>

interface Open {
  readonly topic: Topic
  readonly deliver: (message: Message) => void
  cursor: number
  /// What was last delivered, or null before the snapshot.
  held: Held | null
  /// Whether what was last delivered was `partial`.
  partial: boolean
  reading: boolean
  /// An event arrived during a read, which may not have seen it.
  stale: boolean
  failures: number
  cancelRetry: (() => void) | null
  /// Writes waiting for a read that began after them (`after`, a number of `order`) to be delivered.
  waiting: { after: number; done(): void }[]
}

export class PushTransport implements Transport {
  private readonly topics = new Map<string, Open>()
  private link: PushLink | null = null
  /// Writes waiting for a connection (`relinked`).
  private readonly relinking = new Set<() => void>()
  private connected = false
  /// Orders reads against writes: each read takes a number as it starts, and each item answered one as the runner
  /// takes the answer. A read numbered below an item's can't have seen the answer.
  private order = 0
  private readonly answered = new Map<string, number>()
  /// The link to ask `local`, kept after it is lost: what it holds still is.
  private last: PushLink | null = null
  /// Who is told of each terminal's input lease, and what stops their watch on the link in use.
  private readonly writers = new Map<object, { terminal: string; told: (state: WriterState) => void; stop: (() => void) | null }>()

  constructor(private readonly delay: Delay) {}

  /// Use `link` from now on: the first connection, or the one that replaces a
  /// lost one. Subscribes before anything is read, so no change falls between.
  connect(link: PushLink): void {
    const again = this.connected
    this.link = this.last = link
    this.connected = true
    link.subscribe(json => this.hear(link, JSON.parse(json) as RunnerEvent))
    if (this.link !== link) return
    // A lease is held by a connection: on a new one, each watch starts again.
    for (const watch of this.writers.values()) {
      watch.stop?.()
      watch.stop = link.watchWriter?.(watch.terminal, watch.told) ?? null
    }
    for (const done of [...this.relinking]) done()
    // Topics opened before the first connection have only to be read; after
    // that, whatever is held may be out of date.
    if (again) this.resetAll()
    else for (const open of this.topics.values()) void this.read(open)
  }

  linked(): object | null {
    return this.link
  }

  runner(): string | undefined {
    return this.last?.runner
  }

  relinked(than: object | null): Promise<void> {
    if (this.link && this.link !== than) return Promise.resolve()
    return new Promise(resolve => {
      let cancel: (() => void) | null = null
      const done = (): void => {
        cancel?.()
        this.relinking.delete(done)
        resolve()
      }
      this.relinking.add(done)
      // The write can fail before the loss is heard, and a slow answer is no loss: after a moment the same
      // connection is tried again, unless it is gone by then.
      if (this.link) cancel = this.delay.after(() => { if (this.link) done() }, RETRY_MS)
    })
  }

  open(topic: Topic, _cursor: string | null, deliver: (message: Message) => void): () => void {
    const key = topicKey(topic)
    this.drop(this.topics.get(key))
    const open: Open = { topic, deliver, cursor: 0, held: null, partial: false, reading: false, stale: false, failures: 0, cancelRetry: null, waiting: [] }
    this.topics.set(key, open)
    void this.read(open)
    return () => this.drop(open)
  }

  /// What the link holds says something else now (the day turned): deliver
  /// what changed in each open topic, with no read.
  reproject(): void {
    for (const open of this.topics.values()) {
      const now = open.held ? this.last?.local?.(open.topic) : null
      if (now) this.take(open, now)
    }
  }

  async older(topic: Topic, before: string): Promise<Page> {
    if (!this.link) throw new Error('closed')
    const page = await this.link.older(topic, before)
    // More of the Plan's Next may move what is drawn already (a ticket that started), so it comes as a read of the topic.
    const plan = topic.kind === 'plan' && this.topics.get(topicKey(topic))
    if (plan) await this.read(plan)
    return page
  }

  async write(action: Write): Promise<Message | null> {
    // `unsent`: with nothing to carry it, it can't have arrived (sync/actions.ts).
    if (!this.link) throw Object.assign(new Error('closed'), { unsent: true })
    // The writes that name an item on Needs you take it off.
    const need = 'need' in action ? action.need : null
    if (need === null) {
      const plan = action.action === 'keep' || action.action === 'keepAll' || action.action === 'next'
        || action.action === 'moveTicket' || action.action === 'moveTheme'
      try {
        await this.link.write(action)
      } catch (error) {
        // Refused: the Plan's own read says how it stands now.
        if (plan) void this.readPlan(action.workspace)
        throw error
      }
      // Taken: done once the Plan says so, without waiting for the event. The next change is made from what it says.
      if (plan) await this.readPlan(action.workspace)
      return null
    }
    try {
      await this.link.write(action)
    } catch (error) {
      // Refused: often because someone else got there first, so read the list again.
      this.readNeeds()
      throw error
    }
    this.answered.set(need, ++this.order)
    this.topics.get('needs')?.held?.get('need')?.delete(need)
    // Not waiting for the event: this read began after the answer, and says whether the runner still lists it.
    this.readNeeds()
    // The write's own truth: the item is gone.
    return { type: 'delta', topic: 'needs', from: '', cursor: '', changes: { need: { drop: [need] } } }
  }

  file(terminal: string, file: RowFile): Promise<Uint8Array> {
    return this.link?.file?.(terminal, file) ?? Promise.reject(new Error('closed'))
  }

  limits(): Limits | null {
    return this.link?.limits?.() ?? null
  }

  boxDraft(terminal: string): Promise<string> {
    return this.link?.boxDraft?.(terminal) ?? Promise.reject(new Error('closed'))
  }

  repairs(at: LandingAt, failed: boolean): Promise<Repair[]> {
    return this.link?.repairs?.(at, failed) ?? Promise.reject(new Error('closed'))
  }

  async repair(at: LandingAt, repair: Repair | null, reason?: string): Promise<Outcome> {
    const outcome = await (this.link?.repair?.(at, repair, reason) ?? Promise.reject(new Error('closed')))
    const open = this.topics.get(topicKey({ kind: 'landings', workspace: at.workspace }))
    if (open) void this.read(open)
    return outcome
  }

  takeOver(terminal: string): Promise<boolean> {
    return this.link?.takeOver?.(terminal) ?? Promise.resolve(false)
  }

  watchWriter(terminal: string, told: (state: WriterState) => void): () => void {
    const key = {}
    this.writers.set(key, { terminal, told, stop: this.link?.watchWriter?.(terminal, told) ?? null })
    return () => {
      this.writers.get(key)?.stop?.()
      this.writers.delete(key)
    }
  }

  private readNeeds(): void {
    const needs = this.topics.get('needs')
    if (needs) void this.read(needs)
  }

  /// Read the Plan again. Resolves once a read that began from now on is delivered, or none will be: the read
  /// failed, the connection is gone or the topic is closed.
  private readPlan(workspace: string): Promise<void> {
    const plan = this.topics.get(topicKey({ kind: 'plan', workspace }))
    if (!plan || !this.link) return Promise.resolve()
    const after = this.order
    return new Promise(done => {
      plan.waiting.push({ after, done })
      void this.read(plan)
    })
  }

  /// Let go of the writes waiting on `open` that a read numbered `began` answers.
  private release(open: Open, began = Infinity): void {
    open.waiting = open.waiting.filter(waiting => {
      if (waiting.after >= began) return true
      waiting.done()
      return false
    })
  }

  private hear(link: PushLink, event: RunnerEvent): void {
    // A connection that has been replaced has nothing left to say.
    if (link !== this.link) return
    if (event.kind === 'lost') {
      this.link = null
      for (const open of this.topics.values()) {
        this.unschedule(open)
        this.release(open)
      }
      return
    }
    if (event.kind === 'events_missed') return this.resetAll()
    for (const open of this.topics.values()) {
      if (touches(open.topic, event) || link.moves?.(open.topic, event)) void this.read(open)
    }
  }

  private resetAll(): void {
    for (const [key, open] of [...this.topics]) {
      this.drop(open)
      open.deliver({ type: 'reset', topic: key })
    }
  }

  private resetTabs(workspace: string): void {
    for (const [key, open] of [...this.topics]) {
      if (open.topic.kind !== 'board' || !open.topic.tab || open.topic.workspace !== workspace) continue
      this.drop(open)
      open.deliver({ type: 'reset', topic: key })
    }
  }

  private current(open: Open): boolean {
    return this.topics.get(topicKey(open.topic)) === open
  }

  private drop(open: Open | undefined): void {
    if (!open || !this.current(open)) return
    this.unschedule(open)
    this.release(open)
    this.topics.delete(topicKey(open.topic))
  }

  private unschedule(open: Open): void {
    open.cancelRetry?.()
    open.cancelRetry = null
  }

  /// Read `open` whole and deliver what it changed. One read at a time: an
  /// event during one is answered by one more after it.
  private async read(open: Open): Promise<void> {
    const link = this.link
    if (!link) return
    if (open.reading) {
      open.stale = true
      return
    }
    this.unschedule(open)
    open.reading = true
    let after: string | undefined
    let partial: boolean | undefined
    try {
      do {
        open.stale = false
        const began = ++this.order
        const now = await link.read(open.topic)
        if (!this.current(open) || link !== this.link) return
        this.take(open, open.topic.kind === 'needs' ? this.withoutAnswered(now, began) : now)
        this.release(open, began)
        if (now.again && open.topic.kind === 'board') this.resetTabs(open.topic.workspace)
        after = now.after
        partial = now.partial
      } while (open.stale)
      if (partial) return this.retry(open, link)
      // A followed topic is well only once its follow answers, or one that
      // always fails would be read again every second.
      if (after === undefined) open.failures = 0
    } catch {
      this.retry(open, link)
      return
    } finally {
      open.reading = false
      this.release(open)
    }
    if (after !== undefined) void this.follow(open, link, after)
  }

  private async follow(open: Open, link: PushLink, after: string): Promise<void> {
    try {
      while (this.current(open) && link === this.link) {
        const next = await link.follow(open.topic, after)
        if (!this.current(open) || link !== this.link) return
        if (!next) return void this.read(open)
        open.failures = 0
        after = next.after
        this.apply(open, next.changes)
      }
    } catch {
      this.retry(open, link)
    }
  }

  /// The store keeps what it had; the topic is read again a little later.
  private retry(open: Open, link: PushLink): void {
    if (!this.current(open) || link !== this.link) return
    this.unschedule(open)
    const wait = Math.min(RETRY_MS * 2 ** open.failures++, RETRY_MAX_MS)
    open.cancelRetry = this.delay.after(() => void this.read(open), wait)
  }

  /// `now`, a read of Needs you that began at `began`, without the items answered since it began. One that began
  /// after an item's answer is the runner's word on it, and the item's mark is done with.
  private withoutAnswered(now: TopicRead, began: number): TopicRead {
    const unseen = new Set<string>()
    for (const [need, taken] of this.answered) {
      if (began > taken) this.answered.delete(need)
      else unseen.add(need)
    }
    if (!unseen.size) return now
    const put = (now.changes.need?.put ?? []).filter(need => !unseen.has(need.id))
    return { ...now, changes: { ...now.changes, need: { ...now.changes.need, put } } }
  }

  private take(open: Open, now: TopicRead): void {
    const fresh = index(now.changes)
    const topic = topicKey(open.topic)
    if (now.newest && open.held && !keepOlder(open.held, fresh, now.newest, !!now.more)) open.held = null
    // A followed topic's read is its newest page, not all of it: say it as a snapshot, so what was held beside it
    // goes and `more` is where the history above this page starts.
    // A snapshot is what says a topic is partial, or no longer: a delta doesn't, and there may be none.
    const partial = !!now.partial
    if (!open.held || now.after !== undefined || partial !== open.partial) {
      open.held = fresh
      open.partial = partial
      open.deliver({ type: 'snapshot', topic, cursor: String(open.cursor), changes: now.changes, more: now.more, ...(partial && { partial }) })
      return
    }
    const changes = dropped(diff(open.held, fresh), now.changes)
    open.held = fresh
    if (changes) this.send(open, changes)
  }

  /// A follow's changes, on top of what is held.
  private apply(open: Open, changes: Changes): void {
    if (!open.held) return
    let any = false
    for (const [kind, change] of Object.entries(changes) as [Kind, { put?: { id: string; v: number }[]; drop?: string[] }][]) {
      let byId = open.held.get(kind)
      if (!byId) open.held.set(kind, (byId = new Map()))
      for (const entity of change.put ?? []) byId.set(entity.id, entity)
      for (const id of change.drop ?? []) byId.delete(id)
      any ||= !!(change.put?.length || change.drop?.length)
    }
    if (any) this.send(open, changes)
  }

  private send(open: Open, changes: Changes): void {
    const from = String(open.cursor++)
    open.deliver({ type: 'delta', topic: topicKey(open.topic), from, cursor: String(open.cursor), changes })
  }
}

function index(changes: Changes): Held {
  const out: Held = new Map()
  for (const [kind, change] of Object.entries(changes) as [Kind, { put?: { id: string; v: number }[] }][]) {
    out.set(kind, new Map((change.put ?? []).map(entity => [entity.id, entity])))
  }
  return out
}

/// A read of a topic's newest `kind` (a ticket's newest notes), to be compared with what is `held`: the ones before it
/// still stand, so they are put under it. False when it meets none of them while there is `more` behind it: what came
/// between is missing, and the read is to be taken as a snapshot.
export function keepOlder(held: Held, read: Held, kind: Kind, more: boolean): boolean {
  const before = held.get(kind)
  if (!before?.size) return true
  let now = read.get(kind)
  if (!now) read.set(kind, (now = new Map()))
  if (more && ![...now.keys()].some(id => before.has(id))) return false
  for (const [id, entity] of before) if (!now.has(id)) now.set(id, entity)
  return true
}

/// `changes` with the drops a read names itself: entities this topic never
/// delivered (a page of another topic brought them) that are gone.
export function dropped(changes: Changes | null, read: Changes): Changes | null {
  let out = changes
  for (const [kind, change] of Object.entries(read) as [Kind, { drop?: string[] }][]) {
    if (!change.drop?.length) continue
    const was = (out?.[kind] ?? {}) as { put?: unknown[]; drop?: string[] }
    const drop = [...new Set([...(was.drop ?? []), ...change.drop])]
    out = { ...(out ?? {}), [kind]: { ...was, drop } } as Changes
  }
  return out
}

/// What changed from `was` to `now` (a different `v` is a change), or null for nothing.
export function diff(was: Held, now: Held): Changes | null {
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
