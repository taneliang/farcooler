/// Glacier's root (ARCHITECTURE.md, "Layers"): the one place that makes the
/// store, the sync layer, the actions and the clock for a runner's transport
/// and gives them to the screens. The only Glacier module the rest of the
/// client may import.

import { CSPProvider } from '@base-ui/react/csp-provider'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { Transport } from '@farcooler/glacier-core/protocol/transport'
import { GlacierContext, type Glacier } from '@farcooler/glacier-core/select/hooks'
import { desktopOf } from './shell/desktop'
import { Navigator, type Win } from './shell/navigator'
import { Shell, type ShellProps } from './shell/Shell'
import { initialState, NO_DRAFT, Store, type Draft, type UiState } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { Clock } from '@farcooler/glacier-core/sync/clock'
import { Sync, type SyncOptions } from '@farcooler/glacier-core/sync/sync'

export interface Mounted extends Glacier {
  clock: Clock
  root: Root
  render(screen: ReactNode): void
  dispose(): void
}

export interface GlacierOptions extends SyncOptions {
  /// UI state to start from (what the app layer remembered).
  ui?: Partial<UiState>
}

/// Make a Glacier root in `host` over `transport`. One per connected runner.
export function mountGlacier(host: HTMLElement, transport: Transport, options: GlacierOptions = {}): Mounted {
  const first = initialState()
  const store = new Store(options.ui ? { ...first, ui: { ...first.ui, ...options.ui } } : first)
  const sync = new Sync(store, transport, options)
  const actions = new Actions(store, transport)
  const clock = new Clock()
  const root = createRoot(host)
  const glacier: Glacier = { store, sync, actions, clock }
  return {
    ...glacier,
    clock,
    root,
    render(screen) {
      root.render(<GlacierContext.Provider value={glacier}>{screen}</GlacierContext.Provider>)
    },
    dispose() {
      root.unmount()
      sync.dispose()
      clock.dispose()
    },
  }
}

/// What the frame remembers between visits, per viewer: how the pane and the
/// sidebar were left (ov-1751 §4, "⌘⇧J, remembered"). A convenience only:
/// storage may be blocked or empty, and the window's width then decides.
const FRAME_KEY = 'farcooler.glacier.frame'

type Remembered = { -readonly [K in 'paneHome' | 'sidebarFolded']: UiState[K] }
type Memory = Pick<Storage, 'getItem' | 'setItem'>

export function recall(storage: Memory | null): Partial<Remembered> {
  try {
    const saved = JSON.parse(storage?.getItem(FRAME_KEY) ?? 'null') as Partial<Remembered> | null
    const out: Partial<Remembered> = {}
    if (saved?.paneHome === 'docked' || saved?.paneHome === 'collapsed') out.paneHome = saved.paneHome
    if (typeof saved?.sidebarFolded === 'boolean') out.sidebarFolded = saved.sidebarFolded
    return out
  } catch {
    return {}
  }
}

/// Write the remembered fields whenever they change. Returns what stops it.
function remember(store: Store, storage: Memory | null): () => void {
  let held = store.read().ui
  return store.subscribe(() => {
    const ui = store.read().ui
    if (ui.paneHome === held.paneHome && ui.sidebarFolded === held.sidebarFolded) {
      held = ui
      return
    }
    held = ui
    try {
      storage?.setItem(FRAME_KEY, JSON.stringify({ paneHome: ui.paneHome, sidebarFolded: ui.sidebarFolded } satisfies Remembered))
    } catch {
      // Blocked storage: the choice lasts until the page closes.
    }
  })
}

/// The half-written messages, so a reload gives them back (ov-1895): by
/// workspace, the words and which of them were pasted. Files waiting beside
/// them are not kept: they are only in this page's memory.
const DRAFTS_KEY = 'farcooler.glacier.drafts'

type Kept = Pick<Draft, 'text' | 'pasted'>

function kept(storage: Memory | null): Record<string, Kept> {
  const out: Record<string, Kept> = {}
  try {
    const saved = JSON.parse(storage?.getItem(DRAFTS_KEY) ?? 'null') as Record<string, Partial<Kept> | null> | null
    for (const [workspace, draft] of Object.entries(saved ?? {})) {
      if (typeof draft?.text !== 'string' || !draft.text) continue
      const { text } = draft
      const ranges = Array.isArray(draft.pasted) ? draft.pasted : []
      out[workspace] = { text, pasted: ranges.filter(r => Number.isInteger(r?.start) && Number.isInteger(r?.end) && r.start >= 0 && r.start < r.end && r.end <= text.length) }
    }
  } catch {
    // Blocked storage, or not ours: nothing was kept.
  }
  return out
}

export const recallDrafts = (storage: Memory | null): Record<string, Draft> =>
  Object.fromEntries(Object.entries(kept(storage)).map(([workspace, draft]) => [workspace, { ...NO_DRAFT, ...draft }]))

