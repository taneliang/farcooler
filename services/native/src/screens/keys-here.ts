/// What the key commands act on that only its own screen knows (ov-2262): the list on show, the message boxes and the
/// Board's search field. Each says so here while it is there, and wiring/keys.tsx asks.
///
/// A list has a cursor, which the arrows move and Return opens. Where two columns show what is chosen beside the list,
/// the arrows open each row as they pass it (docs/mac-app.md, "Without the pointer"). What is up over the page in React
/// Native's Modal is no route, so it says so here too: Escape closes it, and the list under it has no keys.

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
  /// Closes what is in a Modal over everything: a picture, or a sheet of the chat's.
  top: (() => void) | null
  /// The Board's search field has the keys.
  searching: boolean
}

let now: Here = { list: null, box: null, top: null, searching: false }
/// The Modals up, the newest last, each as what closes it.
const tops: (() => void)[] = []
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
  /// A Modal is up, until the returned function is called.
  cover(close: () => void): () => void {
    tops.push(close)
    set({ top: close })
    return () => {
      tops.splice(tops.indexOf(close), 1)
      set({ top: tops.at(-1) ?? null })
    }
  },
  /// Closes every Modal that is up, the newest first.
  closeTops(): void { for (const close of [...tops].reverse()) close() },
  /// The Board's search field, in the system's header.
  search: null as { focus(): void } | null,
  searching(searching: boolean): void { if (now.searching !== searching) set({ searching }) },
}

/// The id a row's key ends in, or is: `ticket:t1`, `way:Plan` and a question's own id.
const isOf = (key: string, id: string): boolean => key === id || key.endsWith(`:${id}`)

/// While `up`, what `close` closes is over everything.
export function useCover(up: boolean, close: () => void): void {
  const newest = useRef(close)
  useLayoutEffect(() => { newest.current = close })
  useEffect(() => up ? keysHere.cover(() => newest.current()) : undefined, [up])
}

/// A list's rows by their keys, and the cursor's key. It is the keys' while it is on show.
export function useListKeys({ keys, open, pass, selectable, reveal }: {
  keys: readonly string[]
  /// Return on a row.
  open(index: number): void
  /// What an arrow does to a row it passes, in two columns. `open`, where Return does no more than that.
  pass?(index: number): void
  selectable?(key: string): boolean
  /// Scrolls the row into view.
  reveal(key: string): void
}): string | null {
  const shown = useOnShow()
  const [cursor, setCursor] = useState<string | null>(null)
  const at = useRef({ keys, open, pass, selectable, reveal, cursor, opened: null as string | null })
  useLayoutEffect(() => { Object.assign(at.current, { keys, open, pass, selectable, reveal, cursor }) })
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
    if (beside) (now.pass ?? now.open)(to)
  }, [])
  useEffect(() => {
    if (!shown) return
    const list: ListKeys = { step, open: () => { const i = at.current.cursor === null ? -1 : at.current.keys.indexOf(at.current.cursor); if (i >= 0) at.current.open(i) } }
    set({ list })
    return () => { if (now.list === list) set({ list: null }) }
  }, [shown, step])
  return shown ? cursor : null
}
