/// The terminal on a ticket's Terminal tab (ov-1757) or a terminal's own page
/// (ov-1760): one xterm, made when it opens and disposed when it closes, with
/// the runner's writer lease (`PaneView` and `TerminalWriter`).

import type { WebRunner } from 'fc-web'

import { writerFeed } from './runner-events'
import { PaneView, type TerminalRules } from './terminal'
import type { TicketPort } from './ticket-cards'
import { TerminalWriter } from './terminal-writer'
import type { WorkError } from './work-screen'

/// What the tab's bar says, told as it changes.
export interface TerminalTold {
  size(columns: number, rows: number): void
  /// What is typed here reaches the terminal: this browser may type, and the stream stands.
  typing(on: boolean): void
  /// Why the terminal can't be shown or typed in, or "" for nothing.
  note(words: string): void
}

export interface TicketTerminalDeps {
  /// The runner in front while its connection stands.
  current(): WebRunner | null
  failure(error: Pick<WorkError, 'message' | 'code' | 'what'>): string
  rules: TerminalRules
  tickets?: TicketPort
  /// Where the screen's scroll is kept between visits.
  store?: { load(): string; save(value: string): void }
  /// The stream ended and won't be asked for again, or this browser only watches (`reason`).
  ended?(): void
  viewing?(reason: string | null): void
}

/// A stream that stops while its agent still runs is attached again this many times, this far apart.
const TRIES = 3
const AGAIN_MS = 1000

export interface TicketTerminal {
  /// A new connection: attach again, keeping what is on screen until the runner's replay arrives.
  resume(): void
  disconnect(): void
  /// Tickets on Screen: list the tickets named on the screen.
  listTickets(): void
  dispose(): void
}

export function mountTicketTerminal(host: HTMLElement, terminal: string, deps: TicketTerminalDeps, told: TerminalTold): TicketTerminal {
  const screen = document.createElement('div')
  screen.className = 'workspace-screen'
  const content = document.createElement('div')
  content.className = 'workspace-screen-content'
  const inner = document.createElement('div')
  inner.className = 'terminal-host'
  content.append(inner)
  screen.append(content)
  host.append(screen)
  let gone = false
  let again = 0
  let failures = 0
  let since = 0
  let writable = false
  let stopped = false
  let stopFeed: (() => void) | null = null
  const pane = new PaneView(inner, deps.rules, (message, code, what) => told.note(deps.failure({ message, code, what })), true, deps.store, deps.tickets, told.size)
  const writer = new TerminalWriter(screen, terminal, input => {
    pane.setInput(input)
    writable = input === 'writable'
    tell()
  }, error => deps.failure(error as WorkError), runner => deps.current() === runner, reason => deps.viewing?.(reason))

  function tell(): void {
    told.typing(writable && !stopped)
  }
  // The stream is down and won't be asked for again: the lease may stand, but nothing typed arrives, so neither the
  // tab's bar nor the writer's own says who types until it is attached.
  function stop(on: boolean): void {
    stopped = on
    screen.toggleAttribute('data-stopped', on)
    tell()
  }

  async function attach(resuming: boolean): Promise<void> {
    const runner = deps.current()
    if (gone || !runner) return
    stopFeed?.()
    stopFeed = writerFeed(runner).listen(changed => { if (!changed || changed === terminal) writer.refresh() })
    writer.show(runner)
    try {
      await pane.attach(runner, terminal, ended, resuming)
      if (gone || deps.current() !== runner) return
      told.note('')
      stop(false)
      since = Date.now()
    } catch (error) {
      if (gone || deps.current() !== runner) return
      if (failures < TRIES) return later()
      stop(true)
      told.note(deps.failure(error as WorkError))
    }
  }
  function later(): void {
    failures++
    clearTimeout(again)
    again = window.setTimeout(() => void attach(pane.used), AGAIN_MS)
  }
  // The agent ending closes this tab's terminal (its row says it stopped); a stream that only broke is asked for again.
  function ended(): void {
    if (gone || !deps.current()) return
    // One that held a while starts the count again; one that ends as soon as it is attached uses it up.
    if (Date.now() - since > TRIES * AGAIN_MS) failures = 0
    if (failures < TRIES) later()
    else {
      stop(true)
      deps.ended?.()
    }
  }
  void attach(false)
  return {
    listTickets: () => pane.listTickets(),
    resume() {
      failures = 0
      clearTimeout(again)
      void attach(pane.used)
    },
    disconnect() {
      clearTimeout(again)
      stopFeed?.()
      stopFeed = null
      writer.show(null)
      pane.detach()
    },
    dispose() {
      gone = true
      clearTimeout(again)
      stopFeed?.()
      writer.show(null)
      pane.dispose()
      screen.remove()
    },
  }
}
