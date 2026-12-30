/// The last lists, kept between launches (ov-2207): iOS often ends the app in
/// the background, and the next open drew a spinner until the phone had
/// reached the runner. Needs you, Home's agents and the Board's first tab are
/// written down as they are read, drawn at once on the next open (`restore`),
/// and replaced by the runner's own snapshot when it arrives. A row that didn't
/// change is the same entity (`v` is a hash of what it says), so nothing on it
/// is drawn again.
///
/// What is kept is vault.ts's to hold. No React Native here: the Node tests run
/// this as it is.

import type { Changes, Topic } from '@farcooler/glacier-core/protocol/messages'
import { keptCursor } from '@farcooler/glacier-core/select/kept'
import type { Store } from '@farcooler/glacier-core/store/store'

import type { Space } from '../runner/link'
import type { SourceStatus } from '../runner/source'

export interface KeptLists {
  v: 1
  /// The workspace on show, and every one the runner named: the Board and Home are of the first.
  workspace: string
  workspaces: readonly Space[]
  /// By topic key: its entities, and when the runner last vouched for them.
  topics: Record<string, { at: number; changes: Changes }>
}

export const writeKept = (lists: KeptLists): string => JSON.stringify(lists)

/// Null for anything this build didn't write.
export function readKept(text: string): KeptLists | null {
  try {
    const lists = JSON.parse(text) as KeptLists
    const ok = lists?.v === 1 && typeof lists.workspace === 'string' && Array.isArray(lists.workspaces)
      && Object.values(lists.topics).every(topic => typeof topic.at === 'number' && typeof topic.changes === 'object')
    return ok ? lists : null
  } catch {
    return null
  }
}

/// Puts the kept lists in a store that holds nothing, before any screen reads it.
export function restore(store: Store, lists: KeptLists): void {
  store.batch(() => {
    for (const [key, { at, changes }] of Object.entries(lists.topics)) {
      store.replace(key, changes)
      store.topic(key, { status: 'resyncing', cursor: keptCursor(at), more: null })
    }
  })
}

const keys = (workspace: string): string[] => ['needs', `agents:${workspace}`, `board:${workspace}`]

/// Reads every restored list again, whichever screen is on show: nothing is written while one is still the kept copy
/// (glacier.ts). A workspace the runner no longer names is let go, and `drop` takes its copy at once: the topics
/// themselves linger unread (sync.ts), and would hold every write until then. Returns the function that stops.
export function readAgain(want: (topic: Topic) => () => void, drop: (key: string) => void, lists: KeptLists, source: Pick<KeeperDeps['source'], 'status' | 'workspaces' | 'onStatus'>): () => void {
  const { workspace } = lists
  const topics: Topic[] = [{ kind: 'needs' }, { kind: 'agents', workspace }, { kind: 'board', workspace }]
  const held = topics.map(topic => ({ topic, unwant: want(topic) }))
  const check = (): void => {
    if (source.status.state !== 'live' || source.workspaces.some(each => each.id === workspace)) return
    for (const each of held) if (each.topic.kind !== 'needs') each.unwant()
    for (const key of keys(workspace)) if (key !== 'needs') drop(key)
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
    for (const key of keys(workspace)) {
      const changes = state.topics[key]?.status === 'live' ? store.held(key) : null
      if (changes) topics[key] = { at: now, changes }
    }
    // Another workspace's lists go: only the one on show is drawn at the next open.
    for (const key of Object.keys(topics)) if (!keys(workspace).includes(key)) delete topics[key]
    if (!Object.keys(topics).length) return
    const lists: KeptLists = { v: 1, workspace, workspaces: source.workspaces, topics }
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
