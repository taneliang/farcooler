/// A dead tunnel, and the way back (ov-772, plan-763 slice 9).
///
/// The wasm client gives a connection up after nine silent seconds
/// (`Liveness::TUNNEL`, crates/web/src/liveness.rs) and calls `onLost`. From
/// there this decides what the page does, with every browser call handed in so
/// a test runs it with a clock it moves by hand:
///
/// - **Reconnecting is shown at once.** The old connection is let go and the
///   page says so; nothing waits on the person to find out.
/// - **The tunnel is dialed straight away, the sign-in waits for a click.**
///   The dial needs no touch, so it runs while the notice is up. The SSH login
///   needs the passkey, and Safari prompts for a passkey only inside a click,
///   so the person selects Reconnect and touches once. With the tunnel already
///   up, that is one handshake and one touch, not a dial too.
/// - **A dialed tunnel goes stale.** One held for `PREDIAL_MAX_AGE_MS` is
///   dropped and dialed again at the click, since the runner closes a tunnel
///   whose SSH never starts.
/// - **It never hangs.** A refused or unanswered dial or login ends in a
///   `failed` state with the dial's own word, and Reconnect tries again.
/// - **A tab that comes back asks.** `recheck` (visibility, `pageshow`, the
///   browser's `online`) probes the runner right away rather than waiting out
///   the interval; a laptop that slept finds out soon after it wakes. Window
///   focus asks nothing (ov-1513): it fires on every switch back from another
///   app, with the tab never gone, and the watch already has the link.
/// - **It says why.** Each link that ends logs one line, with the cause and
///   how long nothing had arrived (`link.ending`'s words, ov-1513), and each
///   link that opens says why to the runner and logs it (`link.opening`,
///   ov-1623): the runner's log then lines a new link up with the one it
///   replaced.
/// - **It lets go out loud.** A page that goes away (`leave`) or opens a link
///   in another's place (`stop('replaced')`) tells the runner, so the old link
///   ends then, in the page's word, and not 30 s later as a silent
///   socket-close when ICE gives up on a page that stopped answering
///   (ov-1623).

import { afterMicrotasks } from './page-leave'

/// How long a tunnel dialed ahead of the click is kept.
export const PREDIAL_MAX_AGE_MS = 30_000

/// How long a link the page gave up on is left open, so that the wasm
/// client's last word to the runner (why it gave up) can leave. A connection
/// that closed by itself is let go at once.
export const GOODBYE_MS = 250

/// The one line a link's end is logged as. `cause` is the wasm client's word:
/// `probe-timeout`, `silence`, `socket-close` or `sign-out`; or the page's
/// own: `page-leave`, `replaced`.
export function endedLine(cause: string, idleMs: number): string {
  return `far cooler: link ended cause=${cause} idle_ms=${Math.round(idleMs)}` // platform copy: a browser console line, never on the page
}

/// Why a page opens a link: `farcooler_protocol::link_opening`'s words.
export type Opening = 'page-open' | 'page-reload' | 'page-back' | 'connect' | 'reconnect' | 'beside'

/// The one line a link's opening is logged as: why, and how the page's last
/// link on this reconnector ended (`-` for none).
export function openedLine(why: Opening, after: string): string {
  return `far cooler: link opened why=${why} after=${after || '-'}` // platform copy: a browser console line, never on the page
}

/// Why the page's first link opened, from how the page itself was loaded
/// (the Navigation Timing entry's `type`).
export function firstOpening(navigation: string | undefined): Opening {
  if (navigation === 'reload') return 'page-reload'
  if (navigation === 'back_forward') return 'page-back'
  return 'page-open'
}

/// Ask whether the link still answers when the page comes back: it is visible
/// again, it was restored from the back-forward cache, or the browser is
/// online. Not on window focus (see the top of this file).
export function recheckOnReturn(
  window: Pick<EventTarget, 'addEventListener'>,
  document: Pick<EventTarget, 'addEventListener'> & { visibilityState: string },
  recheck: () => void,
): void {
  window.addEventListener('pageshow', recheck)
  window.addEventListener('online', recheck)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') recheck()
  })
}

/// What the page is showing about the connection.
export type LinkView =
  | { kind: 'up' }
  /// Waiting for Reconnect. `tunnel` says whether the dial is already done.
  | { kind: 'reconnecting'; tunnel: 'dialing' | 'ready' | 'failed' }
  /// The click was made; the dial and the login are under way.
  | { kind: 'connecting' }
  /// Reconnect did not work. `word` is the stable failure word.
  | { kind: 'failed'; word: string }

