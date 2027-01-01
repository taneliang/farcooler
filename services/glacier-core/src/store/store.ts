/// The one store (ARCHITECTURE.md, "The store"): server entities normalized
/// by kind and id, the UI state the screens share, and each topic's sync
/// state. Read with `useSelector` (select/hooks.ts); written only by the sync
/// layer (server data) and by actions (UI state, optimistic writes).
///
/// Every write makes a new immutable `State` and tells each subscriber once.
/// Writes share structure: a patch that changes one ticket makes a new ticket
/// collection and a new object for that ticket, and keeps every other
/// ticket's object, so a selector over an unchanged ticket returns the same
/// object and its row does not render. A patch that changes nothing (the
/// same `v` again) returns the same `State` and tells no one.
///
/// `v` says whether an entity changed, never which of two is newer: what a
/// snapshot or a delta says is the runner's latest word, in the order its
/// cursor gives it, and replaces what is held. A page of history may be
/// older than what is held, so it only adds.
///
/// A topic speaks only for what it holds. A ticket moved from one board to
/// another is in both boards' topics for a while, and their reads land in
/// either order: each topic keeps what it last said of an entity, so when one
/// says it is gone, the entity is as the other says, not gone.
///
/// A topic that nobody reads may leave a copy (ov-2246), which speaks for nothing: no entity is in the state by it, and
/// none that is stays by it, as it hears no more of the runner. It hears what the open topics are told, so what they say
/// is gone is gone from it too. Once its topic is read again what it holds is there at once, and a copy still, until the
/// runner's snapshot.
///
/// Optimistic writes are layers over the server's truth: the visible state
/// is the server's state with each pending layer applied in order. Settling
/// a layer drops it and applies the runner's answer to the truth; rolling
/// one back only drops it. A server patch that arrives meanwhile lands
/// under the layers, so a layer never hides a change it didn't make.

import type { Changes, Entity, Kind } from '../protocol/messages'
import { KINDS, scopeOf } from '../protocol/messages'
import type { Attachment } from '../protocol/transport'

export interface Collection<E> {
  readonly byId: ReadonlyMap<string, E>
}

export type ServerState = { readonly [K in Kind]: Collection<Entity<K>> }

/// Where the orchestrator pane is (ov-1751 §2): docked at 456 px beside the
/// page, collapsed to a 48 px rail, overlaid as a sheet, or taking over the
/// panel (first run, phone). What the shell draws is `paneMode`
/// (select/layout.ts), a function of this state and the window's width.
export type PaneMode = 'docked' | 'collapsed' | 'overlay' | 'takeover'

/// What a workspace's orchestrator has been typed and not yet taken: kept
/// here, not in the composer, so folding the pane, closing its sheet or
/// switching workspace loses none of it.
export interface Draft {
  readonly text: string
  /// What of `text` was pasted, as ranges of it (ov-1739).
  readonly pasted: readonly { readonly start: number; readonly end: number }[]
  readonly sending: boolean
  /// The message on its way while it waits for the connection (ov-2239): the
  /// box may hold other words by now, and this is what goes.
  readonly waiting?: { readonly text: string; readonly files: readonly Attachment[] }
  /// The last send was refused, and the word it was refused with.
  readonly notSent: boolean
  readonly why?: string
  /// The one question before a message goes in place of the draft in the agent's box (ov-2235): to send those `words`
  /// first, or put them aside. Null words can't be shown. Absent while the words are being read, or nothing is asked.
  readonly over?: { readonly how: 'first' | 'aside'; readonly words: string | null } | null
  /// Those words are being read.
  readonly looking?: 'first' | 'aside' | null
  /// The files waiting to go with the message (ov-1895). Held in memory
  /// alone: a reload keeps the words, not these.
  readonly files?: readonly Attachment[]
  /// The app's (ov-2209): the files that waited when it last closed, by name, until they are attached again or the
  /// message goes.
  readonly dropped?: readonly string[]
  /// The app's: these words were on their way and nothing said whether they arrived.
  readonly unsure?: boolean
  /// The message on its way isn't the box's own words (a first-run ask), so it says nothing of them.
  readonly aside?: boolean
  /// The app's (ov-2236): the messages sent from this box that the thread has no row of yet, oldest first.
  readonly out?: readonly Outgoing[]
  /// The app's: the thread's row of the last one that arrived.
  readonly delivered?: string
  /// Why the last file wasn't attached, as a word; null once that is past.
  readonly notAttached?: string | null
  /// The last Stop failed: the runner's word, and the turn it was to stop.
  readonly notStopped?: { readonly word: string; readonly turn: string | null } | null
}

