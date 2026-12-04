/// A ticket's card over a terminal (ov-1613): resting the pointer on a key in
/// the output shows its title, status and a link; Tickets on Screen
/// (Alt+Shift+J) lists the same for every key showing, for the keyboard. Both
/// work whether this browser may type in the terminal or only watch it.
///
/// Which words are keys, and every sentence here, come from the Rust core.

import type { Terminal } from '@xterm/xterm'

import type { Hit } from './ticket-book'
import { logicalLine, mayHoldKey, spanCells, unitAt, visibleLines, type Line } from './ticket-text'

export interface TicketWords {
  list: string
  card: string
  open: string
  close: string
  reading: string
  empty: string
  failed: string
}

export interface TicketPort {
  words: TicketWords
  hits(lines: string[]): Promise<Hit[]>
  href(hit: Hit): string
  open(hit: Hit): void
}

/// How long the pointer rests on a key before its card shows.
const REST_MS = 350
/// How long a card stays once the pointer leaves it and its key, so the
/// pointer can travel from one to the other.
const LINGER_MS = 300

interface Shown {
  root: HTMLElement
  /// The hovered key: the line it is on and where, to know it is still there.
  at: { row: number; start: number; text: string } | null
}

interface Rect { left: number; top: number; bottom: number }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

export class TicketCards {
  private shown: Shown | null = null
  /// The key under the pointer, shown or waiting to be.
  private under = ''
  private resting = 0
  private leaving = 0
  private asked = 0
  private readonly listeners = new AbortController()
  private readonly watching: { dispose(): void }[]

  constructor(
    private readonly host: HTMLElement,
    private readonly term: Terminal,
    private readonly port: TicketPort,
  ) {
    const options = { signal: this.listeners.signal }
    host.addEventListener('pointermove', event => this.move(event), options)
    host.addEventListener('pointerleave', () => this.leave(), options)
    // A press anywhere but on the card puts it away.
    document.addEventListener('pointerdown', event => {
      if (!this.shown?.root.contains(event.target as Node)) this.close()
    }, { ...options, capture: true })
    // Ahead of the terminal, which would otherwise send Escape to the runner.
    document.addEventListener('keydown', event => this.escape(event), { ...options, capture: true })
    window.addEventListener('resize', () => this.close(), options)
    this.watching = [
      term.onScroll(() => this.moved()),
      term.onWriteParsed(() => this.moved()),
      term.onResize(() => this.close()),
    ]
  }

  dispose(): void {
    this.close()
    this.listeners.abort()
    for (const watch of this.watching) watch.dispose()
  }

  close(): void {
    clearTimeout(this.resting)
    this.stay()
    this.asked++
    this.under = ''
    const shown = this.shown
    this.shown = null
    if (!shown) return
    const focused = shown.root.contains(document.activeElement)
    shown.root.remove()
    if (focused && this.host.getClientRects().length) this.term.focus()
  }

  /// Tickets on Screen: every key showing, as links, with focus on the first.
  /// Asked again while it is up, it closes.
  async list(): Promise<void> {
    if (this.shown && !this.shown.at) return this.close()
    this.close()
    const asked = this.asked
    const words = this.port.words
    const root = this.panel(words.list, 'ticket-list')
    const head = el('header', 'ticket-head')
    const close = el('button', 'quiet', words.close)
    close.type = 'button'
    close.onclick = () => this.close()
    head.append(el('h2', '', words.list), close)
    const note = el('p', 'ticket-note', words.reading)
    note.setAttribute('role', 'status')
    root.append(head, note)
    root.addEventListener('keydown', event => this.arrows(event, root))
    root.addEventListener('focusout', event => {
      if (event.relatedTarget && !root.contains(event.relatedTarget as Node)) this.close()
    })
    this.shown = { root, at: null }
    const anchor = () => {
      const box = this.host.getBoundingClientRect()
      this.place(root, { left: box.left + 8, top: box.top + 8, bottom: box.top + 8 })
    }
    anchor()
    // Held here while the tickets are read, so no key reaches the runner.
    close.focus()
    const buffer = this.term.buffer.active
    const lines = visibleLines(buffer, this.term.cols, buffer.viewportY, this.term.rows)
      .map(line => line.text).filter(text => mayHoldKey(text))
    let hits: Hit[] = []
    try {
      if (lines.length) hits = await this.port.hits(lines)
    } catch {
      if (asked === this.asked) {
        note.textContent = words.failed
        anchor()
      }
      return
    }
    if (asked !== this.asked) return
    const once = [...new Map(hits.map(hit => [hit.key, hit])).values()]
    if (!once.length) note.textContent = words.empty
    else {
      const items = el('ul', 'ticket-items')
      for (const hit of once) {
        const item = el('li', '')
        const link = this.link(hit, 'ticket-item')
        link.append(...this.describe(hit))
        item.append(link)
        items.append(item)
      }
      note.replaceWith(items)
      items.querySelector('a')!.focus()
    }
    anchor()
  }

  private move(event: PointerEvent): void {
    if (event.pointerType === 'touch' || event.buttons || (this.shown && !this.shown.at)) return
    const found = this.pointed(event)
    if (!found || !mayHoldKey(found.line.text, found.unit)) return this.leave()
    const { line, unit, row } = found
    let start = unit
    while (start > 0 && /[A-Za-z0-9-]/.test(line.text[start - 1]!)) start--
    const under = `${line.row}:${start}:${line.text}`
    this.stay()
    if (under === this.under) return
    clearTimeout(this.resting)
    this.under = under
    const asked = ++this.asked
    this.resting = window.setTimeout(() => void this.rest(line, unit, row, asked), REST_MS)
  }