/// The connected runner, as far as this needs it.
export interface Linked {
  check(): Promise<boolean>
  free(): void
  /// Tell the runner this is a sign-out, and answer how many milliseconds
  /// nothing had arrived.
  signing_out(): number
  /// Tell the runner why the page lets this link go (`page-leave`,
  /// `replaced`), and answer how many milliseconds nothing had arrived.
  ending(cause: string): number
  /// Tell the runner why the page opened this link, and how its last ended.
  opening(why: string, after: string): void
}

export interface Deps<R extends Linked, C> {
  /// Dial the tunnel. Rejects with an Error whose message is the dial word.
  dial(): Promise<C>
  /// Close a dialed tunnel, telling the runner `why` (`closed` when not said).
  discard(conn: C, why?: string): void
  /// SSH in over `conn`, signing with the passkey (a touch). `onLost` is
  /// passed to the wasm client, which calls it once if this connection dies,
  /// with why and how long nothing had arrived.
  connect(conn: C, onLost: (cause: string, idleMs: number) => void): Promise<R>
  /// The page's log: one line for each link that ends.
  log(line: string): void
  /// Put the pane the person was in back on `runner`.
  resume(runner: R): Promise<void>
  show(view: LinkView): void
  now(): number
}

export class Reconnector<R extends Linked, C> {
  private runner: R | null = null
  private activeTunnel: C | null = null
  /// Each connection has a number; a stale one's news is ignored.
  private generation = 0
  private stopped = false
  /// Runners whose connection was lost.
  private readonly gone = new WeakSet<object>()
  private view: LinkView = { kind: 'up' }
  private signedOut = false
  private ahead: { at: number; conn: Promise<C | null> } | null = null
  /// How the last link here ended, for the next one's `opening`.
  private lastEnded = ''
  /// The page went away (`leave`); coming back dials ahead again.
  private left = false

  constructor(private readonly deps: Deps<R, C>) {}

  /// Make the first connection (or a later one) and adopt it, telling the
  /// runner `why` it was opened.
  async open(conn: C, why: Opening = 'connect'): Promise<R> {
    if (this.stopped) throw new Error('closed')
    const generation = ++this.generation
    const runner = await this.deps.connect(conn, (cause, idleMs) => this.lost(generation, cause, idleMs))
    if (generation !== this.generation) {
      runner.free()
      throw new Error('closed')
    }
    this.runner = runner
    this.activeTunnel = conn
    this.left = false
    runner.opening(why, this.lastEnded)
    this.deps.log(openedLine(why, this.lastEnded))
    this.set({ kind: 'up' })
    return runner
  }

  /// Let the connection go for good. `cause`, when given, is the page's word
  /// to the runner for why (`replaced`: the page opened another in its
  /// place); it is said over the link, which is then given a moment to carry
  /// it before it closes.
  stop(cause?: 'replaced'): void {
    const runner = this.runner
    const saying = cause !== undefined && runner !== null && !this.gone.has(runner) && !this.signedOut
    if (saying) this.deps.log(endedLine(cause, runner.ending(cause)))
    this.stopped = true
    this.generation++
    this.dropAhead()
    this.release(saying ? GOODBYE_MS : 0, cause)
  }

  /// The page is going away (`pagehide`, kept in the back-forward cache or
  /// not). The runner is told, over the link, and
  /// the link is closed once that word has had the microtasks it needs to go
  /// out (page-leave.ts): the close is what reaches the runner from a link of
  /// any age, where the relay's `end` stops at its signaling session. A
  /// cached page that comes back dials ahead and shows Reconnect.
  leave(): void {
    if (this.stopped) return
    const ahead = this.ahead
    this.ahead = null
    void ahead?.conn.then(conn => conn && this.deps.discard(conn, 'page-leave'))
    const runner = this.runner
    if (!runner || this.gone.has(runner)) return
    this.generation++
    this.gone.add(runner)
    if (!this.signedOut) this.deps.log(endedLine('page-leave', runner.ending('page-leave')))
    this.lastEnded = 'page-leave'
    this.left = true
    const tunnel = this.activeTunnel
    this.runner = null
    this.activeTunnel = null
    if (tunnel !== null) afterMicrotasks(() => this.deps.discard(tunnel, 'page-leave'))
    this.set({ kind: 'reconnecting', tunnel: 'dialing' })
  }

  /// The person is signing out: say so in the page's log and the runner's.
  /// The connection is left for leaving the page to close, so the notice gets
  /// out, and its end after this is not a loss.
  signingOut(): void {
    if (!this.runner || this.signedOut) return
    this.signedOut = true
    this.deps.log(endedLine('sign-out', this.runner.signing_out()))
  }

