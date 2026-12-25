/// What a ticket's embedded pages (dom/GlacierTerminal, dom/GlacierChanges)
/// may ask of the runner (ov-2072). A page has no network (dom/lock.ts): it
/// asks the native side, which asks the session in the hidden component
/// (dom/GlacierCore). Each page gets only its own calls, and only for the
/// terminal or the ticket it was opened on: the native side writes those over
/// whatever the page said (`pagePort`). The one approval it may take is the one
/// the runner's review offers on that ticket (dom/page-sessions.ts).
///
/// Only type imports: the Node tests load this file as it is.

import type { CoreCall } from '../core/bridge'
import type { Felt } from '../glacier'

export type PageCall = Extract<CoreCall, `page${string}`>
export const TERMINAL_CALLS: readonly PageCall[] = ['pageTerminals', 'pageAttach', 'pageWrite', 'pageResize', 'pageDetach', 'pageWriter']
export const CHANGES_CALLS: readonly PageCall[] = ['pageReview', 'pageApprove']

/// What a call came to: its answer, or why not, in the core's words.
export type Said = { out: string } | { said: string }

/// What the runner tells a page unasked: a stream's bytes (base64; null when
/// it ended), and that who may type in a terminal moved (null: in any).
export type Heard = { kind: 'output'; stream: string; data: string | null } | { kind: 'writer'; terminal: string | null }

export interface PageRunner {
  /// The session the calls go to, null while there is none. A new one is a new connection.
  readonly link: number | null
  onLink(listener: () => void): () => void
  ask(call: PageCall, body: object): Promise<Said>
  listen(listener: (heard: Heard) => void): () => void
}

/// The pages' runner over the bridge. `events` hears what the component tells
/// a session's pages; `closed` is the core's sentence for a connection that went.
export function bridgedPages(deps: {
  call(call: PageCall, arg: string): Promise<string>
  events: Set<(link: number, heard: Heard) => void>
  link(): number | null
  onLink(listener: () => void): () => void
  closed: string
}): PageRunner {
  return {
    get link() { return deps.link() },
    onLink: deps.onLink,
    async ask(call, body) {
      const link = deps.link()
      if (link === null) return { said: deps.closed }
      try {
        return JSON.parse(await deps.call(call, JSON.stringify({ ...body, link }))) as Said
      } catch {
        // The component words what the runner refuses; this is the bridge itself, with nothing to say of its own.
        return { said: deps.closed }
      }
    },
    listen(listener) {
      const mine = (link: number, heard: Heard): void => { if (link === deps.link()) listener(heard) }
      deps.events.add(mine)
      return () => deps.events.delete(mine)
    },
  }
}

/// The same, with an approval felt as an answer to a question is (glacier.ts, ov-2095).
export const feltPages = (pages: PageRunner, feel: (what: Felt) => void): PageRunner => ({
  get link() { return pages.link },
  onLink: pages.onLink,
  listen: pages.listen,
  async ask(call, body) {
    if (call === 'pageApprove') feel('answered')
    const said = await pages.ask(call, body)
    if (call === 'pageApprove' && !('out' in said)) feel('refused')
    return said
  },
})

export interface PagePort {
  ask(call: string, body: string): Promise<Said>
  /// Hears its own streams and its own terminal's writer.
  listen(listener: (heard: Heard) => void): () => void
  /// The page is gone with its script, or is kept out of sight: what it held at the runner is let go for it, and
  /// nothing more it asks this way is taken. Shown again, it needs a new port.
  leave(): void
}

/// One page's way to the runner: its `calls`, about `about` alone. Its streams
/// are named after it, so no page can write to another's.
export function pagePort(runner: PageRunner, page: string, calls: readonly PageCall[], about: { terminal: string } | { workspace: string; ticket: string }): PagePort {
  const own = (stream: string): string => `${page}:${stream}`
  // A terminal's writer is held by the page, since two can show the one terminal.
  const from = 'terminal' in about ? { page: own(''), ...about } : about
  let left = false
  return {
    async ask(call, text) {
      if (!(calls as readonly string[]).includes(call)) throw new Error(`not this page's call: ${call}`)
      // By its name, which the page has the core's words for.
      if (left) return { said: 'closed' }
      const body = JSON.parse(text) as Record<string, unknown>
      return await runner.ask(call as PageCall, { ...body, ...('stream' in body ? { stream: own(String(body.stream)) } : {}), ...from })
    },
    listen: listener => runner.listen(heard => {
      if (heard.kind === 'writer') return void (('terminal' in about) && (heard.terminal === null || heard.terminal === about.terminal) && listener(heard))
      if (heard.stream.startsWith(own(''))) listener({ ...heard, stream: heard.stream.slice(own('').length) })
    }),
    leave() {
      left = true
      if ('terminal' in about) void runner.ask('pageLeave', from)
    },
  }
}