/// A message the app has taken from its box (ov-2236): a bubble in the thread from then on, until the thread's own row of
/// it arrives. A `failed` one stays until the person sends it again, takes it back or removes it.
export interface Outgoing {
  readonly id: string
  readonly text: string
  readonly files?: readonly Attachment[]
  /// The names of its files that weren't kept when the app closed: it can only be taken back.
  readonly dropped?: readonly string[]
  readonly state: 'sending' | 'sent' | 'failed'
  /// The word it was refused with.
  readonly why?: string
  /// Nothing said whether it arrived, so it isn't sent again unasked.
  readonly unsure?: boolean
  /// Where it goes (select/outgoing.ts's `toThread` or `toNotes`).
  readonly to: string
  /// The newest line there when the runner was given it; null when that wasn't read, and none until the runner is given it.
  readonly after?: number | null
  /// The newest rows up to there, by id, newest first: another reading of the thread numbers its rows anew (sync/arrivals.ts).
  readonly known?: readonly string[]
  /// The lines up to there that waited for the agent, by id.
  readonly waits?: readonly string[]
  /// Its line there, drawn in its place, which came before the runner's answer.
  readonly row?: string
  /// On its way, it waits for the connection (ov-2239).
  readonly waiting?: boolean
}

/// Sends one message: null once the runner took it, else the word it was refused with, having called `unheard` first when it may
/// have arrived all the same.
export type Deliver = (message: Outgoing, unheard: () => void, waiting: (on: boolean) => void) => Promise<string | null>

export const NO_DRAFT: Draft = Object.freeze({ text: '', pasted: Object.freeze([]), sending: false, notSent: false })

export interface Launch { readonly sending: boolean; readonly failed: string | null }

/// A landing's last Retry or repair: on its way, or what came of it.
export interface Repairing { readonly sending: boolean; readonly ok: boolean; readonly said: string | null; readonly detail: string | null }

/// What the screens share that isn't the runner's and isn't in the URL.
export interface UiState {
  /// The keyboard's row in each list, by list name: the row's key (a line
  /// or row id), never its index, so it stays on its entity when the list
  /// changes around it. J and K move it.
  readonly active: Readonly<Record<string, string>>
  /// The pane as the person left it: docked or collapsed (⌘⇧J), null until
  /// they choose, so the window's width decides. The one thing the app layer
  /// remembers between visits.
  readonly paneHome: 'docked' | 'collapsed' | null
  /// The pane is open over the page as a sheet (⌘J from the rail). It goes
  /// back to `paneHome` when it closes.
  readonly sheet: boolean
  /// A screen that needs the width (a ticket's Terminal tab) has the pane
  /// collapsed for as long as it says so, without changing `paneHome`.
  readonly paneHold: boolean
  /// The sidebar folded to its rail by choice (⌘\ at 1280 px and up),
  /// remembered with the pane's mode.
  readonly sidebarFolded: boolean
  /// The full sidebar is open over the page while the window shows its rail
  /// (⌘\ below 1280 px).
  readonly sidebarOver: boolean
  /// Writes that failed and were rolled back, newest last, for the toast:
  /// which action, and the runner's refusal for the core to word.
  readonly refused: readonly Refusal[]
  /// The composer's words, by workspace.
  readonly drafts: Readonly<Record<string, Draft>>
  /// The reply being written to each Needs you item, by its id, until the
  /// runner takes it: an item leaving the list, a refusal or another screen
  /// loses none of it.
  readonly replies: Readonly<Record<string, string>>
  /// The replies that may have arrived, by the same ids: one on its way now, or one nothing said the outcome of.
  readonly replyMarks: Readonly<Record<string, ReplyMark>>
  /// The restarts and starts asked for (ov-1896), by terminal, workspace or ticket id:
  /// on its way, or why the runner refused it.
  readonly launches: Readonly<Record<string, Launch>>
  /// The last repair or retry of each landing, by its id (ov-1759).
  readonly repairs: Readonly<Record<string, Repairing>>
  /// The thread's calls and the landings opened to their detail, by row id: a
  /// row scrolled out of the DOM and back is as it was left.
  readonly opened: Readonly<Record<string, true>>
  /// Why this device only watches a terminal it wrote to, by the terminal's id, while another device writes there
  /// ("Viewer · Another client took over this terminal."). Its next message takes the terminal back (ov-2034).
  readonly viewing: Readonly<Record<string, string>>
}

