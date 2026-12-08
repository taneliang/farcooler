/// One agent's conversation: its rows streaming in, a box to send a message,
/// and Stop (ov-776). The same stream the Mac and the phones follow: the
/// runner's projector rows (`agent.rows`, `agent.rows_follow`), a message sent
/// through `terminal.compose` so every device shows it as the person's, and
/// Stop through `terminal.interrupt`.
///
/// A `ChatView` is a `Pane` so the page's set keeps it with the terminals, but
/// it holds no SSH channel of its own (everything rides the control session),
/// so it reports itself inactive and never takes one of the connection's few
/// channels from a terminal.

import { composerInput, type WebRunner } from 'fc-web'

import { isPaste, Pasted, type Selection } from './chat-pasted'
import { admit, filesOf, IMAGE_TYPES, IMAGE_WORDS, parseLimits, type Picked, readImages } from './attachments'
import { chatTrouble, isWorking, transcriptWords } from './chat-copy'
import { Outbox } from './chat-send'
import { spriteIcon } from './ui/icon'
import { type Ask, Media } from './chat-files'
import { closesWithLine, drawEnd, drawRow, type Memory, toolsGroup } from './chat-draw'
import { bodyOf, type Delta, itemsOf, nodesOf, type Phase, RowFollower, RowLedger, sourceOf, type ViewNode } from './chat-rows'
import type { Pane } from './panes'
import type { WriterInput } from './terminal-writer'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

/// How near the bottom still counts as "at the bottom", in pixels.
const STICK = 64

export class ChatView implements Pane<WebRunner> {
  private readonly ledger = new RowLedger()
  private follower: RowFollower | null = null
  private runner: WebRunner | null = null
  private terminal = ''
  private shownBefore = false
  private outbox: Outbox | null = null
  private stick = true
  private phase: Phase = { kind: 'loading' }
  private readonly memory: Memory = { open: new Set() }
  /// What is drawn, by node id: the element and what it was drawn from.
  private readonly drawn = new Map<string, { el: HTMLElement | null; sig: string }>()
  private child: { dialog: HTMLDialogElement; view: ChatView } | null = null
  /// The conversation's own size: it changes when the pane is drawn again and
  /// when the window or a split makes it wider or narrower.
  private readonly resized = new ResizeObserver(() => {
    this.sizeBox()
    this.placeScroll()
  })
  /// The files and pictures this conversation shows (chat-files.ts).
  private readonly media = new Media(
    ask => this.bytes(ask),
    () => this.scroller,
    () => this.placeScroll(),
  )

  private readonly scroller = el('div', 'chat-scroll')
  private readonly older = el('button', 'quiet chat-older', 'Load Earlier Messages')
  private readonly list = el('div', 'chat-list')
  private readonly empty = el('p', 'chat-empty')
  private readonly latest = el('button', 'chat-latest', 'Latest')
  private readonly note = el('p', 'chat-note')
  private input: WriterInput = 'writable'
  private blockedSend = false
  private readonly working = el('div', 'chat-working')
  private readonly stop = el('button', 'quiet chat-stop', 'Stop')
  private readonly box = el('textarea', 'chat-input')
  private readonly send = el('button', 'chat-send')
  private readonly composer = el('form', 'chat-composer')
  private readonly problem = el('p', 'chat-problem')
  /// Images waiting to go with the next message (attachments.ts), and their
  /// thumbnails' object URLs.
  private images: Picked[] = []
  /// What of the box's words were pasted.
  private pasted = new Pasted()
  private nextImage = 1
  private readonly thumbs = new Map<number, string>()
  private readonly strip = el('ul', 'chat-attachments')
  private readonly attachButton = el('button', 'chat-attach')
  private readonly chooser = el('input')

