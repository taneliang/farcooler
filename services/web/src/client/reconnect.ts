/// A dead tunnel, and the way back (ov-772, plan-763 slice 9).
///
/// The wasm client gives a connection up after nine silent seconds
/// (`Liveness::TUNNEL`, crates/web/src/liveness.rs) and calls `onLost`. From
/// there this decides what the page does, with every browser call handed in so
/// a test runs it with a clock it moves by hand:
///
/// - **A network change moves the connection** (ov-1653). When ICE loses its
///   path (`disconnected`, `failed`), or the tab comes back to a connection
///   with none, the page restarts ICE on the live peer connection
///   (tunnel.ts's `restart`), holding the silence rule off meanwhile. The SSH
///   session and every terminal are kept as they are; the page says
///   "Reconnecting" and asks nothing. A tab that was away `ASLEEP_MS` or
///   more (a locked phone, a closed lid), or a browser that comes online
///   again, restarts at once too: by then the runner's ICE may have given
///   up, and the runner holds such a connection for a restart (crates/rtc's
///   door, `GRACE`). A restart refused for want of a path (no network yet, a
///   slow handover) is tried again for `RESTART_FOR_MS`.
/// - **A connection that can't be moved is made again, by itself.** When the
///   restart fails, or the link was lost some other way, the page dials and
///   signs in again with no click, a few times over `AUTO_FOR_MS`. The panes
///   come back as they were left (the runner replays each one's history).
/// - **Reconnect is asked for only when the page can't go on alone**: after
///   `AUTO_FOR_MS` of failed tries, or when signing in needs the passkey and
///   the browser prompts for one only inside a click (Safari). The notice
///   says which. The tunnel is dialed ahead of that click, so it costs one
///   handshake and one touch, not a dial too.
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

import { isLate, LATE_RETRIES } from './passkey-prompt'
import { afterMicrotasks } from './page-leave'
import { ENDED_LIMIT, keyEnded } from './session-key'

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
  return linkLine('ended', { cause, idle_ms: Math.round(idleMs) })
}

/// Every line the link is logged as: `far cooler: link <event> key=value…`.
function linkLine(event: string, fields: Record<string, string | number>): string {
  const pairs = Object.entries(fields).map(([key, value]) => ` ${key}=${value}`).join('')
  return `far cooler: link ${event}${pairs}` // platform copy: a browser console line, never on the page
}

/// Why a page opens a link: `farcooler_protocol::link_opening`'s words.
export type Opening = 'page-open' | 'page-reload' | 'page-back' | 'connect' | 'reconnect' | 'beside'

/// The one line a link's opening is logged as: why, and how the page's last
/// link on this reconnector ended (`-` for none).
export function openedLine(why: Opening, after: string): string {
  return linkLine('opened', { why, after: after || '-' })
}

/// Why the page's first link opened, from how the page itself was loaded
/// (the Navigation Timing entry's `type`).
export function firstOpening(navigation: string | undefined): Opening {
  if (navigation === 'reload') return 'page-reload'
  if (navigation === 'back_forward') return 'page-back'
  return 'page-open'
}

/// Whether the page came back to the runner of `scope`, rather than being
/// opened on it: `kept` is the scope its history entry holds. A reload can
/// lose that: Chromium reloads the old address with no state when a
/// `replaceState` that changes the address crosses the reload, as the one
/// that writes a runner's name does (ov-1888). Then the navigation's own word
/// decides.
export function cameBack(kept: unknown, scope: string, opening: Opening | null): boolean {
  return typeof kept === 'string' ? kept === scope : opening === 'page-reload'
}

/// How long a tab may be away before coming back moves the connection
/// rather than asks it (ov-1653). The runner's ICE says `disconnected` after
/// 5 s without the page and gives up at 30 s; a page frozen for less still has
/// its path, and is only asked.
export const ASLEEP_MS = 20_000

