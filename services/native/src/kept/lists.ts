/// The last lists, kept between launches (ov-2207): iOS often ends the app in
/// the background, and the next open drew a spinner until the phone had
/// reached the runner. Needs you, Workspaces' rows, and of the workspace on show
/// Home's agents, the Board's first tab and the newest of its chat are
/// written down as they are read, drawn at once on the next open (`restore`),
/// and replaced by the runner's own snapshot when it arrives. A row that didn't
/// change is the same entity (`v` is a hash of what it says), so nothing on it
/// is drawn again.
///
/// Of every other workspace its orchestrator and the newest of its chat are kept too (ov-2246), so that the first switch
/// to one shows words and no spinner. Those are put aside as they are restored: only what is on show holds the writes.
///
/// What is kept is vault.ts's to hold. No React Native here: the Node tests run
/// this as it is.

import { KINDS, type Changes, type Topic } from '@farcooler/glacier-core/protocol/messages'
import { keptCursor } from '@farcooler/glacier-core/select/kept'
import type { Store } from '@farcooler/glacier-core/store/store'

import type { Space } from '../runner/link'
import type { SourceStatus } from '../runner/source'

export interface KeptLists {
  /// 2 since `chats` is kept (ov-2246): a build from before has no such kind, and failed to open on one. It takes 2 for
  /// nothing kept. What it wrote itself, as 1, is read here.
  v: 1 | 2
  /// The workspace on show, and every one the runner named: the Board is of the first.
  workspace: string
  workspaces: readonly Space[]
  /// By topic key: its entities, and when the runner last vouched for them.
  topics: Record<string, { at: number; changes: Changes }>
}

export const writeKept = (lists: KeptLists): string => JSON.stringify(lists)

/// Null for anything but this build's and the version before.
export function readKept(text: string): KeptLists | null {
  try {
    const lists = JSON.parse(text) as KeptLists
    const ok = (lists?.v === 1 || lists?.v === 2) && typeof lists.workspace === 'string' && Array.isArray(lists.workspaces)
      && Object.values(lists.topics).every(topic => typeof topic.at === 'number' && typeof topic.changes === 'object')
    return ok ? lists : null
  } catch {
    return null
  }
}

/// How many rows of a chat stay in the store once another workspace shows, and how many of each are written down.
export const NEWEST = 100
const WRITTEN = 30

/// `held`, a thread, with its newest `most` rows alone.
export const newest = (held: Changes, most: number): Changes =>
  held.row?.put ? { ...held, row: { put: [...held.row.put].sort((a, b) => a.ord - b.ord).slice(-most) } } : held

/// A chat as it is written down: what a tool was given and said isn't there, and can be long. `v` is then no runner's, so
/// that the row it sends takes this one's place.
const brief = (held: Changes): Changes => {
  const { row, ...rest } = newest(held, WRITTEN)
  return { ...rest, ...(row && { row: { put: row.put?.map(({ detail, ...each }) => detail ? { ...each, v: -1 } : each) } }) } as Changes
}

/// Without the kinds that only a later build has.
const knownOf = (changes: Changes): Changes => Object.fromEntries(Object.entries(changes).filter(([kind]) => (KINDS as readonly string[]).includes(kind)))

/// Puts the kept lists in a store that holds nothing, before any screen reads it.
export function restore(store: Store, lists: KeptLists): void {
  const shown = new Set(keysOf(lists.workspace, lists.topics))
  store.batch(() => {
    for (const [key, { at, changes }] of Object.entries(lists.topics)) {
      store.putAside(key, knownOf(changes), keptCursor(at))
      if (!shown.has(key)) continue
      store.reopen(key)
      store.topic(key, { status: 'resyncing' })
    }
  })
}

const keys = (workspace: string): string[] => ['needs', 'chats', `agents:${workspace}`, `board:${workspace}`]
/// The terminal of `workspace`'s orchestrator, by its agents as they were kept.
const seatIn = (workspace: string, topics: KeptLists['topics']): string | null =>
  topics[`agents:${workspace}`]?.changes.agent?.put?.find(({ orchestrator }) => orchestrator)?.terminal ?? null
/// What is kept of the workspace on show, and what of any other.
const keysOf = (workspace: string, topics: KeptLists['topics']): string[] => [...keys(workspace), `thread:${seatIn(workspace, topics) ?? ''}`]
const others = (workspace: string, topics: KeptLists['topics']): string[] => [`agents:${workspace}`, `thread:${seatIn(workspace, topics) ?? ''}`]