  constructor(
    private readonly host: HTMLElement,
    private readonly runnerLabel: string,
    private readonly agentId?: string,
    private readonly local?: {
      load(): string
      save(text: string): void
      pastes(): string
      savePastes(value: string): void
      position: () => string
      savePosition(value: string): void
    },
  ) {
    host.classList.add('chat-host')
    this.scroller.setAttribute('role', 'log')
    this.scroller.setAttribute('aria-label', 'Conversation')
    this.scroller.tabIndex = 0
    this.older.type = 'button'
    this.older.hidden = true
    this.latest.type = 'button'
    this.latest.hidden = true
    this.stop.type = 'button'
    this.working.setAttribute('role', 'status')
    this.working.hidden = true
    this.working.append(el('span', 'working-dots'), el('span', 'working-text', 'Working'), this.stop)
    this.note.setAttribute('role', 'status')
    this.note.hidden = true
    this.problem.setAttribute('role', 'alert')
    this.problem.hidden = true
    this.box.rows = 1
    this.box.placeholder = 'Message'
    this.box.setAttribute('aria-label', 'Message')
    this.box.enterKeyHint = 'send'
    this.send.type = 'submit'
    this.send.setAttribute('aria-label', 'Send')
    this.send.disabled = true
    this.send.append(spriteIcon('arrow-up'))
    const field = el('div', 'chat-field')
    this.strip.hidden = true
    this.strip.setAttribute('aria-label', 'Images to send')
    this.attachButton.type = 'button'
    this.attachButton.title = 'Attach Images'
    this.attachButton.setAttribute('aria-label', 'Attach Images')
    this.attachButton.append(spriteIcon('paperclip', 'chat-attach-icon'))
    this.chooser.type = 'file'
    this.chooser.accept = IMAGE_TYPES.join(',')
    this.chooser.multiple = true
    this.chooser.hidden = true
    this.chooser.setAttribute('aria-hidden', 'true')
    this.chooser.tabIndex = -1
    field.append(this.attachButton, this.box, this.send)
    this.composer.append(this.strip, field, this.chooser)
    this.composer.hidden = !!agentId
    this.scroller.append(this.older, this.list, this.empty)
    const foot = el('div', 'chat-foot')
    foot.append(this.working, this.problem, this.composer)
    host.append(this.note, this.scroller, this.latest, foot)
    // The host, not the box: sizing the box leaves the host as it was.
    this.resized.observe(host)

    this.scroller.addEventListener('scroll', () => {
      if (this.host.hidden || this.restorePosition !== null) return
      this.stick = this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight <= STICK
      this.latest.hidden = this.stick
      this.local?.savePosition(this.stick ? '' : String(this.scroller.scrollTop))
    })
    this.latest.onclick = () => {
      this.stick = true
      this.toBottom()
    }
    this.older.onclick = () => void this.loadOlder()
    this.stop.onclick = () => void this.interrupt()
    this.composer.addEventListener('submit', event => {
      event.preventDefault()
      void this.submit()
    })
    this.box.value = local?.load() ?? ''
    this.pasted = new Pasted(this.box.value, local?.pastes())
    let from: Selection | undefined
    this.box.addEventListener('beforeinput', () => {
      from = { start: this.box.selectionStart, end: this.box.selectionEnd }
    })
    this.box.addEventListener('input', event => {
      this.draftChanged(from, isPaste((event as InputEvent).inputType ?? ''))
      from = undefined
    })
    this.attachButton.onclick = () => this.chooser.click()
    this.chooser.addEventListener('change', () => {
      const files = [...(this.chooser.files ?? [])]
      this.chooser.value = ''
      void this.take(files)
    })
    // A pasted screenshot is an image; pasted text is left to the box.
    this.box.addEventListener('paste', event => {
      const files = filesOf(event.clipboardData).filter(f => f.type.startsWith('image/'))
      if (files.length === 0) return
      event.preventDefault()
      void this.take(files)
    })
    const carrying = (event: DragEvent) => !!event.dataTransfer && [...event.dataTransfer.types].includes('Files')
    host.addEventListener('dragover', event => {
      if (!carrying(event)) return
      event.preventDefault()
      host.dataset.dropping = 'true'
    })
    host.addEventListener('dragleave', event => {
      if (event.relatedTarget instanceof Node && host.contains(event.relatedTarget)) return
      delete host.dataset.dropping
    })
    host.addEventListener('drop', event => {
      if (!carrying(event)) return
      event.preventDefault()
      delete host.dataset.dropping
      void this.take(filesOf(event.dataTransfer))
    })
    this.box.addEventListener('keydown', event => {
      // Return sends where there is a keyboard; on a touch screen it is a new
      // line and the arrow sends. Never while an input method is composing.
      if (event.key !== 'Enter' || event.isComposing || event.shiftKey) return
      if (matchMedia('(pointer: coarse)').matches && !(event.metaKey || event.ctrlKey)) return
      event.preventDefault()
      void this.submit()
    })
    const position = local?.position()
    if (position) this.restorePosition = Number(position)
    this.paint()
  }