/// Ask whether the link still answers when the page comes back: it is visible
/// again, it was restored from the back-forward cache, or the browser is
/// online. Not on window focus (see the top of this file). `moved` says the
/// page may be on another network or was frozen long enough for the runner's
/// ICE to give up: back online, restored from the cache, or visible after
/// `ASLEEP_MS` hidden.
export function recheckOnReturn(
  window: Pick<EventTarget, 'addEventListener'>,
  document: Pick<EventTarget, 'addEventListener'> & { visibilityState: string },
  recheck: (moved: boolean) => void,
  now: () => number = Date.now,
): void {
  let hiddenAt: number | null = null
  window.addEventListener('pageshow', e => recheck((e as PageTransitionEvent).persisted === true))
  window.addEventListener('online', () => recheck(true))
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return void (hiddenAt ??= now())
    const away = hiddenAt === null ? 0 : now() - hiddenAt
    hiddenAt = null
    recheck(away >= ASLEEP_MS)
  })
}

/// How long the page goes on reconnecting by itself before it offers
/// Reconnect (ov-1653).
export const AUTO_FOR_MS = 60_000

/// How long a restarted connection has to carry anything from the runner
/// before it is given up: the wasm client probes a quiet link every 3 s, so
/// this is two probes and a slow runner's answer to one (ov-1513's busy
/// runner answers 5 s late).
export const HEARD_WAIT_MS = 8_000
/// How often a restarted connection is looked at for that.
const HEARD_LOOK_MS = 250

/// How long a restart refused for want of a path is tried again before the
/// page makes a fresh connection (ov-1653): a phone between Wi-Fi and 5G, or
/// just unlocked, may have no network for a while, and a fresh connection on
/// Safari needs a click for its passkey.
export const RESTART_FOR_MS = 45_000
/// The waits between those tries.
export const RESTART_GAPS_MS = [1_000, 2_000, 4_000, 8_000]
/// Restart words that mean the connection itself is gone, so no restart can
/// move it: the runner no longer holds it, or it was closed here. A path that
/// connects but carries nothing (`silence`) is one too: its SSH is gone.
const UNMOVABLE = new Set(['no_session', 'closed', 'silence'])

/// The waits between tries at a fresh connection: the first at once, then
/// spread out, so a network that takes a while to come up is caught without
/// asking the relay in a loop.
export const RETRY_GAPS_MS = [0, 2_000, 5_000, 10_000, 15_000]

/// Failure words no try by itself can mend: the runner refused this browser,
/// or its key changed, or (`core_offline`) the `farcooler web` run that
/// served this page is gone: a new run serves on a port of its own, so this
/// page's never comes back (local.ts). Reconnect is offered at once, with the
/// word.
const FINAL = new Set(['host_key_changed', 'host_key_unknown', 'key_rejected', 'not_enrolled', 'signed_out', 'device_unlisted', 'core_offline'])

/// The one line a restart's outcome is logged as: how long it took and, when
/// it failed, why.
export function restartLine(ms: number, word: string | null): string {
  const took = Math.round(ms)
  return word === null ? linkLine('restarted', { ms: took }) : linkLine('restart-failed', { word, ms: took })
}

/// What stopped the page reconnecting by itself (crates/client `Stuck`).
export type Stuck = { why: 'passkey' } | { why: 'gave_up'; seconds: number }

/// What the page is showing about the connection.
export type LinkView =
  | { kind: 'up' }
  /// ICE is being restarted under the live connection (ov-1653).
  | { kind: 'resuming' }
  /// A new connection is being made by itself (ov-1653).
  | { kind: 'retrying' }
  /// Waiting for Reconnect. `tunnel` says whether the dial is already done,
  /// `stuck` why the page didn't reconnect by itself.
  | { kind: 'reconnecting'; tunnel: 'dialing' | 'ready' | 'failed'; stuck?: Stuck }
  /// The click was made; the dial and the login are under way.
  | { kind: 'connecting' }
  /// Reconnect did not work. `word` is the stable failure word.
  | { kind: 'failed'; word: string }

