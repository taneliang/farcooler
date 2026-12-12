/// What moves with the time and not with the runner (ov-1784): a row's age,
/// and where today starts. One timer for the page, a minute apart, running
/// only while something listens; nothing is read on it.

import { useSyncExternalStore } from 'react'

const MINUTE = 60_000
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null

const tick = (): void => {
  for (const listener of [...listeners]) listener()
}
/// A hidden page's timers are slowed or stopped: catch up as it shows again.
const shown = (): void => {
  if (globalThis.document?.visibilityState === 'visible') tick()
}

/// Call `listener` once a minute until the returned function is called.
export function onMinute(listener: () => void): () => void {
  listeners.add(listener)
  if (timer === null) {
    timer = setInterval(tick, MINUTE)
    globalThis.document?.addEventListener('visibilitychange', shown)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size || timer === null) return
    clearInterval(timer)
    timer = null
    globalThis.document?.removeEventListener('visibilitychange', shown)
  }
}

/// The start of the viewer's day, which decides what "Landed today" holds.
export function startOfDay(now = new Date()): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

/// Call `run` when the day turns, within a minute of local midnight (or of
/// the computer waking after it).
export function onNewDay(run: () => void): () => void {
  let day = startOfDay()
  return onMinute(() => {
    const now = startOfDay()
    if (now === day) return
    day = now
    run()
  })
}

/// `age(since)` as it is now. The caller renders again only when the words
/// change.
export function useAge(age: (ms: number) => string, since: number): string {
  const read = (): string => age(since)
  return useSyncExternalStore(onMinute, read, read)
}