export type ReplyMark = 'sending' | 'unsure'

export interface Refusal {
  readonly action: string
  readonly error: string
  /// The question an answer or an approval was for.
  readonly need?: string
  /// The runner's code and word for it, where it named them: what the core's sentences are looked up by.
  readonly code?: string
  readonly what?: string
}

export interface TopicState {
  /// `aside`: nobody reads it now, and a copy waits outside the state for when someone does (ov-2246).
  readonly status: 'opening' | 'live' | 'resyncing' | 'aside'
  readonly cursor: string | null
  /// Where older history starts, or null when it is all here.
  readonly more: string | null
  /// Part of it isn't read yet: what is missing from it may still be there.
  readonly partial?: boolean
}

export interface State {
  readonly server: ServerState
  readonly ui: UiState
  readonly topics: Readonly<Record<string, TopicState>>
}

export function initialState(): State {
  const server = {} as Record<Kind, Collection<unknown>>
  for (const kind of KINDS) server[kind] = { byId: new Map() }
  return {
    server: server as ServerState,
    ui: { active: {}, paneHome: null, sheet: false, paneHold: false, sidebarFolded: false, sidebarOver: false, refused: [], drafts: {}, replies: {}, replyMarks: {}, launches: {}, repairs: {}, opened: {}, viewing: {} },
    topics: {},
  }
}

/// `changes` applied to `server`. Without `force`, an entity with the held
/// one's `v` is the same entity and kept as the held object. Returns `server`
/// itself when nothing changed.
export function applyChanges(server: ServerState, changes: Changes, force = false): ServerState {
  let next: Record<string, Collection<{ id: string; v: number }>> | null = null
  for (const kind of Object.keys(changes) as Kind[]) {
    const change = changes[kind] as { put?: { id: string; v: number }[]; drop?: string[] } | undefined
    if (!change) continue
    const held = server[kind].byId as ReadonlyMap<string, { id: string; v: number }>
    let byId: Map<string, { id: string; v: number }> | null = null
    for (const entity of change.put ?? []) {
      const was = held.get(entity.id)
      if (was && !force && was.v === entity.v) continue
      byId ??= new Map(held)
      byId.set(entity.id, entity)
    }
    for (const id of change.drop ?? []) {
      if (!(byId ?? held).has(id)) continue
      byId ??= new Map(held)
      byId.delete(id)
    }
    if (!byId) continue
    next ??= { ...(server as unknown as Record<string, Collection<{ id: string; v: number }>>) }
    next[kind] = { byId }
  }
  return next ? (next as unknown as ServerState) : server
}

/// `changes` without the entities `skip` names (`kind:id`).
function without(changes: Changes, skip?: ReadonlySet<string>): Changes {
  if (!skip?.size) return changes
  const out: Record<string, { put?: unknown[]; drop?: string[] }> = {}
  for (const kind of Object.keys(changes) as Kind[]) {
    const change = changes[kind] as { put?: { id: string }[]; drop?: string[] } | undefined
    if (!change) continue
    out[kind] = {
      put: change.put?.filter(entity => !skip.has(`${kind}:${entity.id}`)),
      drop: change.drop?.filter(id => !skip.has(`${kind}:${id}`)),
    }
  }
  return out as Changes
}

