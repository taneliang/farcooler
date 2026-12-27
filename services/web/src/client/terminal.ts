/// One pane: xterm.js showing a runner terminal's bytes, and sending what is
/// typed back through the runner's control session.
///
/// The canvas renderer is loaded BEFORE the terminal opens, so xterm never
/// builds its DOM renderer: that renderer writes `<style>` elements and
/// `style` attributes, which this page's CSP (`style-src 'self'`) refuses.
/// Scrollback is xterm's own buffer.

import { CanvasAddon } from '@xterm/addon-canvas'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import type { WebPane, WebRunner } from 'fc-web'
import type { WriterInput } from './terminal-writer'

import { Claim, SizeLease } from './lease'
import { TicketCards, type TicketPort } from './ticket-cards'
import { paneOutput, Replacement } from './reconnect'

const SCROLLBACK = 5000

/// The core's decisions on what is typed (crates/client terminal_input.rs), by fc-web's own shapes. Handed in: the app's
/// embedded terminal (services/native, ov-2072) runs in a page without the wasm, and has them as a table.
export interface TerminalRules {
  inputChange(previous: WriterInput, next: WriterInput, buffered: boolean): string
  keyAction(input: WriterInput, attaching: boolean, bufferedBytes: number, keyBytes: number): 'ignore' | 'buffer' | 'still_attaching' | 'write'
}

/// Whether someone is using what has the focus: an open dialog or menu, or a field. A dialog on its way out
/// (`data-closed`) isn't in use, though the focus is still in it: a command chosen there may have opened the terminal.
function holdsFocus(at: Element): boolean {
  const layer = at.closest(['dialog', '[role="dialog"]', '[role="alertdialog"]', '[role="menu"]'].join(','))
  if (layer) return !layer.hasAttribute('data-closed')
  return at.matches(['input', 'textarea', 'select', '[contenteditable=""]', '[contenteditable="true"]'].join(','))
}

export class PaneView {
  private readonly term: Terminal
  private readonly fit = new FitAddon()
  private pane: WebPane | null = null
  /// What was typed while a pane is still attaching, sent in order once it is
  /// (null when nothing is attaching). Typing into a pane that just appeared
  /// used to be dropped without a word until the runner answered the attach.
  private typedEarly: Uint8Array[] | null = null
  private typedEarlyBytes = 0
  private generation = 0
  private input: WriterInput = 'writable'
  /// Attached, or attaching: holding a channel, or about to.
  private holding = false
  /// Has shown a terminal, so the screen is worth keeping.
  private shownBefore = false
  /// A resumed pane keeps showing what it had until the runner's replay
  /// arrives, and is cleared only then (`resume`).
  private replacement = new Replacement(false)
  private resizing = 0
  private restoreTimer = 0
  private restoreOffset = 0
  private savedOffset = 0
  private restorePending = false
  /// The size the terminal had before this page fitted it (`SizeLease`).
  private readonly lease = new SizeLease()
  private readonly claim = new Claim()
  private readonly encoder = new TextEncoder()
  private readonly onPageHide = () => this.giveBack()
  private readonly watching = new ResizeObserver(() => {
    // A pane put out of sight takes its ticket card with it.
    if (!this.host.getClientRects().length) this.tickets?.close()
    this.refit()
  })
  private readonly tickets: TicketCards | null
  /// Resolves once the timer xterm sets as it opens has run.
  private readonly opened: Promise<void>

