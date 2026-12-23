/// The two doors (ov-1907): a runner is added once, and a runner lets a browser
/// in. This is which door a tab is standing at, so a reload stays there, and
/// whether the command that answered ran on the runner chosen.

import { grantKeyOf } from './runner-dial'

/// The runner "Let This Browser Into" is about.
export interface Target {
  name: string
  /// The relay's key for the grant that names it (ov-1719), when it has one.
  grantKey?: string | null
  /// The id of a grant this browser holds for it and can't dial.
  grantId?: string | null
  /// An admin's invitation to someone else's runner (ov-1588), and by whom.
  invited?: { by: string | null }
}

export type Door = { at: 'runners' } | { at: 'new' } | { at: 'device' } | { at: 'let-in'; target: Target }

const KEY = 'fc-door'

/// Only in this tab's storage, which never outlives it.
export function saveDoor(door: Door): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(door))
  } catch {}
}

export function loadDoor(): Door | null {
  try {
    const door = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Door | null
    if (door?.at === 'let-in') return typeof door.target?.name === 'string' ? door : null
    return door?.at === 'runners' || door?.at === 'new' || door?.at === 'device' ? door : null
  } catch {
    return null
  }
}

export function clearDoor(): void {
  try {
    sessionStorage.removeItem(KEY)
  } catch {}
}

/// From another page, /connect: go to Let This Browser Into `runner`.
export function openDoor(target: Target): void {
  saveDoor({ at: 'let-in', target })
  location.assign('/')
}

/// Whether the runner a reply names, `ran`, is `target`. The grant key says it
/// for certain; a runner with none yet is matched by its name.
export async function isTarget(ran: { id: string; label: string }, target: Target): Promise<boolean> {
  if (target.grantId === ran.id) return true
  if (target.grantKey) return (await grantKeyOf(ran.id)) === target.grantKey
  return ran.label.trim().toLowerCase() === target.name.trim().toLowerCase()
}

const DAY_MS = 24 * 60 * 60 * 1000

/// Whether any of `runners` was heard from in the last day. With none, the
/// account has nothing likely to answer, so adding a runner is the way on
/// (ov-2036).
export const anyHeardToday = (runners: { lastSeenAt: number | null }[], now: number) =>
  runners.some(r => r.lastSeenAt !== null && now - r.lastSeenAt < DAY_MS)
