/// Writes, each with its optimistic patch (ARCHITECTURE.md, "Optimistic
/// writes"). A screen calls `answer`, `approve` or `retry`; the store shows
/// the result at once as a layer; the runner's answer settles it, and a
/// refusal or a lost link rolls it back and records it in `ui.refused`,
/// whose sentence the core words (R-112).
///
/// Every write that can be shown before the runner answers is shown; the
/// patch is the smallest true thing that will be on screen afterwards (the
/// answered item leaves Needs you; the retried ticket says it is being
/// retried), never a guess at what else the runner will do.

import type { Changes, Entity, Repair, Sends } from '../protocol/messages'
import type { Attachable, Attachment, LandingAt, Over, PlanWrite, Transport, Write } from '../protocol/transport'
import { NO_DRAFT, type Deliver, type Draft, type Outgoing, type Refusal, type Repairing, type ReplyMark, type Store } from '../store/store'
import { arrivals, placeAt } from './arrivals'
import { admit, readFiles } from './attach'

/// Whether a write that failed this way may have reached the agent all the
/// same (ov-2209). Most refusals carry the runner's code or word and say
/// nothing was done. These don't: `unconfirmed` is typed and entered but not
/// seen taken; `operation-failed` is a failed mid-turn Enter; and the Enter
/// between turns passes tmux's own error on, `tmux-timed-out` or
/// `tmux-unavailable`, when tmux may already have taken the key. The same two
/// can come from before the Enter, where the note only asks for a look.
const MAYBE_CODES = Object.freeze(['operation-failed', 'tmux-timed-out', 'tmux-unavailable'])
const mayHaveArrived = (code?: string, what?: string): boolean => (!code && !what) || what === 'unconfirmed' || MAYBE_CODES.includes(code ?? '')

/// The most times one message is asked of a connection that is up and answers none of them.
const TRIES = 5

/// How long after a try got no answer it is made again: the runner keeps a key a day (compose_once.rs).
const KEY_GOOD_MS = 12 * 60 * 60 * 1000