  constructor(
    private readonly host: HTMLElement,
    private readonly rules: TerminalRules,
    private readonly onProblem: (word: string, code?: string, what?: string) => void,
    private readonly autoFocus = true,
    position?: { load(): string; save(value: string): void },
    tickets?: TicketPort,
    /// Told the terminal's size in cells each time it is fitted to a new one.
    onSize?: (columns: number, rows: number) => void,
  ) {
    const tokens = getComputedStyle(document.documentElement)
    const background = tokens.getPropertyValue('--terminal').trim()
    const foreground = tokens.getPropertyValue('--terminal-text').trim()
    this.term = new Terminal({
      scrollback: SCROLLBACK,
      cursorBlink: true,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
      fontSize: 13,
      theme: background && foreground ? { background, foreground, cursor: foreground, cursorAccent: background } : undefined,
      allowProposedApi: false,
    })
    this.term.loadAddon(new CanvasAddon())
    this.term.loadAddon(this.fit)
    this.term.open(host)
    // The sleep walk (test/browser/sleep-part.mjs) reads scrollback and cursor through this; nothing else sets it.
    ;(globalThis as { __fcTerminal?: (host: HTMLElement, term: Terminal) => void }).__fcTerminal?.(host, this.term)
    // Set in the task that set xterm's own timer, so it fires after it however the browser clamps nested timers.
    this.opened = new Promise(done => window.setTimeout(done))
    if (onSize) this.term.onResize(({ cols, rows }) => onSize(cols, rows))
    this.tickets = tickets ? new TicketCards(host, this.term, tickets) : null
    this.term.onData(text => this.send(this.encoder.encode(text)))
    // Bytes that aren't text (some mouse reports): one byte per character.
    this.term.onBinary(text => this.send(Uint8Array.from(text, c => c.charCodeAt(0) & 0xff)))
    this.watching.observe(host)
    this.term.textarea?.addEventListener('focus', () => this.claimSize(true))
    // Closing the tab is not a detach; hand the pane back as it goes.
    window.addEventListener('pagehide', this.onPageHide)
    if (position) {
      this.savedOffset = Math.max(0, Number(position.load()) || 0)
      this.term.onScroll(() => {
        if (this.restorePending || this.host.hidden) return
        const offset = this.offset()
        if (offset === this.savedOffset) return
        this.savedOffset = offset
        position.save(offset ? String(offset) : '')
      })
    }
  }

  get used(): boolean {
    return this.shownBefore
  }

  setInput(input: WriterInput): void {
    const change: { changed: boolean; flush: boolean; discard: boolean; problem: string | null } =
      JSON.parse(this.rules.inputChange(this.input, input, this.typedEarlyBytes > 0))
    if (!change.changed) return
    this.input = input
    this.term.options.disableStdin = input === 'viewing'
    if (change.flush) {
      this.refit(true)
      this.flushEarly()
    } else {
      if (change.discard) this.clearEarly()
      this.lease.release()
      if (change.problem) this.onProblem(change.problem)
    }
  }

  focus(): void {
    this.term.focus()
  }

  /// The focus an attach takes for itself. It ends whenever the runner answers, by when the person may have opened the
  /// palette or gone back to a draft: their typing stays there, and never lands in the terminal instead (ov-2196).
  private takeFocus(): void {
    const at = document.activeElement
    if (!at || this.host.contains(at) || !holdsFocus(at)) this.focus()
  }

  /// List the tickets named on this terminal's screen.
  listTickets(): void {
    void this.tickets?.list()
  }

  /// Take the terminal off the page, with whatever pane it showed.
  dispose(): void {
    this.detach()
    this.tickets?.dispose()
    this.watching.disconnect()
    window.removeEventListener('pagehide', this.onPageHide)
    this.host.remove()
    // xterm measures itself in a timer it sets as it opens and in the frame after a reset, clears neither, and throws in
    // them once it is disposed: a pane closed as soon as it opened (another agent picked) lets both run first.
    requestAnimationFrame(() => void this.opened.then(() => this.term.dispose()))
  }

  /// Show `terminal` from `runner`, replacing whatever was shown.
  ///
  /// A pane's stream can still deliver a few bytes after the page moved on,
  /// so each attach has a generation, and only the current one writes.
  ///
  /// The terminal takes focus at once, and what is typed before the runner has
  /// accepted the attach is held and sent first, in order. `data-attached` on
  /// the host says the pane is live.
  async attach(runner: WebRunner, terminal: string, ended: () => void, resuming = false): Promise<void> {
    const early = this.typedEarly
    const earlyBytes = this.typedEarlyBytes
    this.detach()
    this.holding = true
    this.shownBefore = true
    // A fresh pane starts empty. A resumed one (after a dropped connection)
    // keeps its scrollback on screen until the runner's replay arrives, so the
    // person is never looking at a blank terminal, and the replay, which
    // carries the pane's history of its own, replaces it in one step.
    this.restoreOffset = resuming ? this.offset() || this.savedOffset : this.savedOffset
    this.restorePending = this.restoreOffset > 0
    this.replacement = new Replacement(resuming)
    if (!resuming) this.term.reset()
    const generation = ++this.generation
    const replacement = this.replacement
    const current = () => this.generation === generation
    if (this.input !== 'viewing') {
      this.typedEarly = early ?? []
      this.typedEarlyBytes = earlyBytes
    }
    if (this.autoFocus) this.takeFocus()
    let pane: WebPane
    try {
      const before = await this.sizeOf(runner, terminal)
      if (current()) this.lease.begin(before)
      pane = await runner.attach(
        terminal,
        paneOutput(replacement, current, () => this.term.reset(), bytes => this.write(bytes)),
        () => {
          if (!current()) return
          // The stream stopped, so no channel is held; a set may attach it
          // again, and a reconnect does.
          this.holding = false
          ended()
        },
      )
    } catch (e) {
      if (current()) {
        this.clearEarly()
        this.holding = false
      }
      throw e
    }
    if (!current()) {
      pane.close()
      pane.free()
      return
    }
    this.pane = pane
    this.flushEarly()
    this.host.dataset.attached = 'true'
    this.refit(true)
    if (this.autoFocus) this.takeFocus()
  }

