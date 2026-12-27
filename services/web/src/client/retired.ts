/// Host keys a runner has been moved off (ov-2156, reports/ov-1953 W-3).
///
/// A host key is rotated when it leaked, and whoever holds it can still answer
/// for it. The floor (pins.ts `PinFloor`) refuses an older pin, but it lives in
/// `localStorage`, which Sign Out clears. So the rotation itself is recorded
/// where it survives that: the old fingerprint goes into the pin statements the
/// passkey signs and into the sealed copy, and a restore refuses it, whatever
/// older statement or copy the relay hands back beside them.
///
/// What this can't cover: a relay that withholds every statement and copy made
/// since the rotation leaves a browser with nothing to tell it.

import type { Device, Granted } from './device'

/// Each retired fingerprint, and when this browser saw it replaced (ms). A pin
/// made after that is the runner's own join presenting the key again.
export type Retired = Record<string, number>

/// The most kept, newest first: a statement has a size limit (services/relay
/// `STATEMENT_MAX`).
export const RETIRED_MAX = 32

/// The key `Device.pinnedAt` notes a pin's time under.
export const pinKey = (id: string, hostKey: string) => `${id} ${hostKey}`

/// Whether a pin of `hostKey` made at `at` (0 when unknown) is of a retired key.
export function refused(retired: Retired | undefined, hostKey: string, at: number): boolean {
  return !!retired && Object.hasOwn(retired, hostKey) && at <= retired[hostKey]
}

/// Whether `value`, read from a statement or a copy, is a list of retired keys.
export function isRetired(value: unknown): value is Retired {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(at => typeof at === 'number' && Number.isFinite(at) && at >= 0)
}

/// Every name in `lists`, at the latest time any says.
export function latest(...lists: (Record<string, number> | undefined)[]): Map<string, number> {
  const all = new Map<string, number>()
  for (const list of lists) for (const [key, at] of Object.entries(list ?? {})) all.set(key, Math.max(at, all.get(key) ?? 0))
  return all
}

/// Every key any of `lists` retires, or undefined for none.
export function together(...lists: (Retired | undefined)[]): Retired | undefined {
  const all = latest(...lists)
  if (!all.size) return undefined
  return Object.fromEntries([...all].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, RETIRED_MAX))
}

/// `device`'s pin times with one for every runner it holds, for Add Again to
/// keep as it drops them: `taking` retires a replaced key only if it can still
/// see it. A runner from a sealed copy, or from before ov-1597, has none, and
/// gets 0 (unknown), so an old pin is not made to look new.
export function noted(device: Device): Record<string, number> {
  const pinnedAt = { ...device.pinnedAt }
  for (const r of device.runners ?? []) if (r.host_key) pinnedAt[pinKey(r.id, r.host_key)] ??= 0
  return pinnedAt
}

export interface Taken {
  runners: Granted[]
  pinnedAt: Record<string, number>
  retired?: Retired
  /// Granted, and not taken: their host key is retired.
  left: Granted[]
}

/// What `device` keeps once a confirmed reply's `granted` runners are merged in
/// at `now`. A runner whose host key changes retires the old one, whether the
/// runner is still listed or Add Again dropped it (which keeps the pin times,
/// so every other key kept for its id is the old one). A retired key
/// is taken back only from `own`, the runner's own join, whose code was matched
/// against its terminal: another device may still hold the key from before.
export function taking(device: Device, granted: Granted[], merge: (known: Granted[], added: Granted[]) => Granted[], now: number, own: boolean): Taken {
  const pinnedAt = { ...device.pinnedAt }
  const left: Granted[] = []
  const taken = granted.filter(r => {
    const key = pinKey(r.id, r.host_key)
    if (refused(device.retired, r.host_key, pinnedAt[key] ?? 0)) {
      if (!own) {
        left.push(r)
        return false
      }
      pinnedAt[key] = now
    }
    pinnedAt[key] ??= now
    return true
  })
  const replaced: Retired = {}
  for (const r of taken) {
    if (!r.host_key) continue
    const before = device.runners?.find(held => held.id === r.id)
    if (before?.host_key && before.host_key !== r.host_key) replaced[before.host_key] = now
    const mine = pinKey(r.id, '')
    for (const [key, at] of Object.entries(device.pinnedAt ?? {})) {
      const old = key.slice(mine.length)
      // One already retired keeps the time it was.
      if (key.startsWith(mine) && old !== r.host_key && !refused(device.retired, old, at)) replaced[old] = now
    }
  }
  return { runners: merge(device.runners ?? [], taken), pinnedAt, retired: together(device.retired, replaced), left }
}