  private restorePosition: number | null = null

  // MARK: Pane

  /// A conversation holds no channel of its own.
  get active(): boolean {
    return false
  }

  get used(): boolean {
    return this.shownBefore
  }

  show(on: boolean): void {
    this.host.hidden = !on
    if (!on) {
      this.child?.dialog.close()
      return
    }
    this.sizeBox()
    this.placeScroll()
    // Not on a touch screen: focusing the box would raise the keyboard over
    // the conversation before the person asked to write.
    if (!this.local) this.focus()
  }

  focus(): void {
    if (!this.agentId && !matchMedia('(pointer: coarse)').matches) this.box.focus({ preventScroll: true })
  }

  async attach(runner: WebRunner, terminal: string, _ended: () => void, _resuming = false): Promise<void> {
    // Opened again on the same connection: already following.
    if (this.runner === runner && this.terminal === terminal && this.follower?.following) return
    this.child?.dialog.close()
    this.follower?.stop()
    if (this.terminal !== terminal) this.media.clear()
    this.runner = runner
    this.terminal = terminal
    if (!this.agentId) this.outbox ??= new Outbox(() => this.runner, terminal, this.runnerLabel)
    if (this.blockedSend) this.say('')
    this.shownBefore = true
    this.host.dataset.attached = 'true'
    this.follower = new RowFollower(this.ledger, sourceOf(runner, terminal, this.agentId), {
      changed: delta => this.draw(delta),
      phase: phase => {
        this.phase = phase
        this.paint()
      },
    })
    this.follower.start()
  }

  /// Leave `text` in the message box, unsent, after what is already typed,
  /// and put the cursor at its end (the plan's Needs You rows, ov-875).
  prefill(text: string): void {
    const have = this.box.value.trimEnd()
    this.box.value = have ? `${have}\n${text}` : text
    this.draftChanged()
    this.box.focus({ preventScroll: true })
    this.box.setSelectionRange(this.box.value.length, this.box.value.length)
  }

  detach(): void {
    this.child?.dialog.close()
    this.follower?.stop()
    this.follower = null
    this.runner = null
    this.paintSend()
    delete this.host.dataset.attached
  }

  dispose(): void {
    this.resized.disconnect()
    this.detach()
    this.media.clear()
    this.host.remove()
  }

  // MARK: Drawing

  /// Bring the page up to the ledger: only what changed is built again, and
  /// the list is walked once to put every node in its place.
  private draw(_delta: Delta): void {
    const rows = this.ledger.rows
    const items = itemsOf(this.ledger.order, rows)
    const nodes = nodesOf(items, rows, turn => closesWithLine(turn))
    const wanted = new Set(nodes.map(n => n.id))
    for (const [id, was] of this.drawn) {
      if (wanted.has(id)) continue
      was.el?.remove()
      this.drawn.delete(id)
    }
    const height = this.scroller.scrollHeight
    let after: Element | null = null
    for (const node of nodes) {
      const sig = this.signature(node)
      let held = this.drawn.get(node.id)
      if (!held || held.sig !== sig) {
        const made = this.build(node)
        if (held?.el && made) made.classList.toggle('settled', true)
        if (held?.el) held.el.replaceWith(...(made ? [made] : []))
        held = { el: made, sig }
        this.drawn.set(node.id, held)
      }
      if (!held.el) continue
      const expected: Element | null = after ? after.nextElementSibling : this.list.firstElementChild
      if (held.el !== expected) this.list.insertBefore(held.el, expected)
      after = held.el
    }
    // Rows put above what the person is reading must not move it.
    if (!this.stick && this.scroller.scrollHeight !== height && this.prepended) this.scroller.scrollTop += this.scroller.scrollHeight - height
    this.prepended = false
    this.paint()
    this.placeScroll()
  }

  private placeScroll(): void {
    if (this.host.hidden) return
    if (this.restorePosition !== null) {
      if (this.phase.kind === 'loading') return
      this.scroller.scrollTop = this.restorePosition
      this.restorePosition = null
      this.stick = this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight <= STICK
      this.latest.hidden = this.stick
    } else if (this.stick) this.toBottom()
  }