  /// The character under the pointer.
  private pointed(event: PointerEvent): { line: Line; unit: number; row: number } | null {
    const screen = this.host.querySelector('.xterm-screen')?.getBoundingClientRect()
    if (!screen?.width || !screen.height) return null
    const column = Math.floor((event.clientX - screen.left) / (screen.width / this.term.cols))
    const row = Math.floor((event.clientY - screen.top) / (screen.height / this.term.rows))
    if (column < 0 || column >= this.term.cols || row < 0 || row >= this.term.rows) return null
    const buffer = this.term.buffer.active
    const line = logicalLine(buffer, this.term.cols, buffer.viewportY + row)
    if (!line) return null
    const unit = unitAt(line, buffer.viewportY + row, column)
    return unit < 0 ? null : { line, unit, row: buffer.viewportY + row }
  }

  private async rest(line: Line, unit: number, row: number, asked: number): Promise<void> {
    let hits: Hit[]
    try {
      hits = await this.port.hits([line.text])
    } catch {
      // Nothing to show; the next rest asks again. Tickets on Screen says why.
      if (asked === this.asked) this.under = ''
      return
    }
    if (asked !== this.asked || !this.host.getClientRects().length) return
    const hit = hits.find(h => unit >= h.start && unit < h.start + h.length)
    // Whatever was up belonged to the key the pointer came from.
    this.shown?.root.remove()
    this.shown = null
    if (!hit) return
    const words = this.port.words
    const root = this.panel(`${words.card} ${hit.key}`, 'ticket-card')
    const link = this.link(hit, 'ticket-open')
    link.textContent = words.open
    root.append(...this.describe(hit), link)
    root.addEventListener('pointerenter', () => this.stay())
    root.addEventListener('pointerleave', () => this.leave())
    this.shown = { root, at: { row: line.row, start: hit.start, text: line.text } }
    // Under the row of the key the pointer is on, from where the key begins
    // there.
    const { first, last } = spanCells(line, hit.start, hit.length)
    const from = first.row === row ? first : last.row === row ? { ...last, column: 0 } : first
    const screen = this.host.querySelector('.xterm-screen')!.getBoundingClientRect()
    const top = screen.top + (row - this.term.buffer.active.viewportY) * (screen.height / this.term.rows)
    this.place(root, {
      left: screen.left + from.column * (screen.width / this.term.cols),
      top,
      bottom: top + screen.height / this.term.rows,
    })
  }

  private leave(): void {
    clearTimeout(this.resting)
    if (!this.shown) {
      this.under = ''
      this.asked++
      return
    }
    if (!this.shown.at) return
    this.under = ''
    this.asked++
    // Counted from when the pointer left, however much it moves after.
    this.leaving ||= window.setTimeout(() => {
      this.leaving = 0
      if (!this.shown?.root.contains(document.activeElement)) this.close()
    }, LINGER_MS)
  }

  private stay(): void {
    clearTimeout(this.leaving)
    this.leaving = 0
  }

  /// Output arrived or the view scrolled: a card whose key moved goes.
  private moved(): void {
    const at = this.shown?.at
    if (!at) return
    const buffer = this.term.buffer.active
    const visible = at.row >= buffer.viewportY - 1 && at.row < buffer.viewportY + this.term.rows
    if (!visible || logicalLine(buffer, this.term.cols, at.row)?.text !== at.text) this.close()
  }

  private escape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !this.shown) return
    // A hover card over a terminal being typed in closes, and the program in
    // the terminal still gets its Escape. Anywhere else the card takes it, so
    // it doesn't also close the page behind.
    if (!(event.target instanceof Node && this.host.contains(event.target))) {
      event.preventDefault()
      event.stopPropagation()
    }
    this.close()
  }

  private arrows(event: KeyboardEvent, root: HTMLElement): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const links = [...root.querySelectorAll<HTMLAnchorElement>('a')]
    if (!links.length) return
    event.preventDefault()
    const at = links.indexOf(document.activeElement as HTMLAnchorElement)
    const next = at < 0 ? 0 : (at + (event.key === 'ArrowDown' ? 1 : links.length - 1)) % links.length
    links[next]!.focus()
  }

  private panel(label: string, className: string): HTMLElement {
    const root = el('div', className)
    root.classList.add('ticket-panel')
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-label', label)
    return root
  }

  private describe(hit: Hit): HTMLElement[] {
    return [
      el('span', 'ticket-meta', [hit.key, hit.status].filter(Boolean).join(' · ')),
      el('strong', 'ticket-title', hit.title),
    ]
  }

  private link(hit: Hit, className: string): HTMLAnchorElement {
    const link = el('a', className)
    link.href = this.port.href(hit)
    link.onclick = event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      this.close()
      this.port.open(hit)
    }
    return link
  }

  /// Under `anchor`, or over it without room below, and always on screen. Set
  /// through the style object, which the page's `style-src 'self'` allows.
  private place(root: HTMLElement, anchor: Rect): void {
    if (!root.isConnected) document.body.append(root)
    const box = root.getBoundingClientRect()
    const edge = 8
    const left = Math.max(edge, Math.min(anchor.left, document.documentElement.clientWidth - box.width - edge))
    let top = anchor.bottom + 4
    if (top + box.height > window.innerHeight - edge) top = anchor.top - box.height - 4
    top = Math.max(edge, Math.min(top, window.innerHeight - box.height - edge))
    root.style.left = `${left}px`
    root.style.top = `${top}px`
  }
}
