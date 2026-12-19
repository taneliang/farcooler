/// One feed of a connection's events for everyone in the page (ov-1764).
///
/// `WebRunner.subscribe` holds a single listener: a second caller replaces the
/// first, and `subscribe(undefined)` drops whoever is there. So everyone who
/// wants the events takes them from here, and this is the only caller of `WebRunner.subscribe` for a connection.

export interface EventSource {
  subscribe(listener?: ((json: string) => void) | null): void
}

export interface EventFeed {
  /// Hear each event as JSON until the returned function is called.
  listen(listener: (json: string) => void): () => void
}

// The feed rides on the runner itself, so no module-level map holds it.
const FEED = Symbol('runner-event-feed')

export function eventFeed(runner: EventSource): EventFeed {
  const host = runner as EventSource & { [FEED]?: EventFeed }
  const kept = host[FEED]
  if (kept) return kept
  const listeners = new Set<(json: string) => void>()
  const feed: EventFeed = {
    listen(listener) {
      // A listener is its own entry even if the same function listens twice.
      const entry = (json: string) => listener(json)
      if (listeners.size === 0) {
        runner.subscribe(json => {
          for (const each of [...listeners]) each(json)
        })
      }
      listeners.add(entry)
      return () => {
        if (!listeners.delete(entry)) return
        if (listeners.size === 0) runner.subscribe(undefined)
      }
    },
  }
  host[FEED] = feed
  return feed
}

export interface WriterSource {
  on_terminal_writer_change(listener?: (terminal: string | null) => void): void
}

const WRITERS = Symbol('runner-writer-feed')

/// Hears that `terminal`'s writer moved, or any's when null. `ours` when this connection moved it.
type WriterHeard = (terminal: string | null, ours: boolean) => void

export interface WriterFeed {
  listen(listener: WriterHeard): () => void
  /// This connection moved `terminal`'s lease. The runner tells every device but that one, so whoever else in this
  /// page shows the terminal hears it here.
  moved(terminal: string): void
  /// Use `terminal`'s lease and watch until the returned function is called. The runner keeps one of each for the
  /// whole connection, so they are released only once nobody here still uses them (`held`).
  hold(terminal: string): () => void
  held(terminal: string): boolean
}

/// Who may type in which terminal changed. `WebRunner.on_terminal_writer_change`
/// holds one listener too, and the orchestrator's pane, a terminal's own page
/// and a ticket's Terminal tab all show a writer (ov-1757, ov-2034).
export function writerFeed(runner: WriterSource): WriterFeed {
  const host = runner as WriterSource & { [WRITERS]?: WriterFeed }
  const kept = host[WRITERS]
  if (kept) return kept
  const listeners = new Set<WriterHeard>()
  const holds = new Set<{ terminal: string }>()
  const feed: WriterFeed = {
    listen(listener) {
      const entry: WriterHeard = (terminal, ours) => listener(terminal, ours)
      if (listeners.size === 0) runner.on_terminal_writer_change(terminal => { for (const each of [...listeners]) each(terminal, false) })
      listeners.add(entry)
      return () => {
        if (listeners.delete(entry) && listeners.size === 0) runner.on_terminal_writer_change(undefined)
      }
    },
    moved(terminal) {
      for (const each of [...listeners]) each(terminal, true)
    },
    hold(terminal) {
      const held = { terminal }
      holds.add(held)
      return () => { holds.delete(held) }
    },
    held: terminal => [...holds].some(each => each.terminal === terminal),
  }
  host[WRITERS] = feed
  return feed
}