/// The connected runner, as far as this needs it.
export interface Linked {
  check(): Promise<boolean>
  /// Hold the silence rule off while ICE restarts, or let it go (ov-1653).
  hold(on: boolean): void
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
  /// with why and how long nothing had arrived. `automatic`: no click is
  /// behind this sign-in, so a passkey the browser won't prompt for without
  /// one fails as `passkey_declined` rather than asking.
  connect(conn: C, onLost: (cause: string, idleMs: number) => void, automatic: boolean): Promise<R>
  /// Move `conn` to the network the device is on now (tunnel.ts's
  /// `restart`). Rejects with a word.
  restart(conn: C): Promise<void>
  /// Call `trouble` whenever ICE loses its path under `conn`.
  watch(conn: C, trouble: () => void): void
  /// Whether ICE has a path under `conn` right now.
  connected(conn: C): boolean
  /// Milliseconds since anything arrived over `conn`.
  quiet(conn: C): number
  /// Resolve after `ms`.
  wait(ms: number): Promise<void>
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
  /// The page went away (`leave`); coming back reconnects by itself.
  private left = false
  /// An ICE restart under way.
  private resuming = false
  /// Until when restarts refused for want of a path are tried again; a page
  /// that comes back (`recheck` with `moved`) moves it on.
  private restartUntil = 0
  /// Ends the wait before the next restart early.
  private nudge: (() => void) | null = null
  /// Each run of tries by itself has a number; a click or a stop ends one.
  private tries = 0

  constructor(private readonly deps: Deps<R, C>) {}

  /// Make the first connection (or a later one) and adopt it, telling the
  /// runner `why` it was opened.
  async open(conn: C, why: Opening = 'connect', automatic = false): Promise<R> {
    if (this.stopped) throw new Error('closed')
    const generation = ++this.generation
    const runner = await this.deps.connect(conn, (cause, idleMs) => this.lost(generation, cause, idleMs), automatic)
    if (generation !== this.generation) {
      runner.free()
      throw new Error('closed')
    }
    this.runner = runner
    this.activeTunnel = conn
    this.left = false
    this.deps.watch(conn, () => void this.resume(generation))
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
    this.tries++
    this.dropAhead()
    this.release(saying ? GOODBYE_MS : 0, cause)
  }

