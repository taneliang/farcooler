/// What a notification on the lock screen is about, and when it has been dealt
/// with (ov-2075): the rules of services/web src/client/notice-withdraw.ts and
/// of the web worker's taps, for the iPhone app.
///
/// The notification extension opens what the runner sealed and leaves the app
/// only ids (modules/fc-device/notify/Notice.swift `data`): the runner as this
/// phone knows it, and each item's id, ticket, terminal and workspace.
///
/// - **What needs you** comes down once a read of that runner's Needs you
///   holds none of the items it names.
/// - **News** is on no list, so it comes down once what it opens is on show
///   here: a landing or a red main with the workspace's Board, a finished turn
///   with the chat.
/// - **A new key** on a runner (ov-2130) stays until the person takes it down.
/// - **A tap** is a link (docs/app-navigation.md) to the question, the ticket
///   that landed, the Board or the chat, in the workspace the notification is
///   about (ov-2113). A new key's opens Account on that key (ov-2206), which its
///   item names by a hash.
///
/// No React Native here: the Node tests run this.

import type { PushLink } from '@farcooler/glacier-core/protocol/push'
import type { Link, Place, Thing } from '@farcooler/glacier-core/select/navigation'

export interface Notice {
  kind: 'needs' | 'finished' | 'landed' | 'main_red' | 'resumed' | 'device_added' | 'session_key_added' | 'login' | 'approval'
  runner: string
  count: number
  items: { id: string; ticket?: string; terminal?: string; workspace?: string }[]
}

const KINDS: readonly string[] = ['needs', 'finished', 'landed', 'main_red', 'resumed', 'device_added', 'session_key_added', 'login', 'approval']
const text = (value: unknown): value is string => typeof value === 'string' && value !== ''

/// A notification's data as the extension wrote it, or null for anything else.
export function noticeOf(data: unknown): Notice | null {
  const { kind, runner, count, items } = (data ?? {}) as Record<string, unknown>
  if (!KINDS.includes(kind as string) || !text(runner) || !Number.isInteger(count) || !Array.isArray(items)) return null
  const named = items.filter(i => text(i?.id)).map(({ id, ticket, terminal, workspace }) => ({
    id, ...(text(ticket) ? { ticket } : {}), ...(text(terminal) ? { terminal } : {}), ...(text(workspace) ? { workspace } : {}),
  }))
  return named.length ? { kind: kind as Notice['kind'], runner, count: count as number, items: named } : null
}

/// Whether a read of `runner`'s Needs you that found `ids` shows `notice` is handled.
export const handled = (notice: Notice, runner: string, ids: ReadonlySet<string>): boolean =>
  notice.kind === 'needs' && notice.runner === runner && notice.items.every(item => !ids.has(item.id))

/// What is on show of `runner`'s.
export type Seen = { runner: string; board: string } | { runner: string; terminal: string }

/// Whether `notice` is news that `seen` shows was read.
export function read(notice: Notice, seen: Seen): boolean {
  if (notice.runner !== seen.runner) return false
  if ('terminal' in seen) return notice.kind === 'finished' && notice.items.every(item => item.terminal === seen.terminal)
  return (notice.kind === 'landed' || notice.kind === 'main_red') && notice.items.every(item => item.workspace === seen.board)
}

/// Where a tap goes: the thing, in the workspace it is about when the notification names one. Absent, the app stays on its
/// own. `key` is there for a new key's, whose list of devices shows it.
export interface Goes { link: Link; key?: NewKey }

/// The new key a notification is about, as runner/devices.ts `keyId` has it. Null: a runner from before it said, or a push this phone couldn't open.
export interface NewKey { key: string | null }
const KEY = /^[0-9a-f]{32}$/

