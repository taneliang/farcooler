/// What the key commands act on that only its own screen knows (ov-2262): the list on show, the message boxes and the
/// Board's search field. Each says so here while it is there, and wiring/keys.tsx asks.
///
/// A list has a cursor, which the arrows move and Return opens. Where two columns show what is chosen beside the list,
/// the arrows open each row as they pass it (docs/mac-app.md, "Without the pointer").

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { stepRow } from '@farcooler/glacier-core/select/keys'
import { useOnShow } from './on-show'

export interface ListKeys {
  /// Moves the cursor, from the row of what is open (`opened`, its id) where that has changed. `beside`: and opens it.
  step(by: 1 | -1, opened: string | null, beside: boolean): void
  open(): void
}
export interface BoxKeys { testID: string; send(): void; focus(): void; blur(): void }

export interface Here {
  list: ListKeys | null
  /// The message box that has the keys.
  box: BoxKeys | null
}

let now: Here = { list: null, box: null }
const hearers = new Set<() => void>()
const set = (next: Partial<Here>): void => {
  now = { ...now, ...next }
  for (const hearer of [...hearers]) hearer()
}
export const keysHere = {
  read: (): Here => now,
  subscribe(hearer: () => void): () => void { hearers.add(hearer); return () => { hearers.delete(hearer) } },
  /// Every message box there is, by its testID: ⌘J goes to the chat's, which may not have the keys yet.
  boxes: new Map<string, BoxKeys>(),
  focused(box: BoxKeys): void { set({ box }) },
  blurred(box: BoxKeys): void { if (now.box === box) set({ box: null }) },
  /// The Board's search field, in the system's header.
  search: null as { focus(): void } | null,
}

/// The id a row's key ends in, or is: `ticket:t1`, `way:Plan` and a question's own id.
const isOf = (key: string, id: string): boolean => key === id || key.endsWith(`:${id}`)

/// A list's rows by their keys, and the cursor's key. It is the keys' while it is on show.
export function useListKeys({ keys, open, selectable, reveal }: {
  keys: readonly string[]
  open(index: number): void
  selectable?(key: string): boolean
  /// Scrolls the row into view.
  reveal(key: string): void
}): string | null {
  const shown = useOnShow()
  const [cursor, setCursor] = useState<string | null>(null)
  const at = useRef({ keys, open, selectable, reveal, cursor, opened: null as string | null })
  useLayoutEffect(() => { Object.assign(at.current, { keys, open, selectable, reveal, cursor }) })
  const step = useCallback((by: 1 | -1, opened: string | null, beside: boolean): void => {
    const now = at.current
    // What was opened since the last arrow, by a tap or by that arrow, is where they go on from.
    const there = opened !== now.opened && opened !== null ? now.keys.findIndex(key => isOf(key, opened)) : -1
    now.opened = opened
    const from = there >= 0 ? there : now.cursor === null ? -1 : now.keys.indexOf(now.cursor)
    const to = stepRow(now.keys, from, by, now.selectable)
    if (to < 0) return
    const key = now.keys[to]
    now.cursor = key
    setCursor(key)
    now.reveal(key)
    if (beside) now.open(to)
  }, [])
  useEffect(() => {
    if (!shown) return
    const list: ListKeys = { step, open: () => { const i = at.current.cursor === null ? -1 : at.current.keys.indexOf(at.current.cursor); if (i >= 0) at.current.open(i) } }
    set({ list })
    return () => { if (now.list === list) set({ list: null }) }
  }, [shown, step])
  return shown ? cursor : null
}