  /// The page is going away (`pagehide`, kept in the back-forward cache or
  /// not). The runner is told, over the link, and
  /// the link is closed once that word has had the microtasks it needs to go
  /// out (page-leave.ts): the close is what reaches the runner from a link of
  /// any age, where the relay's `end` stops at its signaling session. A
  /// cached page that comes back reconnects by itself.
  leave(): void {
    if (this.stopped) return
    this.tries++
    const ahead = this.ahead
    this.ahead = null
    void ahead?.conn.then(conn => conn && this.deps.discard(conn, 'page-leave'))
    const runner = this.runner
    // Tries under way end with the page; coming back starts them again.
    if (!runner && this.view.kind === 'retrying') this.left = true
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
    // Nothing is asked of the person: the page comes back by itself (`recheck`).
    this.set({ kind: 'retrying' })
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

  /// ICE lost its path under connection `generation`, or the tab came back
  /// to one with none: restart ICE on it (ov-1653), with the silence rule
  /// held off, then ask the runner itself. The SSH session is the same one
  /// throughout, so a pane notices nothing. A restart refused for want of a
  /// path is tried again, spread out, for `RESTART_FOR_MS`. One that can't
  /// work, or runs out of time, ends the link, and a fresh one is made by
  /// itself.
  private async resume(generation: number): Promise<void> {
    const runner = this.runner
    const conn = this.activeTunnel
    if (generation !== this.generation || this.resuming || this.stopped || this.signedOut || !runner || !conn) return
    this.resuming = true
    const at = this.deps.now()
    this.restartUntil = at + RESTART_FOR_MS
    runner.hold(true)
    this.set({ kind: 'resuming' })
    let word: string | null = null
    for (let n = 0; ; n++) {
      word = null
      try {
        await this.deps.restart(conn)
      } catch (e) {
        word = (e as Error).message
      }
      if (generation !== this.generation) return void (this.resuming = false)
      if (word === null && !(await this.heard(generation, conn))) word = 'silence'
      if (generation !== this.generation) return void (this.resuming = false)
      if (word === null || UNMOVABLE.has(word) || FINAL.has(word) || this.deps.now() >= this.restartUntil) break
      this.deps.log(restartLine(this.deps.now() - at, word))
      const gap = RESTART_GAPS_MS[Math.min(n, RESTART_GAPS_MS.length - 1)]!
      await new Promise<void>(go => {
        this.nudge = go
        void this.deps.wait(gap).then(go)
      })
      this.nudge = null
      if (generation !== this.generation) return void (this.resuming = false)
    }
    this.resuming = false
    runner.hold(false)
    this.deps.log(restartLine(this.deps.now() - at, word))
    if (generation !== this.generation) return
    if (word === null) return this.set({ kind: 'up' })
    this.lost(generation, 'restart-failed', runner.ending('restart-failed'))
  }

  /// Whether anything arrives over `conn` within `HEARD_WAIT_MS` of now: the
  /// wasm client's probes, still sent while held, or their answers. Not
  /// `check`, which ends the link itself on a runner slower than its
  /// allowance. The wait is counted in looks, not read off the clock: a page
  /// frozen while it waits (the phone locked again) comes back to a clock
  /// that jumped, and is still owed its looks.
  private async heard(generation: number, conn: C): Promise<boolean> {
    const back = this.deps.now()
    for (let looked = 0; generation === this.generation; looked += HEARD_LOOK_MS) {
      if (this.deps.quiet(conn) <= this.deps.now() - back) return true
      if (looked >= HEARD_WAIT_MS) return false
      await this.deps.wait(HEARD_LOOK_MS)
    }
    return false
  }

  private lost(generation: number, cause: string, idleMs: number): void {
    if (generation !== this.generation || this.signedOut) return
    this.generation++
    this.lastEnded = cause
    this.deps.log(endedLine(cause, idleMs))
    if (this.runner) this.gone.add(this.runner)
    this.release(cause === 'socket-close' || cause === 'restart-failed' ? 0 : GOODBYE_MS)
    void this.retry()
  }

  /// Make a new connection by itself (ov-1653): a try at once, then more
  /// over `AUTO_FOR_MS`, each signing in with no click. Stops at the first
  /// that works, at a word no retry can mend, when the passkey wants a
  /// click, or after `AUTO_FOR_MS`; then Reconnect is offered, with why.
  private async retry(): Promise<void> {
    if (this.stopped) return
    const run = ++this.tries
    const started = this.deps.now()
    const mine = () => !this.stopped && run === this.tries && !this.runner
    this.set({ kind: 'retrying' })
    this.dialAhead()
    for (let n = 0; ; n++) {
      if (!mine()) return
      const failure = await this.attempt(true)
      if (failure === null || !mine()) return
      const word = failure.message
      const seconds = Math.round((this.deps.now() - started) / 1000)
      if (word === 'passkey_declined') return this.offer({ why: 'passkey' })
      if (FINAL.has(word)) return this.set({ kind: 'failed', word })
      if (this.deps.now() - started >= AUTO_FOR_MS) return this.offer({ why: 'gave_up', seconds })
      this.dialAhead()
      await this.deps.wait(RETRY_GAPS_MS[Math.min(n + 1, RETRY_GAPS_MS.length - 1)]!)
    }
  }

  /// Ask for Reconnect, saying why, with a tunnel dialed ahead of the click.
  private offer(stuck: Stuck): void {
    this.set({ kind: 'reconnecting', tunnel: 'dialing', stuck })
    this.dialAhead()
  }

  /// One try at a new connection, on the tunnel dialed ahead when it is
  /// fresh. Null when it is up, else the failure, whose message is its word.
  private async attempt(automatic: boolean): Promise<Error | null> {
    try {
      const conn = await this.tunnel()
      let runner: R
      try {
        runner = await this.open(conn, 'reconnect', automatic)
      } catch (e) {
        // A tunnel the login never used must not be left dialed.
        this.deps.discard(conn)
        throw e
      }
      await this.deps.resume(runner)
      return null
    } catch (e) {
      return e as Error
    }
  }

  private dialAhead(): void {
    this.dropAhead()
    const at = this.deps.now()
    const connPromise = this.deps.dial().then(
      conn => {
        if (!this.stopped && this.ahead?.conn === connPromise && this.view.kind === 'reconnecting') this.set({ ...this.view, tunnel: 'ready' })
        return conn
      },
      () => {
        if (!this.stopped && this.ahead?.conn === connPromise && this.view.kind === 'reconnecting') this.set({ ...this.view, tunnel: 'failed' })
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
  /// `moved`: the page may be on another network, or was away long enough
  /// for the runner's ICE to give up (`recheckOnReturn`), so the connection
  /// is moved at once rather than asked.
  async recheck(moved = false): Promise<void> {
    if (this.stopped) return
    // Back while restarts wait for a path: the network may be back too, so
    // try now, and give the tries their whole time again from here.
    if (this.resuming && moved) {
      this.restartUntil = this.deps.now() + RESTART_FOR_MS
      return void this.nudge?.()
    }
    const view = this.view
    // Back from leaving, or from tries that gave up: try again by itself.
    // Tries that stopped for the passkey would only stop there again.
    if (!this.runner && (this.left || (view.kind === 'reconnecting' && view.stuck?.why === 'gave_up'))) {
      this.left = false
      return void this.retry()
    }
    const runner = this.runner
    const conn = this.activeTunnel
    if (!runner || !conn || !this.up) return
    // No path under the connection, or one that can't be trusted to still
    // be there: move it rather than wait to be told.
    if (moved || !this.deps.connected(conn)) return void this.resume(this.generation)
    // A false answer has already told the wasm client, which calls `lost`.
    await runner.check().catch(() => {})
  }

  /// The Reconnect button. Must be called from the click itself.
  async reconnect(): Promise<void> {
    // The view is the guard: a second click lands on `connecting`.
    if (this.stopped || this.view.kind === 'up' || this.view.kind === 'connecting' || this.view.kind === 'resuming') return
    this.tries++
    this.set({ kind: 'connecting' })
    const waiting = () => !this.stopped && !this.runner
    let failure = await this.attempt(false)
    // The runner stopped waiting before the passkey answered, or ended a login
    // the session key signed: ask for the passkey again. `retry` needs no such
    // rule, since it tries again whatever ended the last.
    for (let late = 0, ended = 0; failure && waiting() && (isLate(failure) ? late++ < LATE_RETRIES : keyEnded(failure) && ended++ < ENDED_LIMIT);) failure = await this.attempt(false)
    if (failure && waiting()) this.set({ kind: 'failed', word: failure.message })
  }

  /// The tunnel to sign in over: the one dialed ahead when it is fresh, else
  /// a new one.
  private async tunnel(): Promise<C> {
    const ahead = this.ahead
    this.ahead = null
    if (ahead && this.deps.now() - ahead.at <= PREDIAL_MAX_AGE_MS) {
      const conn = await ahead.conn
      // The runner's sshd may have stopped waiting for its login already.
      if (conn && this.deps.connected(conn)) return conn
      if (conn) this.deps.discard(conn)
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
