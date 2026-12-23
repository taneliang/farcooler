/// A terminal's bar (its size, who the typing goes to), why it can't be shown,
/// and the box its screen is mounted in. The web's ticket and terminal pages
/// draw it, and the app's embedded terminal (services/native
/// src/dom/GlacierTerminal.tsx, ov-2072).

import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { TerminalTold } from './ticket-terminal'

export function TerminalScreen({ bar, typing: goes, mount }: {
  /// The bar's words at a size, and what they add while what is typed reaches the terminal.
  bar(size: { columns: number; rows: number }): string
  typing: string
  /// Put the terminal in `host`; returns what takes it away. A new one mounts again.
  mount(host: HTMLElement, told: TerminalTold): () => void
}): ReactNode {
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ columns: number; rows: number } | null>(null)
  const [typing, setTyping] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => host.current ? mount(host.current, { typing: setTyping, note: setNote, size: (columns, rows) => setSize({ columns, rows }) }) : undefined, [mount])
  return (
    <div className="g-term" data-typing={typing || undefined}>
      <div className="g-term-bar">
        <span>{size && bar(size)}</span>
        {typing && <span>{goes}</span>}
      </div>
      {note && <p className="g-term-note" role="status">{note}</p>}
      <div className="g-term-host" ref={host} />
    </div>
  )
}