/// Reads every restored list again, whichever screen is on show: nothing is written while one is still the kept copy
/// (glacier.ts). A workspace the runner no longer names is let go, and `drop` takes its copy at once: the topics
/// themselves linger unread (sync.ts), and would hold every write until then. Returns the function that stops.
export function readAgain(want: (topic: Topic) => () => void, drop: (key: string) => void, lists: KeptLists, source: Pick<KeeperDeps['source'], 'status' | 'workspaces' | 'onStatus'>): () => void {
  const { workspace } = lists
  const topics: Topic[] = [{ kind: 'needs' }, { kind: 'chats' }, { kind: 'agents', workspace }, { kind: 'board', workspace }]
  const held = topics.map(topic => ({ topic, unwant: want(topic) })), all = (topic: Topic): boolean => topic.kind === 'needs' || topic.kind === 'chats'
  const check = (): void => {
    if (source.status.state !== 'live' || source.workspaces.some(each => each.id === workspace)) return
    for (const each of held) if (!all(each.topic)) each.unwant()
    for (const key of keysOf(workspace, lists.topics)) if (key !== 'needs' && key !== 'chats') drop(key)
  }
  const unheard = source.onStatus(check)
  check()
  return () => {
    unheard()
    for (const each of held) each.unwant()
  }
}

/// How long after a change the lists are written: a burst is one write.
const WRITE_MS = 2000

export interface KeeperDeps {
  store: Store
  source: { readonly status: SourceStatus; readonly workspace: string | null; readonly workspaces: readonly Space[]; onStatus(listener: () => void): () => void }
  /// What was restored, which a topic nobody reads this time keeps.
  had: KeptLists | null
  write(text: string): void
  /// The runner will have nothing to do with this phone, or isn't the account's any more.
  forget(): void
  now(): number
  after(run: () => void, ms: number): () => void
}

/// The words after which the runner is no longer this phone's to read: what is kept of it goes.
const GONE = new Set(['not_enrolled', 'device_unlisted', 'signed_out', 'key_rejected'])

/// Writes the lists down as the runner tells them. Only while it is connected: a list read before a loss is the one
/// already written. `flush` writes now, as the app leaves the screen, and says they were right until then.
export function keeper(deps: KeeperDeps): { flush(): void; stop(): void } {
  const { store, source } = deps
  const topics: KeptLists['topics'] = { ...deps.had?.topics }
  let cancel: (() => void) | null = null
  let written = ''

  const save = (leaving: boolean): void => {
    cancel?.()
    cancel = null
    const { workspace, status } = source
    if (status.state !== 'live' || workspace === null) return
    const state = store.read()
    const now = deps.now()
    const take = (key: string, as = (held: Changes): Changes => held): void => {
      const status = state.topics[key]?.status, was = topics[key], changes = status === 'live' || (status === 'aside' && was) ? store.held(key) : null
      // A copy is as old as it was, without what has gone since.
      if (changes) topics[key] = { at: status === 'live' ? now : was.at, changes: as(changes) }
    }
    keys(workspace).forEach(key => take(key))
    // One left a moment ago is still read, and its last words are written with the rest. One left before has them written.
    const stays = new Set(keys(workspace))
    for (const { id } of [{ id: workspace }, ...source.workspaces]) {
      take(`agents:${id}`)
      take(`thread:${seatIn(id, topics) ?? ''}`, brief)
      others(id, topics).forEach(key => stays.add(key))
    }
    // The rest goes: another workspace's Board, and all of one that the runner no longer names.
    for (const key of Object.keys(topics)) if (!stays.has(key)) delete topics[key]
    if (!Object.keys(topics).length) return
    const lists: KeptLists = { v: 2, workspace, workspaces: source.workspaces, topics }
    const says = JSON.stringify(lists, (name, value) => name === 'at' ? undefined : value)
    if (says === written && !leaving) return
    written = says
    deps.write(writeKept(lists))
  }
  const soon = (): void => { cancel ??= deps.after(() => save(false), WRITE_MS) }

  const onStatus = (): void => {
    const { status } = source
    if (status.state !== 'stopped' || !GONE.has(status.why)) return soon()
    cancel?.()
    cancel = null
    for (const key of Object.keys(topics)) delete topics[key]
    written = ''
    deps.forget()
  }
  const unread = store.subscribe(soon)
  const unheard = source.onStatus(onStatus)
  return {
    flush: () => save(true),
    stop() {
      cancel?.()
      unread()
      unheard()
    },
  }
}