  /// Let the channel go. The terminal keeps what it shows.
  detach(): void {
    this.generation++
    clearTimeout(this.restoreTimer)
    this.restorePending = false
    this.holding = false
    this.clearEarly()
    delete this.host.dataset.attached
    this.giveBack()
    // close() hands the channel's closing to a task of its own, so the wasm
    // object can go at once.
    this.pane?.close()
    this.pane?.free()
    this.pane = null
  }

  /// The terminal's size on the runner right now, null when it can't be read.
  private async sizeOf(runner: WebRunner, terminal: string): Promise<{ columns: number; rows: number } | null> {
    try {
      const all: { id: string; columns: number; rows: number }[] = JSON.parse(await runner.terminals())
      const found = all.find(t => t.id === terminal)
      return found ? { columns: found.columns, rows: found.rows } : null
    } catch {
      return null
    }
  }

  /// This page is being used: send its size, so a Mac that reshaped the pane
  /// meanwhile gives way (`Claim`).
  private claimSize(focus: boolean): void {
    if (this.input === 'writable' && this.pane && this.claim.due(Date.now(), focus)) this.refit(true)
  }

  /// Put the pane back to the size it had before this page fitted it. Queued
  /// on the control channel ahead of the pane's closing.
  private giveBack(): void {
    clearTimeout(this.resizing)
    const back = this.lease.release()
    if (back) this.pane?.resize(back.columns, back.rows).catch(() => {})
  }

  /// Output onto the screen. The page's measuring harness
  /// (test/browser/terminals-part.mjs) sets `__fcMeasure` to hear when each chunk
  /// has been parsed by xterm (its write callback, not when it is painted) and
  /// whether this pane was in front; nothing else does.
  private write(bytes: Uint8Array): void {
    const measure = (globalThis as { __fcMeasure?: (inFront: boolean) => void }).__fcMeasure
    if (!measure && !this.restorePending) return void this.term.write(bytes)
    const generation = this.generation
    this.term.write(bytes, () => {
      measure?.(!this.host.hidden)
      if (generation !== this.generation || !this.restorePending) return
      clearTimeout(this.restoreTimer)
      this.restoreTimer = window.setTimeout(() => {
        this.term.scrollToLine(Math.max(0, this.term.buffer.active.baseY - this.restoreOffset))
        this.restorePending = false
      }, 150)
    })
  }

  private offset(): number {
    const buffer = this.term.buffer.active
    return buffer.baseY - buffer.viewportY
  }

  private clearEarly(): void {
    this.typedEarly = null
    this.typedEarlyBytes = 0
  }

  private flushEarly(): void {
    if (this.input !== 'writable' || !this.pane || !this.typedEarly) return
    const early = this.typedEarly
    this.clearEarly()
    for (const bytes of early) this.send(bytes)
  }

  private send(bytes: Uint8Array): void {
    const action = this.rules.keyAction(this.input, this.holding && !this.pane, this.typedEarlyBytes, bytes.length)
    if (action === 'ignore') return
    if (action === 'still_attaching') return this.onProblem(action)
    if (action === 'buffer') {
      (this.typedEarly ??= []).push(bytes)
      this.typedEarlyBytes += bytes.length
      return
    }
    this.claimSize(false)
    // Not awaited between keystrokes: each write is queued in call order
    // before this returns (crates/web, Control::call).
    this.pane?.write(bytes).catch((e: Error & { code?: string; what?: string }) => this.onProblem(e.message, e.code, e.what))
  }

  /// Fit to the window, and tell the runner the new size once it settles.
  private refit(now = false): void {
    try {
      this.fit.fit()
    } catch {
      return
    }
    clearTimeout(this.resizing)
    const tell = () => {
      if (this.input !== 'writable' || !this.pane) return
      this.lease.reshape()
      this.pane.resize(this.term.cols, this.term.rows).catch(() => {})
    }
    if (now) tell()
    else this.resizing = window.setTimeout(tell, 150)
  }
}