/// Write a workspace's words whenever they change; sent or emptied, they go.
/// What is kept is read again first: another window may hold another workspace's.
function rememberDrafts(store: Store, storage: Memory | null): () => void {
  let held = store.read().ui.drafts
  return store.subscribe(() => {
    const { drafts } = store.read().ui
    if (drafts === held) return
    const changed = Object.keys(drafts).filter(id => drafts[id].text !== (held[id]?.text ?? '') || drafts[id].pasted !== held[id]?.pasted)
    held = drafts
    if (!changed.length) return
    const all = kept(storage)
    for (const id of changed) {
      const { text, pasted } = drafts[id]
      if (text) all[id] = { text, pasted }
      else delete all[id]
    }
    try {
      storage?.setItem(DRAFTS_KEY, JSON.stringify(all))
    } catch {
      // Blocked or full storage: the words last until the page closes.
    }
  })
}

const isMac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform)

export type ShellInit = Omit<ShellProps, 'nav' | 'desktop' | 'mac'> & { mac?: boolean }

export interface MountedShell extends Mounted {
  nav: Navigator
  /// Change some of what the frame was given (the workspace, the runner, first run).
  update(next: Partial<ShellInit>): void
}

/// The app's frame (shell/Shell.tsx) in `host`, over `transport`: Glacier's
/// store, sync and actions; navigation through the History API, with no
/// reload; the pane's and sidebar's mode remembered in `storage`
/// (`localStorage` unless told otherwise); the window the address is read from
/// and written to (`win`, the page's own unless told otherwise); and the desktop window's bridge
/// when the page runs inside Electron.
export function mountGlacierShell(
  host: HTMLElement,
  transport: Transport,
  init: ShellInit,
  options: GlacierOptions & { storage?: Memory | null; win?: Win } = {},
): MountedShell {
  let storage: Memory | null = null
  try {
    storage = options.storage === undefined ? window.localStorage : options.storage
  } catch {
    storage = null
  }
  const mounted = mountGlacier(host, transport, { ...options, ui: { ...recall(storage), drafts: recallDrafts(storage), ...options.ui } })
  const nav = new Navigator(options.win ?? window)
  const stopRemembering = remember(mounted.store, storage)
  const stopDrafts = rememberDrafts(mounted.store, storage)
  let current = init
  const draw = (): void => {
    mounted.render(
      <CSPProvider disableStyleElements>
        <Shell {...current} mac={current.mac ?? isMac()} nav={nav} desktop={desktopOf(window)} />
      </CSPProvider>,
    )
  }
  draw()
  return {
    ...mounted,
    nav,
    update(next) {
      current = { ...current, ...next }
      draw()
    },
    dispose() {
      stopRemembering()
      stopDrafts()
      nav.dispose()
      mounted.dispose()
    },
  }
}

export { Board, type BoardWords } from './screens/board-kit'
export { Landings, type LandingsWords } from './screens/landings-kit'
export { Plan, type PlanWords } from './screens/plan-kit'
export { Needs, type NeedsNote, type NeedsProps } from './screens/needs-kit'
export { needCount } from '@farcooler/glacier-core/select/agents'
export { orchestratorTerminal } from '@farcooler/glacier-core/select/thread'
export { Thread } from './screens/Thread'
export { Ticket, type TicketProps } from './screens/ticket-kit'
export { TerminalGone, TerminalPage, type TerminalPageProps, type TerminalShown } from './screens/TerminalPage'
export { fill, type TicketWords } from '@farcooler/glacier-core/select/ticket'
export { Orchestrator, type OrchestratorProps } from './screens/Orchestrator'
export type { ThreadWords } from '@farcooler/glacier-core/select/thread'
export { isPaste, Pasted, type Selection } from '@farcooler/glacier-core/select/pasted'
export { attribute, ELEMENTS, hostNote, parseMarkdown, safeLink, sameDestination, type Token } from './components/prose/markdown'
export type { Entity, Outcome, Repair, RowFile } from '@farcooler/glacier-core/protocol/messages'
export { startOfDay } from '@farcooler/glacier-core/sync/clock'
export { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
export { PushTransport, type Delay, type PushLink, type TopicRead } from '@farcooler/glacier-core/protocol/push'
export { parseRoute, routeUrl, type Route, type Screen } from './route/route'
export type { Changes, Page, Topic } from '@farcooler/glacier-core/protocol/messages'
export type { LandingAt, Limits, Write, WriterState } from '@farcooler/glacier-core/protocol/transport'
export type { Refusal } from '@farcooler/glacier-core/store/store'
export { Navigator, type Win } from './shell/navigator'
export { Shell, type PaneAt, type ShellProps } from './shell/Shell'
export type { CanOpen, Clock } from '@farcooler/glacier-core/select/needs'
export type { NeedsWords, ShellWords } from './shell/words'
export type { DesktopBridge } from './shell/desktop'
export { TRAFFIC_FULL, TRAFFIC_RAIL } from './shell/desktop'
