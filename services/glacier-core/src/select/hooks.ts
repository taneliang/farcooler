/// How a screen reads the store (ARCHITECTURE.md, "Selectors"): through a
/// selector, with `useSyncExternalStore`, re-rendering only when what the
/// selector returns changes by `equal`. The same pattern as the shell's
/// store (shell/store.ts), with the selector step it lacks: a Board row
/// selects its own ticket and renders when that ticket changes, not when
/// any of 1,500 do.

import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react'

import type { Repair, RowFile, Sends, Topic } from '../protocol/messages'
import type { Attachable, Attachment, LandingAt, Over, PlanWrite } from '../protocol/transport'
import type { Deliver, Draft, Outgoing, Refusal, State, Store } from '../store/store'

/// A picture a thread draws: its bytes, and its own size once it has been drawn.
export interface Picture {
  readonly blob: Blob
  size?: { width: number; height: number }
}

/// What every Glacier screen reads and calls, given once at the root.
/// Typed by shape, so this layer needs nothing from the sync layer's code.
export interface Glacier {
  store: Store
  sync: {
    want(topic: Topic): () => void
    older(topic: Topic): Promise<void>
    readonly files: {
      held(terminal: string, file: RowFile): Picture | null
      picture(terminal: string, file: RowFile, gone: AbortSignal): Promise<Picture>
      download(terminal: string, file: RowFile): Promise<Blob>
      forget(terminal: string, file: RowFile): void
    }
  }
  /// What moves with the time: `listener` once a minute, until the returned function is called.
  clock: { readonly onMinute: (listener: () => void) => () => void }
  actions: {
    answer(need: string, press: Sends): Promise<boolean>
    retry(ticket: string): Promise<boolean>
    say(terminal: string, text: string, pasted?: readonly string[], files?: readonly Attachment[], unheard?: () => void, waiting?: (on: boolean) => void, over?: Over): Promise<string | null>
    /// A message can go in place of a draft left in the agent's box, and that draft or why it can't be read (ov-2235).
    canGoOver(): boolean
    boxDraft(terminal: string): Promise<{ words: string } | { why: string }>
    /// The app's messages between their box and the thread (ov-2236).
    post(key: string, message: Pick<Outgoing, 'text' | 'files'>, to: string, deliver: Deliver, box?: Partial<Draft>): void
    postAgain(key: string, id: string, to: string, deliver: Deliver): void
    refusedAgain(key: string, id: string, why: string): void
    takeBack(key: string, id: string): void
    remove(key: string, id: string): void
    /// Keep `ui.viewing` for `terminal` while this device's hold on its input moves; returns what stops it.
    watchWriter(terminal: string): () => void
    attach(workspace: string, files: readonly Attachable[]): Promise<void>
    detach(workspace: string, id: number): void
    open(row: string, on: boolean): void
    stop(terminal: string): Promise<string | null>
    note(ticket: string, runner: string, text: string, unheard?: () => void): Promise<string | null>
    seen(workspace: string, ticket: string, through: number): void
    chatRead(workspace: string, at: number): void
    terminal(write: { action: 'rename'; terminal: string; name: string } | { action: 'close'; terminal: string }): Promise<string | null>
    restart(terminal: string): Promise<void>
    startOrchestrator(workspace: string, agent: string): Promise<void>
    startAgent(ticket: string, agent: string): Promise<void>
    repairs(at: LandingAt, failed: boolean): Promise<readonly Repair[] | null>
    repair(at: LandingAt, repair: Repair | null, unconfirmed: string, reason?: string): Promise<boolean>
    plan(write: PlanWrite): Promise<Refusal | null>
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
///
/// Each selector is compared with its own last answer. A render that makes a
/// new selector (the Board's lines once its tab is known) commits before React
/// hands the store's listener that selector, in the passive effects after; a
/// store write from an earlier effect (that tab's topic opening) still asks
/// the old one. Compared with the new one's answer, the old answer looked like
/// a change, and the screen drew again for nothing, its lines worked out twice
/// (ov-1834). A new selector is compared with the last answer of any.
export function useSelector<T>(select: (state: State) => T, equal: (a: T, b: T) => boolean = Object.is): T {
  const { store } = useGlacier()
  const answers = useRef<WeakMap<(state: State) => T, { state: State; value: T }> | null>(null)
  const last = useRef<{ value: T } | null>(null)
  const read = (): T => {
    const state = store.read()
    const mine = (answers.current ??= new WeakMap()).get(select)
    if (mine?.state === state) return mine.value
    const value = select(state)
    const before = mine ?? last.current
    const kept = before && equal(before.value, value) ? before.value : value
    answers.current.set(select, { state, value: kept })
    last.current = { value: kept }
    return kept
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