  private prepended = false

  private signature(node: ViewNode): string {
    const rows = this.ledger.rows
    if (node.kind === 'end') return `${rows.get(node.turn)?.rev}`
    const ids = node.item.kind === 'row' ? [node.item.id] : node.item.rows
    return ids.map(id => `${id}@${rows.get(id)?.rev}`).join(',')
  }

  private build(node: ViewNode): HTMLElement | null {
    const rows = this.ledger.rows
    if (node.kind === 'end') {
      const turn = rows.get(node.turn)
      return turn ? drawEnd(turn) : null
    }
    if (node.item.kind === 'tools') {
      return toolsGroup(
        node.item.id,
        node.item.rows.flatMap(id => rows.get(id) ?? []),
        this.memory,
      )
    }
    const row = rows.get(node.item.id)
    return row ? drawRow(row, this.memory, this.agentId ? undefined : id => this.openChild(id), this.media) : null
  }

  /// A sent file's or a prompt image's bytes, over the connection as it is now.
  private async bytes(ask: Ask): Promise<Uint8Array> {
    if (!this.runner) throw new Error('closed')
    return ask.from === 'image' ? this.runner.agentImage(this.terminal, ask.row, ask.index) : this.runner.agentFile(this.terminal, ask.row, ask.index, this.agentId)
  }

  /// A child gets its own ledger and follower. Parent messages and Stop
  /// remain on the parent; this transcript has no mutation controls.
  private openChild(id: string): void {
    if (!this.runner) return
    this.child?.dialog.close()
    const dialog = el('dialog', 'chat-child')
    dialog.setAttribute('aria-label', transcriptWords().title)
    const close = el('button', 'quiet', transcriptWords().close)
    close.type = 'button'
    close.onclick = () => dialog.close()
    const host = el('div', 'chat-child-body')
    const view = new ChatView(host, this.runnerLabel, id)
    dialog.append(close, host)
    document.body.append(dialog)
    this.child = { dialog, view }
    dialog.addEventListener('close', () => {
      view.dispose()
      dialog.remove()
      if (this.child?.dialog === dialog) this.child = null
    }, { once: true })
    dialog.showModal()
    void view.attach(this.runner, this.terminal, () => {})
  }

  /// Everything but the list: what the foot says, whether the box can send,
  /// the placeholder, and the empty state.
  setInput(input: WriterInput): void {
    if (this.input === input) return
    this.input = input
    if (this.blockedSend) this.say('')
    this.box.readOnly = !this.writable
    this.attachButton.disabled = !this.writable
    this.stop.disabled = !this.writable
    this.paint()
  }

  private get writable(): boolean {
    return this.input === 'writable'
  }

  private paint(): void {
    const newest = this.ledger.newestTurn
    const turn = newest ? bodyOf(newest) : null
    // Stop only where one Esc stops the turn: while a dialog is up it would
    // answer the dialog No (`isWorking`).
    const working = !this.agentId && !!turn && isWorking(turn)
    this.working.hidden = !working
    this.host.dataset.working = working ? 'true' : 'false'
    this.older.hidden = !this.ledger.moreBefore
    this.empty.hidden = this.ledger.order.some(id => id !== 'hint:composer')
    this.empty.textContent = this.phase.kind === 'loading' ? 'Loading the conversation…' : this.agentId ? transcriptWords().empty : 'No messages yet. Send one below.'
    this.box.placeholder = this.ledger.hint || 'Message'
    const trouble = this.phase.kind === 'trouble' ? chatTrouble(this.phase.word, this.runnerLabel) : this.phase.kind === 'unavailable' ? chatTrouble('runner_too_old', this.runnerLabel) : ''
    this.note.textContent = trouble
    this.note.hidden = trouble === ''
    this.host.dataset.stale = trouble ? 'true' : 'false'
    this.paintSend()
  }

  private toBottom(): void {
    this.scroller.scrollTop = this.scroller.scrollHeight
    this.latest.hidden = true
  }

  private draftChanged(from?: Selection, paste = false): void {
    this.pasted.edited(this.box.value, from, paste)
    this.local?.save(this.box.value)
    this.local?.savePastes(this.pasted.save())
    this.sizeBox()
  }