interface Versioned { id: string; v: number }
type Change = { put?: Versioned[]; drop?: string[] }
type Owned = Map<Kind, Map<string, Versioned>>

interface Layer {
  readonly token: number
  readonly changes: Changes
}

export class Store {
  private truth: ServerState
  private layers: Layer[] = []
  private state: State
  private readonly listeners = new Set<() => void>()
  private batching = 0
  private dirty = false
  private nextToken = 1
  /// The entities each topic holds, as its board last said them: the next
  /// snapshot drops the ones it no longer has, and a drop by one topic leaves
  /// what another still holds.
  private readonly owned = new Map<string, Owned>()
  /// What the topics put aside held, and the topics of `owned` that were read from such a copy and no snapshot since.
  private readonly aside = new Map<string, Owned>()
  private readonly copied = new Set<string>()

  constructor(initial: State = initialState()) {
    this.state = initial
    this.truth = initial.server
  }

  readonly read = (): State => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /// Run `writes` with one notification at the end, however many there are.
  batch(writes: () => void): void {
    this.batching++
    try {
      writes()
    } finally {
      if (--this.batching === 0 && this.dirty) this.tell()
    }
  }

  /// The runner's changes, from a delta or a page.
  apply(changes: Changes, topic?: string): void {
    if (topic) this.own(topic, changes)
    const truth = applyChanges(this.truth, this.spared(changes))
    if (truth === this.truth) return
    this.truth = truth
    this.recompute()
  }

  /// An older page of a topic's history. The topic holds all of it, but only
  /// what isn't held already is taken: what is held was told later than the
  /// page was, so it stays. `skip` names what has moved since the page was
  /// asked (`kind:id`), so a removed one isn't brought back.
  page(topic: string, changes: Changes, skip?: ReadonlySet<string>): void {
    this.own(topic, changes, { skip, older: true })
    const added: Record<string, { put: { id: string }[]; drop?: string[] }> = {}
    for (const [kind, change] of Object.entries(changes) as [Kind, { put?: { id: string }[]; drop?: string[] }][]) {
      const held = this.truth[kind].byId
      added[kind] = { put: (change.put ?? []).filter(entity => !held.has(entity.id)), drop: change.drop }
    }
    const truth = applyChanges(this.truth, this.spared(without(added as Changes, skip)))
    if (truth === this.truth) return
    this.truth = truth
    this.recompute()
  }

  /// A topic's snapshot: its entities as they are now. Those the topic held
  /// before and no longer has are dropped, unless another topic holds them.
  /// `skip` as in `apply`.
  replace(topic: string, changes: Changes, skip?: ReadonlySet<string>): void {
    const before = this.owned.get(topic)
    this.copied.delete(topic)
    this.own(topic, changes, { skip, fresh: true })
    const after = this.owned.get(topic)!
    const drops: Record<string, Change> = {}
    for (const [kind, ids] of before ?? []) {
      const still = after.get(kind)
      drops[kind] = { drop: [...ids.keys()].filter(id => !still?.has(id)) }
    }
    this.tellCopies(drops as Changes)
    let truth = applyChanges(this.truth, this.spared(drops as Changes))
    truth = applyChanges(truth, this.spared(without(changes, skip)))
    if (truth === this.truth) return
    this.truth = truth
    this.recompute()
  }

  /// What `topic` holds, as the runner last said it, without what is only
  /// shown ahead of it: what the app keeps of a list between launches
  /// (ov-2207). Null for a topic that was never read. Of one put aside, its copy.
  held(topic: string): Changes | null {
    const copy = this.aside.get(topic)
    if (copy) return Object.fromEntries([...copy].map(([kind, ids]) => [kind, { put: [...ids.values()] }])) as Changes
    const owned = this.owned.get(topic)
    if (!owned) return null
    const out: Record<string, Change> = {}
    for (const [kind, ids] of owned) {
      const byId = this.truth[kind].byId as ReadonlyMap<string, Versioned>
      out[kind] = { put: [...ids.keys()].flatMap(id => byId.get(id) ?? []) }
    }
    return out as Changes
  }