  private release(goodbyeMs = 0, why?: string): void {
    const tunnel = this.activeTunnel
    this.runner = null
    this.activeTunnel = null
    if (tunnel !== null) {
      if (goodbyeMs > 0) setTimeout(() => this.deps.discard(tunnel, why), goodbyeMs)
      else this.deps.discard(tunnel, why)
    }
    // Views and pending calls may still hold the WASM wrapper. Its finalizer
    // frees it when those references go away.
  }

  get current(): R | null {
    return this.runner
  }

  /// The connection under `current`.
  get connection(): C | null {
    return this.activeTunnel
  }

  /// Whether the connection `runner` was on has been lost.
  hasLost(runner: object): boolean {
    return this.gone.has(runner)
  }

  /// Whether the page is showing a working connection.
  get up(): boolean {
    return this.view.kind === 'up'
  }

  private lost(generation: number, cause: string, idleMs: number): void {
    if (generation !== this.generation || this.signedOut) return
    this.generation++
    this.lastEnded = cause
    this.deps.log(endedLine(cause, idleMs))
    if (this.runner) this.gone.add(this.runner)
    this.release(cause === 'socket-close' ? 0 : GOODBYE_MS)
    this.dialAhead()
    this.set({ kind: 'reconnecting', tunnel: 'dialing' })
  }

  private dialAhead(): void {
    this.dropAhead()
    const at = this.deps.now()
    const connPromise = this.deps.dial().then(
      conn => {
        if (!this.stopped && this.ahead?.conn === connPromise && this.view.kind === 'reconnecting') this.set({ kind: 'reconnecting', tunnel: 'ready' })
        return conn
      },
      () => {
        if (!this.stopped && this.ahead?.conn === connPromise && this.view.kind === 'reconnecting') this.set({ kind: 'reconnecting', tunnel: 'failed' })
        return null
      },
    )
    this.ahead = { at, conn: connPromise }
  }

  private dropAhead(): void {
    const ahead = this.ahead
    this.ahead = null
    void ahead?.conn.then(conn => conn && this.deps.discard(conn))
  }

  /// The tab is visible again, restored, or the browser says it is online.
  async recheck(): Promise<void> {
    if (this.left && !this.stopped && this.view.kind === 'reconnecting' && !this.ahead) {
      this.left = false
      this.dialAhead()
      return
    }
    const runner = this.runner
    if (!runner || !this.up) return
    // A false answer has already told the wasm client, which calls `lost`.
    await runner.check().catch(() => {})
  }

  /// The Reconnect button. Must be called from the click itself.
  async reconnect(): Promise<void> {
    // The view is the guard: a second click lands on `connecting`.
    if (this.stopped || this.view.kind === 'up' || this.view.kind === 'connecting') return
    this.set({ kind: 'connecting' })
    try {
      const conn = await this.tunnel()
      let runner: R
      try {
        runner = await this.open(conn, 'reconnect')
      } catch (e) {
        // A tunnel the login never used must not be left dialed.
        this.deps.discard(conn)
        throw e
      }
      await this.deps.resume(runner)
    } catch (e) {
      if (!this.stopped && !this.runner) this.set({ kind: 'failed', word: (e as Error).message })
    }
  }

  /// The tunnel to sign in over: the one dialed ahead when it is fresh, else
  /// a new one.
  private async tunnel(): Promise<C> {
    const ahead = this.ahead
    this.ahead = null
    if (ahead && this.deps.now() - ahead.at <= PREDIAL_MAX_AGE_MS) {
      const conn = await ahead.conn
      if (conn) return conn
    } else if (ahead) {
      void ahead.conn.then(conn => conn && this.deps.discard(conn))
    }
    return await this.deps.dial()
  }

  private set(view: LinkView): void {
    this.view = view
    this.deps.show(view)
  }
}

/// When a resumed pane clears what it was showing: on the first byte of the
/// runner's replay, once, and never for a pane that was not resumed.
///
/// The replay a runner sends on attach carries the pane's history of its own
/// (crates/daemon/src/resync.rs), so the old scrollback is replaced by the
/// runner's rather than added to; clearing at the first byte, not at the click,
/// keeps the terminal on screen through the reconnect.
export class Replacement {
  constructor(private pending: boolean) {}

  /// True for the first byte of a resumed pane's replay, false after.
  first(): boolean {
    const now = this.pending
    this.pending = false
    return now
  }
}

/// What a pane does with each chunk the runner sends: nothing once the page
/// has moved on, the clear before a resumed pane's first chunk, and the write.
/// One function so the wiring terminal.ts relies on is the one tested.
export function paneOutput(
  replacement: Replacement,
  current: () => boolean,
  reset: () => void,
  write: (bytes: Uint8Array) => void,
): (bytes: Uint8Array) => void {
  return bytes => {
    if (!current()) return
    if (replacement.first()) reset()
    write(bytes)
  }
}