/// The workspace a notice is about. What needs you may be from several, and then there is none; news opens a workspace's
/// own screen, so it is the first's.
function workspaceOf({ kind, count, items }: Notice): string | null {
  const workspace = items[0]?.workspace
  const one = kind !== 'needs' || (count === items.length && items.every(item => item.workspace === workspace))
  return (one && workspace) || null
}
/// What needs you, of several workspaces or of some it doesn't name: no list has them all, so Workspaces does. A notice from
/// a runner that names none is the list on show's, as it was.
const spread = (notice: Notice): boolean => workspaceOf(notice) === null && notice.items.some(({ workspace }) => workspace)
const list = (place: Place): Thing => ({ kind: 'list', place })
const CHAT: Thing = { kind: 'chat' }, ACCOUNT: Thing = { kind: 'account' }

/// `thread` is the push's own kind, all there is of one this phone couldn't open. Null: the app, as it stands.
export function goes(notice: Notice | null, thread: string | null): Goes | null {
  const to = (thing: Thing, workspace: string | null = null): Goes => ({ link: { workspace, thing } })
  if (!notice) return thread === 'needs_you' || thread === 'login' ? to(list('needs')) : thread === 'orchestrator_finished' ? to(CHAT)
    : thread === 'device_added' || thread === 'session_key_added' ? { ...to(ACCOUNT), key: { key: null } } : null
  const about = workspaceOf(notice), [first] = notice.items, alone = notice.count === 1
  switch (notice.kind) {
    case 'needs': return spread(notice) ? to({ kind: 'workspaces' }) : to(alone ? { kind: 'need', id: first!.id, ticket: first!.ticket ?? null } : list('needs'), about)
    case 'landed': return to(alone && first!.ticket ? { kind: 'ticket', id: first!.ticket } : list('board'), about)
    case 'main_red': return to(list('board'), about)
    case 'finished': return to(CHAT, about)
    case 'login': return to(list('needs'))
    case 'device_added': case 'session_key_added': return { ...to(ACCOUNT), key: { key: KEY.test(first!.id) ? first!.id : null } }
    case 'resumed': case 'approval': return null
  }
}

/// The notifications showing, as the phone's own list has them (native.ts).
export interface Shown {
  id: string
  notice: Notice
}
export interface Tray {
  shown(): Promise<Shown[]>
  dismiss(id: string): Promise<void>
  /// The app icon's number (ov-2210). 0 takes it off.
  badge(count: number): Promise<void>
}

/// Take down each of `shown` that `over` says is dealt with. Quiet when the phone can't say.
export async function withdraw(tray: Tray, over: (notice: Notice) => boolean, shown = tray.shown()): Promise<number> {
  try {
    const gone = (await shown).filter(({ notice }) => over(notice))
    await Promise.all(gone.map(({ id }) => tray.dismiss(id)))
    return gone.length
  } catch {
    return 0
  }
}

/// One item of a read of Needs you, as far as this goes.
export interface Found {
  id: string
  counted?: boolean
}

/// Told of each read of a runner's Needs you: `begin` before it is asked for, and what that returns with what it found.
export interface NeedsRead {
  begin(runner: string): (found: readonly Found[]) => void
}

/// Only what was showing before the read began is held to it: a list on its
/// way says nothing of an item that came after it.
export const needsRead = (tray: Tray): NeedsRead => ({
  begin(runner) {
    const before = tray.shown()
    // Awaited only if the read works.
    before.catch(() => {})
    return found => {
      // Counted as the Needs you tab counts (glacier-core `needCount`): a quiet note isn't.
      void tray.badge(found.filter(need => need.counted !== false).length).catch(() => {})
      const ids = new Set(found.map(need => need.id))
      void withdraw(tray, notice => handled(notice, runner, ids), before)
    }
  },
})

/// `link`, with each read of Needs you told to `reads`.
export function needsHeard(link: PushLink, runner: string, reads: NeedsRead): PushLink {
  return {
    ...link,
    async read(topic) {
      if (topic.kind !== 'needs') return await link.read(topic)
      const told = reads.begin(runner)
      const got = await link.read(topic)
      // A read that couldn't be made sense of has no list, which isn't an empty one.
      const { put } = got.changes.need ?? {}
      if (put) told(put)
      return got
    },
  }
}
