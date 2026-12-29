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
///   with the orchestrator's pane.
/// - **A new key** on a runner (ov-2130) stays until the person takes it down.
/// - **A tap** opens Needs you on the item, the Board or the orchestrator, in
///   the workspace the notification is about (ov-2113). A new key's opens
///   Account on that key (ov-2206), which its item names by a hash.
///
/// No React Native here: the Node tests run this.

import type { PushLink } from '@farcooler/glacier-core/protocol/push'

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

/// Where a tap goes. `need` is the item to open; several are the list. `workspace` is the one it is about, when the
/// notification names one: absent, the app stays on its own.
export type Goes = ({ to: 'Needs'; need: string | null } | { to: 'Board' } | { to: 'orchestrator' }) & { workspace?: string }
  /// The app's first screen, which offers to renew a key (reminders.ts). It is about the runner, so it names none.
  | { to: 'Home'; workspace?: undefined }
  /// Its list of devices, on the new key.
  | ({ to: 'Account'; workspace?: undefined } & NewKey)

/// The new key a notification is about, as runner/devices.ts `keyId` has it. Null: a runner from before it said, or a push this phone couldn't open.
export interface NewKey { key: string | null }
const KEY = /^[0-9a-f]{32}$/

/// The workspace a notice is about. What needs you is one list over every workspace, so several from more than one name
/// none; news opens a workspace's own screen, so it is the first's.
function workspaceOf({ kind, count, items }: Notice): { workspace?: string } {
  const workspace = items[0]?.workspace
  const one = kind !== 'needs' || (count === items.length && items.every(item => item.workspace === workspace))
  return workspace && one ? { workspace } : {}
}

/// `thread` is the push's own kind, all there is of one this phone couldn't open. Null: the app, as it stands.
export function goes(notice: Notice | null, thread: string | null): Goes | null {
  if (!notice) return thread === 'needs_you' || thread === 'login' ? { to: 'Needs', need: null } : thread === 'orchestrator_finished' ? { to: 'orchestrator' }
    : thread === 'device_added' || thread === 'session_key_added' ? { to: 'Account', key: null } : null
  const about = workspaceOf(notice)
  switch (notice.kind) {
    case 'needs': return { to: 'Needs', need: notice.count === 1 ? notice.items[0]!.id : null, ...about }
    case 'landed': case 'main_red': return { to: 'Board', ...about }
    case 'finished': return { to: 'orchestrator', ...about }
    case 'login': return { to: 'Needs', need: null }
    case 'device_added': case 'session_key_added': return { to: 'Account', key: KEY.test(notice.items[0]!.id) ? notice.items[0]!.id : null }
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

/// Told of each read of a runner's Needs you: `begin` before it is asked for, and what that returns with the ids it found.
export interface NeedsRead {
  begin(runner: string): (ids: readonly string[]) => void
}

/// Only what was showing before the read began is held to it: a list on its
/// way says nothing of an item that came after it.
export const needsRead = (tray: Tray): NeedsRead => ({
  begin(runner) {
    const before = tray.shown()
    // Awaited only if the read works.
    before.catch(() => {})
    return ids => void withdraw(tray, notice => handled(notice, runner, new Set(ids)), before)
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
      if (put) told(put.map(need => need.id))
      return got
    },
  }
}