  /// Nobody reads `topic` any more, and `changes` is what stays of it, out of the state until `reopen`.
  putAside(topic: string, changes: Changes, cursor: string | null): void {
    this.batch(() => {
      this.release(topic)
      this.aside.set(topic, new Map((Object.entries(changes) as [Kind, Change | undefined][]).map(([kind, change]) => [kind, new Map((change?.put ?? []).map(entity => [entity.id, entity]))])))
      this.topic(topic, { status: 'aside', cursor, more: null })
    })
  }

  /// `topic` is read again: its copy, if it has one, is shown until the runner's snapshot. What is held already was told
  /// by a topic that is open, so it stays as it is.
  reopen(topic: string): void {
    const copy = this.aside.get(topic)
    if (!copy) return
    this.aside.delete(topic)
    const added: Record<string, Change> = {}
    for (const [kind, ids] of copy) {
      const held = this.truth[kind].byId as ReadonlyMap<string, Versioned>
      added[kind] = { put: [...ids.values()].filter(({ id }) => !held.has(id)) }
      for (const id of ids.keys()) ids.set(id, held.get(id) ?? ids.get(id)!)
    }
    this.owned.set(topic, copy)
    this.copied.add(topic)
    this.truth = applyChanges(this.truth, added as Changes)
    this.recompute()
  }

  /// Forget a topic nobody reads any more, and the entities only it held.
  release(topic: string): void {
    const held = this.owned.get(topic)
    this.owned.delete(topic)
    this.aside.delete(topic)
    this.copied.delete(topic)
    const drops: Record<string, Change> = {}
    for (const [kind, ids] of held ?? []) drops[kind] = { drop: [...ids.keys()] }
    const { [topic]: _, ...topics } = this.state.topics
    this.truth = applyChanges(this.truth, this.spared(drops as Changes))
    this.state = { ...this.state, topics }
    this.recompute(true)
  }

  topic(key: string, change: Partial<TopicState>): void {
    const was = this.state.topics[key] ?? { status: 'opening', cursor: null, more: null }
    const next = { ...was, ...change }
    if (was.status === next.status && was.cursor === next.cursor && was.more === next.more && was.partial === next.partial && this.state.topics[key]) return
    this.state = { ...this.state, topics: { ...this.state.topics, [key]: next } }
    this.changed()
  }

  ui(change: Partial<UiState>): void {
    const was = this.state.ui
    if ((Object.keys(change) as (keyof UiState)[]).every(key => was[key] === change[key])) return
    this.state = { ...this.state, ui: { ...was, ...change } }
    this.changed()
  }

  /// Show `changes` now, ahead of the runner. Returns the token that
  /// settles or rolls back exactly this write.
  optimistic(changes: Changes): number {
    const token = this.nextToken++
    this.layers = [...this.layers, { token, changes }]
    this.recompute()
    return token
  }

  /// The runner took the write: its answer becomes the truth and the layer
  /// goes, in one notification.
  settle(token: number, truth: Changes | null): void {
    this.layers = this.layers.filter(layer => layer.token !== token)
    if (truth) {
      for (const held of [...this.owned.values(), ...this.aside.values()]) this.retell(held, truth)
      this.truth = applyChanges(this.truth, truth)
    }
    this.recompute()
  }

  /// The runner refused: the layer goes, and the screen shows the truth again.
  rollback(token: number, why?: Refusal): void {
    this.layers = this.layers.filter(layer => layer.token !== token)
    if (why) this.state = { ...this.state, ui: { ...this.state.ui, refused: [...this.state.ui.refused, why] } }
    this.recompute(true)
  }

  get pending(): number {
    return this.layers.length
  }

  private recompute(force = false): void {
    let server = this.truth
    for (const layer of this.layers) server = applyChanges(server, layer.changes, true)
    if (server === this.state.server && !force) return
    this.state = { ...this.state, server }
    this.changed()
  }