/// A name for one message, which this device's runner types once (ov-2239). `nth` keeps two of the same moment apart.
const newKey = (nth: number): string => `${Date.now().toString(36)}-${nth.toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/// The word a refused message is said by: the runner's own, else its error code, else the link's.
const wordOf = (error: unknown): string => {
  const { code, what } = error as { code?: string; what?: string }
  return what || code || (error instanceof Error ? error.message : String(error))
}

export class Actions {
  /// The messages keyed so far.
  private keys = 0

  constructor(private readonly store: Store, private readonly transport: Transport) {}

  /// Answer a Needs you item: `press` is one of its answers' (an Approve on
  /// a draft is one), or a reply. The item leaves Needs you at once, wherever
  /// it is drawn (the screen and the pane's card read one store), and the
  /// agent that asked shows its glyph without the ask. A refusal puts it back.
  /// The words being written back to it go only once the runner has taken it.
  /// While they are on their way they are marked, and stay marked when the
  /// runner never said (ov-2209).
  async answer(need: string, press: Sends): Promise<boolean> {
    const { server, ui } = this.store.read()
    const held = server.need.byId.get(need)
    const writing = press.how === 'decide' && ui.replies[need]?.trim() === press.body
    const was = ui.replyMarks[need]
    if (writing) this.mark(need, 'sending')
    const taken = await this.send({ action: 'answer', need, runner: held?.runner ?? '', press }, { need: { drop: [need] } }, need)
    if (taken && this.store.read().ui.replies[need] !== undefined) this.reply(need, null)
    else if (!taken && writing && this.store.read().ui.replyMarks[need] === 'sending') {
      const refused = this.store.read().ui.refused.some(each => each.need === need && !mayHaveArrived(each.code, each.what))
      this.mark(need, refused && was !== 'unsure' ? null : 'unsure')
    }
    return taken
  }

  /// Retry a failed ticket: it shows the retry on its way until the runner
  /// says where the ticket went.
  retry(ticket: string): Promise<boolean> {
    const held = this.store.read().server.ticket.byId.get(ticket)
    const shown: Changes = held ? { ticket: { put: [{ ...held, pending: 'retry' } satisfies Entity<'ticket'>] } } : {}
    return this.send({ action: 'retry', ticket }, shown)
  }

  /// Send `text`, and `files` with it, to the agent at `terminal` as the
  /// person's message, as typed. Nothing is shown before the runner takes it:
  /// the message comes back as the thread's own row, and until then the words
  /// stay in the box. Null once taken, else the word it was refused with.
  ///
  /// Sending is writing: a terminal another device writes to is taken from it, and the message goes (ov-2034). That
  /// device keeps its draft and only watches, until it sends.
  ///
  /// `unheard` is called when it failed in a way that may have arrived (`mayHaveArrived`).
  ///
  /// A message sent while the connection is down waits for it, and one whose answer the connection took with it is
  /// sent again under the same key, to a runner that types a key once (ov-2239). `waiting` is told while it waits.
  /// It goes to the runner it was written for and no other: the page may connect to another while it waits.
  async say(terminal: string, text: string, pasted: readonly string[] = [], files: readonly Attachment[] = [], unheard?: () => void, waiting?: (on: boolean) => void, over?: Over): Promise<string | null> {
    const write: Write = { action: 'say', terminal, text, pasted, ...(files.length ? { files } : {}), ...(over ? { over } : {}), key: newKey(++this.keys) }
    const whose = this.transport.runner?.()
    const refused = await this.deliver(write, whose, unheard, waiting)
    if (refused !== 'writer_busy' && refused !== 'writer_taken_over') return refused
    if (this.transport.runner?.() !== whose || !(await this.transport.takeOver?.(terminal).catch(() => false))) return refused
    return this.deliver(write, whose, unheard, waiting)
  }

  /// `write`, a message for the runner `whose`, until it answers. Null once taken, else its word.
  private async deliver(write: Write, whose: string | undefined, unheard?: () => void, waiting?: (on: boolean) => void): Promise<string | null> {
    const { transport } = this
    let tried = 0
    /// The last try got no answer, so it may have arrived.
    let lost: string | null = null
    let lostAt = 0
    for (;;) {
      if (lost !== null || (transport.relinked && transport.linked?.() === null)) waiting?.(true)
      if (lost === null && transport.relinked && transport.linked?.() === null) await transport.relinked(null)
      // Nothing between this and the write may wait: the link compared is the one written to.
      if (transport.runner?.() !== whose) {
        waiting?.(false)
        if (lost !== null) unheard?.()
        return lost ?? 'closed'
      }
      const on = transport.linked?.() ?? null
      const once = transport.limits?.()?.once === true
      // A runner that would type it again is never asked twice, nor one that may have dropped the key by now.
      if (lost !== null && (!once || Date.now() - lostAt > KEY_GOOD_MS)) {
        waiting?.(false)
        unheard?.()
        return lost
      }
      try {
        await transport.write(write)
        waiting?.(false)
        return null
      } catch (error) {
        const { code, what, unsent } = error as { code?: string; what?: string; unsent?: boolean }
        // Nothing carried this try, so it can't have arrived: it waits, however often that happens.
        if (unsent && transport.relinked) {
          waiting?.(true)
          await transport.relinked(on)
          continue
        }
        const word = wordOf(error)
        if (code || what || !once || !transport.relinked || ++tried >= TRIES) {
          waiting?.(false)
          if (mayHaveArrived(code, what) || lost !== null) unheard?.()
          return word
        }
        if (lost === null) lostAt = Date.now()
        lost = word
      }
      waiting?.(true)
      await transport.relinked(on)
    }
  }

  /// Whether a message refused as `draft` can go in place of that draft (ov-2235).
  canGoOver(): boolean {
    return !!this.transport.boxDraft && !!this.transport.limits?.()?.over
  }

  /// The words in the box of the agent at `terminal`, or why they can't be read.
  async boxDraft(terminal: string): Promise<{ words: string } | { why: string }> {
    try {
      return { words: await this.transport.boxDraft!(terminal) }
    } catch (error) {
      const why = wordOf(error)
      // The box's own height, not the message's.
      return { why: why === 'too_tall' ? 'too_tall:box' : why }
    }
  }

  /// Keep `ui.viewing` for `terminal` as this device's hold on its input moves. Returns the function that stops it.
  watchWriter(terminal: string): () => void {
    const stop = this.transport.watchWriter?.(terminal, state => {
      const { [terminal]: was, ...others } = this.store.read().ui.viewing
      const now = state.writable ? undefined : [state.label, state.reason].filter(Boolean).join(' · ')
      if (now !== was) this.store.ui({ viewing: now === undefined ? others : { ...others, [terminal]: now } })
    })
    return () => {
      stop?.()
      const { [terminal]: was, ...others } = this.store.read().ui.viewing
      if (was !== undefined) this.store.ui({ viewing: others })
    }
  }

  /// Put `files` beside `workspace`'s message: each that the runner will take
  /// waits there, and the first reason one didn't is said.
  async attach(workspace: string, files: readonly Attachable[]): Promise<void> {
    if (!files.length) return
    const limits = this.transport.limits?.() ?? null
    const { read, unreadable, refused: unread } = await readFiles(files, limits)
    const held = this.store.read().ui.drafts[workspace]?.files ?? []
    const { files: next, refused } = admit(held, read, limits)
    // A file attached again stops being named as dropped (ov-2209), one name a file.
    const dropped = [...(this.store.read().ui.drafts[workspace]?.dropped ?? [])]
    for (const { name } of next.slice(held.length)) {
      const at = dropped.indexOf(name)
      if (at >= 0) dropped.splice(at, 1)
    }
    this.draft(workspace, { files: next, notAttached: unread ?? refused ?? (unreadable ? 'unreadable' : null), notSent: false, dropped: dropped.length ? dropped : undefined })
  }

  /// Take a waiting file out of `workspace`'s message.
  detach(workspace: string, id: number): void {
    const held = this.store.read().ui.drafts[workspace]?.files ?? []
    this.draft(workspace, { files: held.filter(file => file.id !== id), notAttached: null, notSent: false })
  }

  /// Open a thread's row to its detail, or close it again.
  open(row: string, on: boolean): void {
    const { [row]: _, ...others } = this.store.read().ui.opened
    this.store.ui({ opened: on ? { ...others, [row]: true } : others })
  }

  /// Stop the turn the agent at `terminal` is on. Null once the runner took
  /// it, else the word it failed with, for the caller to say.
  stop(terminal: string): Promise<string | null> {
    return this.plain({ action: 'stop', terminal })
  }

  /// Put a message in the thread at once, as the app does (ov-2236), and send it by `deliver`, which answers as `say`.
  /// One box's go one at a time, in the order they were sent. What becomes of it is the store's (`Draft.out`), so it
  /// goes on when the screen it was sent from is gone. `box` is what the box changes to in the same write, so the words are never
  /// in both or neither, nor kept so (drafts/keep.ts), whenever the app ends.
  post(key: string, message: Pick<Outgoing, 'text' | 'files'>, to: string, deliver: Deliver, box: Partial<Draft> = {}): void {
    const state = this.store.read()
    // Behind another it has no place yet: `queue` gives it one as its turn comes.
    const own: Outgoing = { ...message, id: `${Date.now().toString(36)}-${++this.posted}`, state: 'sending', to, ...(this.queues.has(key) ? {} : placeAt(state, to)) }
    this.draft(key, { ...box, out: [...(state.ui.drafts[key]?.out ?? []), own] })
    this.queue(key, own.id, deliver)
  }

  /// Send a message that failed again. One that may have arrived is the caller's to ask about first.
  postAgain(key: string, id: string, to: string, deliver: Deliver): void {
    const held = this.outgoing(key, id)
    if (held?.state !== 'failed' || held.dropped?.length) return
    // One that may have arrived has its place now: a line with its words before its turn comes may be the first try's (`queue`).
    const place = held.unsure ? placeAt(this.store.read(), to) : { after: undefined, known: undefined, waits: undefined }
    this.change(key, id, { state: 'sending', why: undefined, to, ...place })
    this.queue(key, id, deliver)
  }

  /// Say why a message that failed still can't go.
  refusedAgain(key: string, id: string, why: string): void {
    if (this.outgoing(key, id)?.state === 'failed') this.change(key, id, { why })
  }

  /// Let go of a message that may have arrived, as the person asks.
  remove(key: string, id: string): void {
    const out = this.store.read().ui.drafts[key]?.out
    if (out?.some(each => each.id === id && each.state === 'failed')) this.draft(key, { out: out.filter(each => each.id !== id) })
  }

  /// Take a message that failed back into its box, before what is typed there now.
  takeBack(key: string, id: string): void {
    const held = this.outgoing(key, id)
    if (held?.state !== 'failed') return
    const now = this.store.read().ui.drafts[key]!
    const files = [...(held.files ?? []), ...(now.files ?? [])].map((file, i) => ({ ...file, id: i + 1 }))
    const dropped = [...(held.dropped ?? []), ...(now.dropped ?? [])]
    this.draft(key, {
      text: [held.text, now.text].filter(Boolean).join('\n'), pasted: [], files, dropped: dropped.length ? dropped : undefined,
      unsure: held.unsure || now.unsure, out: now.out!.filter(each => each.id !== id),
    })
  }

  /// Let go of each message the runner took whose row is in its thread now. Called as the store changes (the app's glacier.ts).
  settleOutgoing(): void {
    const state = this.store.read()
    for (const [key, { out }] of Object.entries(state.ui.drafts)) {
      if (!out?.length) continue
      const { left, delivered } = arrivals(state, out)
      if (left !== out) this.draft(key, { out: left, ...(delivered === undefined ? {} : { delivered }) })
    }
  }

  private posted = 0
  private readonly queues = new Map<string, Promise<void>>()

  private outgoing(key: string, id: string): Outgoing | undefined {
    return this.store.read().ui.drafts[key]?.out?.find(each => each.id === id)
  }

  private change(key: string, id: string, change: Partial<Outgoing>): void {
    const out = this.store.read().ui.drafts[key]?.out
    if (out?.some(each => each.id === id)) this.draft(key, { out: out.map(each => each.id === id ? { ...each, ...change } : each) })
  }

  private queue(key: string, id: string, deliver: Deliver): void {
    const go = async (): Promise<void> => {
      const held = this.outgoing(key, id)
      if (held?.state !== 'sending') return
      // A line with its words came as it waited to go again: its first try may have arrived after all, so the person is asked anew.
      if (held.row !== undefined) return this.change(key, id, { state: 'failed', row: undefined })
      if (held.after === undefined) this.change(key, id, placeAt(this.store.read(), held.to))
      let lost = false
      let why: string | null
      try {
        why = await deliver(held, () => { lost = true }, waiting => this.change(key, id, { waiting: waiting || undefined }))
      } catch (error) {
        lost = true
        why = error instanceof Error ? error.message : String(error)
      }
      // A second try that was refused says nothing of a first that may have arrived. Only one the runner took keeps the line that has its words (sync/arrivals.ts).
      if (why === null) this.change(key, id, { state: 'sent', unsure: undefined, waiting: undefined })
      else if (lost || held.unsure) this.change(key, id, { state: 'failed', why, unsure: true, row: undefined, waiting: undefined })
      else this.change(key, id, { state: 'failed', why, row: undefined, waiting: undefined })
    }
    const last = this.queues.get(key)
    const next = last ? last.then(go) : go()
    this.queues.set(key, next)
    void next.then(() => { if (this.queues.get(key) === next) this.queues.delete(key) })
  }

  /// Add `text` as a note on `ticket`. It comes back as the Activity's own line. Null once taken, as `say`.
  note(ticket: string, runner: string, text: string, unheard?: () => void): Promise<string | null> {
    return this.plain({ action: 'note', ticket, runner, text }, unheard)
  }

  /// `ticket` was opened: read on every device, up to `through`. Nothing here shows it, so a failure is nobody's to say.
  seen(workspace: string, ticket: string, through: number): void {
    void this.plain({ action: 'seen', workspace, ticket, through })
  }

  /// The person has read `workspace`'s chat up to `at`, its row's own time. Its row says so once the runner does, on every
  /// device. Nothing here waits for it, so a failure is nobody's to say.
  chatRead(workspace: string, at: number): void {
    void this.plain({ action: 'chatRead', workspace, at })
  }

  /// Rename or close a terminal. Null once the runner did, else why not, as a sentence.
  async terminal(write: Extract<Write, { action: 'rename' | 'close' }>): Promise<string | null> {
    try {
      await this.transport.write(write)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  /// Restart the stopped terminal (ov-1896).
  restart(terminal: string): Promise<void> {
    return this.launch(terminal, { action: 'restart', terminal })
  }

  /// Start `workspace`'s orchestrator with `agent` (the core's id for it).
  startOrchestrator(workspace: string, agent: string): Promise<void> {
    return this.launch(workspace, { action: 'start', workspace, agent })
  }

  /// Start `agent` (the core's id for it) on `ticket`. Its row, on the ticket, is what shows it began.
  startAgent(ticket: string, agent: string): Promise<void> {
    return this.launch(ticket, { action: 'startAgent', ticket, agent })
  }

  /// One at a time per `key`; the row changes when the runner's list does, and a refusal keeps its sentence.
  private async launch(key: string, write: Write): Promise<void> {
    if (this.store.read().ui.launches[key]?.sending) return
    const set = (sending: boolean, failed: string | null): void =>
      this.store.ui({ launches: { ...this.store.read().ui.launches, [key]: { sending, failed } } })
    set(true, null)
    try {
      await this.transport.write(write)
      set(false, null)
    } catch (error) {
      set(false, error instanceof Error ? error.message : String(error))
    }
  }

  /// What a landing's ⋯ menu offers now (ov-1759), or null when the runner couldn't say.
  async repairs(at: LandingAt, failed: boolean): Promise<readonly Repair[] | null> {
    try {
      return await (this.transport.repairs?.(at, failed) ?? [])
    } catch {
      return null
    }
  }

  /// Send `repair`, or with null run the landing's failed tickets again. What came of it stays on the row, and
  /// `unconfirmed` is said when the runner never answered. One at a time per landing. True once the runner took it.
  async repair(at: LandingAt, repair: Repair | null, unconfirmed: string, reason?: string): Promise<boolean> {
    const held = this.store.read().ui.repairs[at.landing]
    if (held?.sending) return false
    const set = (next: Repairing): void => this.store.ui({ repairs: { ...this.store.read().ui.repairs, [at.landing]: next } })
    set({ sending: true, ok: true, said: null, detail: null })
    try {
      if (!this.transport.repair) throw new Error('unsupported')
      const { ok, message, detail } = await this.transport.repair(at, repair, reason)
      set({ sending: false, ok, said: message, detail })
      return ok
    } catch {
      set({ sending: false, ok: false, said: unconfirmed, detail: null })
      return false
    }
  }

  /// A change made on the Plan (ov-1758). A kept ruling leaves at once, and is back if the runner refuses. Null once
  /// taken, else the refusal, for the Plan to say where it was made.
  async plan(write: PlanWrite): Promise<Refusal | null> {
    const rows = this.store.read().server.planRow.byId
    const drop = write.action === 'keep' ? [write.ruling]
      : write.action === 'keepAll' ? [...rows.values()].filter(row => row.keep && row.workspace === write.workspace).map(row => row.id) : []
    const shown: Changes = drop.length ? { planRow: { drop } } : {}
    const token = this.store.optimistic(shown)
    try {
      await this.transport.write(write)
      this.store.settle(token, shown)
      return null
    } catch (error) {
      this.store.rollback(token)
      const { code, what } = error as { code?: string; what?: string }
      return { action: write.action, error: error instanceof Error ? error.message : String(error), code, what }
    }
  }

  /// Change what `workspace`'s composer holds.
  draft(workspace: string, change: Partial<Draft>): void {
    const drafts = this.store.read().ui.drafts
    const next = { ...(drafts[workspace] ?? NO_DRAFT), ...change }
    // With no words, files or names left, there is nothing that could be sent twice.
    const empty = !next.text && !next.files?.length && !next.dropped?.length
    this.store.ui({ drafts: { ...drafts, [workspace]: next.unsure && empty ? { ...next, unsure: false } : next } })
  }

  /// What is being written back to the Needs you item `need`; null when there
  /// is no reply open on it.
  reply(need: string, text: string | null): void {
    const { [need]: _, ...others } = this.store.read().ui.replies
    this.store.ui({ replies: text === null ? others : { ...others, [need]: text } })
    if (text === null) this.mark(need, null)
  }

  private mark(need: string, mark: ReplyMark | null): void {
    const { [need]: was, ...others } = this.store.read().ui.replyMarks
    if ((was ?? null) !== mark) this.store.ui({ replyMarks: mark === null ? others : { ...others, [need]: mark } })
  }

  /// Move the keyboard's row in the list `list` to the row keyed `key`.
  activate(list: string, key: string): void {
    const active = this.store.read().ui.active
    if (active[list] === key) return
    this.store.ui({ active: { ...active, [list]: key } })
  }

  /// ⌘⇧J: dock the pane or fold it to its rail, and remember which. `shown`
  /// is what the window shows now, so the key flips what the person sees; a
  /// sheet closes into the other of the two.
  togglePane(shown: 'docked' | 'collapsed' | 'overlay'): void {
    this.store.ui({ paneHome: shown === 'docked' ? 'collapsed' : 'docked', sheet: false })
  }

  /// Open the collapsed pane over the page, or close it again.
  setSheet(open: boolean): void {
    this.store.ui({ sheet: open })
  }

  /// The sheet's dock button: pin the pane beside the page.
  dockPane(): void {
    this.store.ui({ paneHome: 'docked', sheet: false })
  }

  /// A screen needs the width: fold the pane while it is on screen.
  holdPane(hold: boolean): void {
    this.store.ui({ paneHold: hold })
  }

  /// ⌘\ below 1280 px: the full sidebar over the page, or back.
  setSidebarOver(open: boolean): void {
    this.store.ui({ sidebarOver: open })
  }

  /// ⌘\ at 1280 px and up: fold the sidebar to its rail, or unfold it.
  foldSidebar(folded: boolean): void {
    this.store.ui({ sidebarFolded: folded, sidebarOver: false })
  }

  /// A write with nothing to show before the runner answers. A refusal is
  /// the caller's to show: the runner's own word for it, else the failure's.
  private async plain(write: Write, unheard?: () => void): Promise<string | null> {
    try {
      await this.transport.write(write)
      return null
    } catch (error) {
      const { code, what, unsent } = error as { code?: string; what?: string; unsent?: boolean }
      if (!unsent && mayHaveArrived(code, what)) unheard?.()
      return write.action === 'stop' ? wordOf(error) : error instanceof Error ? error.message : String(error)
    }
  }

  private async send(write: Write, shown: Changes, need?: string): Promise<boolean> {
    // A second try speaks for itself: what the last one said about this question goes.
    const { refused } = this.store.read().ui
    if (need !== undefined && refused.some(r => r.need === need)) this.store.ui({ refused: refused.filter(r => r.need !== need) })
    const token = this.store.optimistic(shown)
    try {
      const answer = await this.transport.write(write)
      this.store.settle(token, answer && answer.type !== 'reset' ? answer.changes : null)
      return true
    } catch (error) {
      const { code, what } = error as { code?: string; what?: string }
      this.store.rollback(token, { action: write.action, error: error instanceof Error ? error.message : String(error), need, code, what })
      return false
    }
  }
}