  private sizeBox(): void {
    this.box.style.height = 'auto'
    // A box that isn't drawn measures 0: a pane is shown before its screen is
    // unhidden, and a reply can land while it's away. Kept as a height, that
    // leaves a sliver with the placeholder cut off and nothing to click
    // (ov-1495), so it stays at its one row until it's drawn.
    const words = this.box.scrollHeight
    this.box.style.height = words ? `${Math.min(words, 200)}px` : ''
    this.paintSend()
  }

  private sendState(): { can_send: boolean; problem: string | null } {
    return JSON.parse(composerInput(this.input, !!this.outbox?.busy, !!this.runner,
      this.box.value.trim() !== '' || this.images.length > 0))
  }

  private paintSend(): void {
    this.send.disabled = !this.sendState().can_send
  }

  private say(text: string, blocked = false): void {
    this.blockedSend = blocked
    this.problem.textContent = text
    this.problem.hidden = text === ''
  }

  // MARK: Doing

  private async loadOlder(): Promise<void> {
    this.older.disabled = true
    this.prepended = true
    try {
      await this.follower?.older()
    } catch {
      this.prepended = false
    } finally {
      this.older.disabled = false
    }
  }

  /// Images chosen, pasted or dropped: the ones that fit wait beside the box,
  /// and the first reason one didn't is said.
  private async take(files: File[]): Promise<void> {
    if (this.agentId || !this.writable || files.length === 0) return
    const { picked, others, unreadable } = await readImages(files, () => this.nextImage++)
    // Asked each time: the runner on the connection may be a new one.
    let limits = null
    try {
      limits = this.runner ? parseLimits(this.runner.composeLimits()) : null
    } catch {}
    const { next, said } = admit(this.images, picked, limits, this.runnerLabel)
    this.images = next
    this.drawImages()
    this.say(said || (unreadable ? IMAGE_WORDS.unreadable : picked.length === 0 && others ? IMAGE_WORDS.notAnImage : ''))
    this.paint()
  }

  /// The thumbnails of what waits, each with a button to take it out.
  private drawImages(): void {
    for (const [id, url] of this.thumbs) {
      if (this.images.some(i => i.id === id)) continue
      URL.revokeObjectURL(url)
      this.thumbs.delete(id)
    }
    this.strip.hidden = this.images.length === 0
    this.strip.replaceChildren(
      ...this.images.map(image => {
        let url = this.thumbs.get(image.id)
        if (!url) {
          url = URL.createObjectURL(new Blob([image.data as BlobPart], { type: image.mime }))
          this.thumbs.set(image.id, url)
        }
        const item = el('li', 'chat-thumb')
        const picture = el('img')
        picture.src = url
        picture.alt = image.name
        const remove = el('button', 'chat-thumb-remove')
        remove.type = 'button'
        remove.textContent = '×'
        remove.setAttribute('aria-label', `Remove ${image.name}`)
        remove.onclick = () => {
          this.images = this.images.filter(i => i.id !== image.id)
          this.drawImages()
          this.say('')
          this.paint()
        }
        item.append(picture, remove)
        return item
      }),
    )
  }

  /// Send the box's words, and the images beside it. They leave the box only
  /// once the runner has taken them, so a message that didn't go is never lost.
  private async submit(): Promise<void> {
    const state = this.sendState()
    if (state.problem) return this.say(state.problem, true)
    const outbox = this.outbox
    if (!state.can_send || !outbox) return
    const text = this.box.value
    const sent = this.images
    this.say('')
    const sending = outbox.send(text, sent, this.pasted.standing())
    this.paint()
    const done = await sending
    if (this.blockedSend) this.say('')
    if (done.ok) {
      // The person's own words stay if they went on typing meanwhile.
      if (this.box.value === text) {
        this.box.value = ''
        this.draftChanged()
      }
      // Images added while it was going wait for the next message.
      this.images = this.images.filter(i => !sent.includes(i))
      this.drawImages()
      this.stick = true
    } else if (!done.ignored) this.say(done.message)
    this.paint()
    this.box.focus({ preventScroll: true })
  }

  private async interrupt(): Promise<void> {
    if (!this.writable || !this.outbox) return
    this.stop.disabled = true
    this.say('')
    const done = await this.outbox.stop()
    if (!done.ok && !done.ignored) this.say(done.message)
    this.stop.disabled = !this.writable
  }
}