  /// What `topic` now holds. `fresh`: these are all it holds. `skip` names
  /// what its board has said more of since these were asked for, and `older`
  /// says the same of anything it has said at all: those stay as last said,
  /// and one it has dropped since is not held.
  private own(topic: string, changes: Changes, how: { fresh?: boolean; older?: boolean; skip?: ReadonlySet<string> } = {}): void {
    const scope = scopeOf(topic)
    const board = [...this.owned].filter(([key]) => scopeOf(key) === scope).map(([, held]) => held)
    const held: Owned = (!how.fresh && this.owned.get(topic)) || new Map()
    const told: Record<string, Change> = {}
    for (const [kind, change] of Object.entries(changes) as [Kind, Change | undefined][]) {
      if (!change) continue
      let ids = held.get(kind)
      if (!ids) held.set(kind, (ids = new Map()))
      const put: Versioned[] = []
      for (const entity of change.put ?? []) {
        const skipped = how.skip?.has(`${kind}:${entity.id}`)
        const last = skipped || how.older ? board.find(each => each.get(kind)?.has(entity.id))?.get(kind)?.get(entity.id) : undefined
        if (last) ids.set(entity.id, last)
        else if (!skipped) {
          ids.set(entity.id, entity)
          put.push(entity)
        }
      }
      told[kind] = { put, drop: change.drop?.filter(id => !how.skip?.has(`${kind}:${id}`)) }
    }
    this.owned.set(topic, held)
    // `held` has these entities as told already; of what it is told, only the drops are left to take.
    for (const each of board) if (each !== held) this.retell(each, told as Changes)
    this.tellCopies(told as Changes)
    for (const [kind, change] of Object.entries(told) as [Kind, Change][]) for (const id of change.drop ?? []) held.get(kind)?.delete(id)
  }

  /// What the runner said on an open topic, to every copy.
  private tellCopies(changes: Changes): void {
    for (const copy of this.aside.values()) this.retell(copy, changes)
    for (const topic of this.copied) this.retell(this.owned.get(topic)!, changes)
  }

  /// `held`'s entities as `changes` says them, and none it says is gone.
  private retell(held: Owned, changes: Changes): void {
    for (const [kind, change] of Object.entries(changes) as [Kind, Change | undefined][]) {
      const ids = held.get(kind)
      if (!ids || !change) continue
      for (const entity of change.put ?? []) if (ids.has(entity.id)) ids.set(entity.id, entity)
      for (const id of change.drop ?? []) ids.delete(id)
    }
  }

  /// `changes`, with each drop of an entity a topic still holds made into
  /// what that topic last said of it. Called once `owned` is up to date.
  private spared(changes: Changes): Changes {
    const out: Record<string, Change> = {}
    for (const [kind, change] of Object.entries(changes) as [Kind, Change | undefined][]) {
      if (!change) continue
      // Nothing dropped, nothing to spare: a snapshot's 1,500 tickets aren't copied for nothing.
      if (!change.drop?.length) {
        out[kind] = change
        continue
      }
      const put = [...(change.put ?? [])]
      const drop: string[] = []
      for (const id of change.drop ?? []) {
        const held = this.heldAs(kind, id)
        if (held) put.push(held)
        else drop.push(id)
      }
      out[kind] = { put, drop }
    }
    return out as Changes
  }

  /// What the topics that hold an entity say of it: as it is shown, if any
  /// of them says that.
  private heldAs(kind: Kind, id: string): Versioned | undefined {
    const shown = this.truth[kind].byId.get(id)
    let said: Versioned | undefined
    for (const held of this.owned.values()) {
      const entity = held.get(kind)?.get(id)
      if (entity && entity.v === shown?.v) return entity
      said = entity ?? said
    }
    return said
  }

  private changed(): void {
    if (this.batching) this.dirty = true
    else this.tell()
  }

  private tell(): void {
    this.dirty = false
    for (const listener of [...this.listeners]) listener()
  }
}
