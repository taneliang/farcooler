/// How a screen reads the store (ARCHITECTURE.md, "Selectors"): through a
/// selector, with `useSyncExternalStore`, re-rendering only when what the
/// selector returns changes by `equal`. The same pattern as the shell's
/// store (shell/store.ts), with the selector step it lacks: a Board row
/// selects its own ticket and renders when that ticket changes, not when
/// any of 1,500 do.

import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react'

import type { Press, Topic } from '../protocol/messages'
import type { Draft, State, Store } from '../store/store'

/// What every Glacier screen reads and calls, given once at the root.
/// Typed by shape, so this layer needs nothing from the sync layer's code.
export interface Glacier {
  store: Store
  sync: { want(topic: Topic): () => void; older(topic: Topic): Promise<void> }
  /// What moves with the time: `listener` once a minute, until the returned function is called.
  clock: { readonly onMinute: (listener: () => void) => () => void }
  actions: {
    answer(need: string, press: Exclude<Press, { how: 'open' }>): Promise<boolean>
    retry(ticket: string): Promise<boolean>
    say(terminal: string, text: string, pasted?: readonly string[]): Promise<boolean>
    stop(terminal: string): Promise<string | null>
    draft(workspace: string, change: Partial<Draft>): void
    reply(need: string, text: string | null): void
    activate(list: string, key: string): void
    togglePane(shown: 'docked' | 'collapsed' | 'overlay'): void
    setSheet(open: boolean): void
    dockPane(): void
    holdPane(hold: boolean): void
    setSidebarOver(open: boolean): void
    foldSidebar(folded: boolean): void
  }
}

export const GlacierContext = createContext<Glacier | null>(null)

export function useGlacier(): Glacier {
  const glacier = useContext(GlacierContext)
  // A programming error, never shown: a screen outside mountGlacier's root.
  if (!glacier) throw new Error('glacier-context-missing')
  return glacier
}

/// `select(state)`, kept while it is `equal` to what it was, so the caller
/// renders only when its slice changes.
export function useSelector<T>(select: (state: State) => T, equal: (a: T, b: T) => boolean = Object.is): T {
  const { store } = useGlacier()
  const memo = useRef<{ state: State; value: T; select: (state: State) => T } | null>(null)
  const read = (): T => {
    const state = store.read()
    const held = memo.current
    if (held && held.state === state && held.select === select) return held.value
    const value = select(state)
    if (held && equal(held.value, value)) {
      memo.current = { state, value: held.value, select }
      return held.value
    }
    memo.current = { state, value, select }
    return value
  }
  return useSyncExternalStore(store.subscribe, read, read)
}

/// Keep `topic` open while the calling screen is mounted.
export function useTopic(topic: Topic | null): void {
  const { sync } = useGlacier()
  const key = topic ? JSON.stringify(topic) : ''
  useEffect(() => {
    if (!topic) return
    return sync.want(topic)
    // The key stands for the topic: a new object with the same fields is the same topic.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync, key])
}

/// Arrays equal item by item: a list selector that recomputed to the same
/// ids keeps the old array, and the list does not render.
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
