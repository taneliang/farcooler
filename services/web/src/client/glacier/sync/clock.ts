/// The page's one clock (ov-1784): a minute's beat for what moves with the
/// time and not with the runner, a row's age and where today starts. Nothing
/// is read on it. `mountGlacier` makes one and the screens reach it through
/// `GlacierContext`; its timer is here because this layer owns the timers.

const MINUTE = 60_000

/// The start of the viewer's day, which decides what "Landed today" holds.
export function startOfDay(now = new Date()): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

/// Beats only while something listens.
export class Clock {
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | null = null

  /// Call `listener` once a minute until the returned function is called.
  readonly onMinute = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.timer === null) {
      this.wind()
      globalThis.document?.addEventListener('visibilitychange', this.shown)
    }
    return () => {
      if (this.listeners.delete(listener) && !this.listeners.size) this.stop()
    }
  }

  /// Call `run` when the day turns, within a minute of local midnight (or of
  /// the computer waking after it).
  onNewDay(run: () => void): () => void {
    let day = startOfDay()
    return this.onMinute(() => {
      const now = startOfDay()
      if (now === day) return
      day = now
      run()
    })
  }

  /// Nothing more is told: the page is going.
  dispose(): void {
    this.listeners.clear()
    this.stop()
  }

  /// The next beat is set before this one is told, so a listener that fails
  /// doesn't stop the clock.
  private wind(): void {
    this.timer = setTimeout(() => {
      this.wind()
      this.tick()
    }, MINUTE)
  }

  private stop(): void {
    if (this.timer === null) return
    clearTimeout(this.timer)
    this.timer = null
    globalThis.document?.removeEventListener('visibilitychange', this.shown)
  }

  private tick(): void {
    for (const listener of [...this.listeners]) listener()
  }

  /// A hidden page's timers are slowed or stopped: catch up as it shows again.
  private readonly shown = (): void => {
    if (globalThis.document?.visibilityState === 'visible') this.tick()
  }
}
