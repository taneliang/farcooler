/// How old the running JavaScript is, and whether update checks still succeed
/// (N-9, ov-2050). Nothing signed says "there is no newer update", so a server
/// that answers "nothing new" forever looks like a working one. What the app
/// can show is the date of what it runs; what it can warn of is that no check
/// has succeeded for `STALE_DAYS`.
///
/// No React Native imports: the Node tests run it. screens/Updates.tsx has the
/// platform's half.

const DAY = 86_400_000
export const STALE_DAYS = 14
const KEY = 'checks'

/// Where the two times are kept. `get` answers null for nothing kept, and
/// throws when it can't say, which must not read as a first launch.
export interface Kept {
  get(key: string): string | null
  set(key: string, value: string): void
}

/// expo-updates' own account of its checks (`useUpdates`), as far as this reads
/// it. It stamps the time of a failed check too, so the time alone is no success.
export interface Seen {
  lastCheckForUpdateTimeSinceRestart?: Date
  checkError?: Error
  isUpdateAvailable: boolean
  isUpdatePending: boolean
}

/// `since`: when this app first looked. `checked`: the last check that succeeded, null for none yet.
export interface Checks { since: number; checked: number | null }

const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function parsed(text: string | null): Checks | null {
  try {
    const { since, checked } = JSON.parse(text ?? 'null') ?? {}
    return time(since) ? { since, checked: time(checked) ? checked : null } : null
  } catch {
    return null
  }
}

export class CheckLog {
  private now: Checks | null = null
  private listeners = new Set<() => void>()

  constructor(private readonly kept: Kept, private readonly clock: () => number = Date.now) {}

  /// Null until the store can be read.
  get checks(): Checks | null { return this.now }

  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /// Takes what expo-updates says now. A check succeeded when the server gave
  /// an answer that verified; one that found an update counts once that update
  /// is downloaded, so a server that offers updates and never delivers them
  /// doesn't pass for a working one.
  saw(seen: Seen): void {
    const now = this.clock()
    let next = this.now
    if (!next) {
      try { next = parsed(this.kept.get(KEY)) ?? { since: now, checked: null } } catch { return }
    }
    // A clock that ran ahead and was put right must not hold the warning off.
    next = { since: Math.min(next.since, now), checked: next.checked === null ? null : Math.min(next.checked, now) }
    const at = seen.lastCheckForUpdateTimeSinceRestart?.getTime()
    if (at !== undefined && !seen.checkError && (!seen.isUpdateAvailable || seen.isUpdatePending)) {
      next.checked = Math.max(next.checked ?? 0, time(at) ? Math.min(at, now) : now)
    }
    if (this.now && this.now.since === next.since && this.now.checked === next.checked) return
    this.now = next
    // Kept in memory if the store refuses; the next change tries again.
    try { this.kept.set(KEY, JSON.stringify(next)) } catch {}
    for (const listener of this.listeners) listener()
  }
}

/// What expo-updates says is running. `createdAt` is when an update was
/// exported, or when the build was made for the JavaScript inside it.
export interface Running { enabled: boolean; embedded: boolean; createdAt: Date | null }

export interface Said { running: string; checked: string; warning: string | null }

const longDate = (at: Date | number): string => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })

/// The lines "This device" shows.
export function saysUpdates(running: Running, checks: Checks | null, now = Date.now(), date: (at: Date | number) => string = longDate): Said {
  const from = running.createdAt ? `, from ${date(running.createdAt)}` : ''
  const what = `${running.embedded || !running.enabled ? 'Running the version built into the app' : 'Running a downloaded update'}${from}.`
  // A build that pins no certificate never checks (app.config.js), so a failing check is nothing to warn of.
  if (!running.enabled) return { running: what, checked: 'This build takes no updates. A new version is a new build.', warning: null }
  const checked = checks?.checked ? `Last successful update check: ${date(checks.checked)}.` : 'No update check has succeeded yet.'
  if (!checks || now - (checks.checked ?? checks.since) < STALE_DAYS * DAY) return { running: what, checked, warning: null }
  const since = checks.checked ? date(checks.checked) : `this app was first opened on ${date(checks.since)}`
  return {
    running: what,
    checked,
    warning: `No update check has succeeded since ${since}, so this app may be missing security fixes. Check your connection. If this message stays, install the newest build.`,
  }
}
