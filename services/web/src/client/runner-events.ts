/// One feed of a connection's events for everyone in the page (ov-1764).
///
/// `WebRunner.subscribe` holds a single listener: a second caller replaces the
/// first, and `subscribe(undefined)` drops whoever is there. The plan tab and
/// the push transport both want the events, so each takes them from here, and
/// this is the only caller of `WebRunner.subscribe` for a connection.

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

/// Who may type in which terminal changed: `terminal`'s, or any when it says
/// none. `WebRunner.on_terminal_writer_change` holds one listener too, and the
/// Terminals page and a ticket's Terminal tab both show a writer (ov-1757).
export function writerFeed(runner: WriterSource): { listen(listener: (terminal: string | null) => void): () => void } {
  const host = runner as WriterSource & { [WRITERS]?: ReturnType<typeof writerFeed> }
  const kept = host[WRITERS]
  if (kept) return kept
  const listeners = new Set<(terminal: string | null) => void>()
  const feed = {
    listen(listener: (terminal: string | null) => void) {
      const entry = (terminal: string | null) => listener(terminal)
      if (listeners.size === 0) runner.on_terminal_writer_change(terminal => { for (const each of [...listeners]) each(terminal) })
      listeners.add(entry)
      return () => {
        if (listeners.delete(entry) && listeners.size === 0) runner.on_terminal_writer_change(undefined)
      }
    },
  }
  host[WRITERS] = feed
  return feed
}
