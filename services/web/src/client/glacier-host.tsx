/// Mounts Glacier's frame as the app's shell (ov-1742): the sidebar with the
/// Agents list, the keyboard map, the palette and navigation without a
/// reload, in the Electron window and the browser alike. The old pages that
/// Glacier does not draw yet (status and enrollment, Terminals, Needs You,
/// the Board, the Plan, the old orchestrator pane) are hosted in the frame's
/// page and pane slots (shell/shell.tsx) until each moves over (ov-1760).
///
/// The old `ShellStore` is still what app.ts writes. This reads it to tell the
/// frame what it needs (the workspaces, the runner, whether there is a
/// workspace to show at all), and the frame's moves are handed back through
/// its handlers (`follow`, `pickSpace`, `openTerminal`).
///
/// The frame's own words come from the core (`glacierWords`), loaded with the
/// wasm module; until then the frame has none to draw, and draws only the page.

import { useEffect, useRef, type ReactNode } from 'react'

import { mountGlacierShell, PushTransport, type MountedShell, type Route, type ShellWords } from './glacier/app'
import { runnerLink, type LinkedRunner, type Projections } from './glacier-link'
import { LegacyPage, LegacyPane } from './shell/shell'
import { shell as legacy, type ShellState, type ShellStore } from './shell/store'
import { URL_MOVED } from './url-moves'

export interface Frame {
  /// Read the Agents list and Needs you from `runner`; it replaces the one before.
  connect(runner: LinkedRunner): void
  /// Count the asks of a runner connected behind the one in front; `id` names
  /// it, so its replacement after a reconnect takes its place.
  join(id: string, runner: LinkedRunner): void
  dispose(): void
}

export interface FrameDeps {
  projections: Projections
  /// The core's words for the frame, as JSON text (wasm must be loaded).
  words(): string
  store?: ShellStore
}

type Spoken = Omit<ShellWords, 'count'> & { count: string }

/// No words yet: every label empty, so nothing is drawn that the core has not said.
function silent(): ShellWords {
  const none = (): string => ''
  const keys = ['palette', 'composer', 'pane', 'sidebar', 'workspace', 'back', 'settings', 'help', 'region', 'go'] as const
  return {
    sidebar: '', page: '', pane: '', skip: '',
    screens: { home: '', needs: '', board: '', plan: '', landings: '' },
    search: '', agents: '', settings: '', keyboard: '', orchestrator: '', foldPane: '', openPane: '', dockPane: '', closePane: '',
    hideSidebar: '', showSidebar: '', switchWorkspace: '', back: '', tabBar: '',
    palette: { go: '', agents: '', workspaces: '', window: '', openWorkspace: '', focusComposer: '' },
    help: { title: '', close: '' },
    keys: Object.fromEntries(keys.map(key => [key, none()])) as ShellWords['keys'],
    count: none,
  }
}

export function wordsFrom(json: string): ShellWords {
  const spoken = JSON.parse(json) as Spoken
  return { ...spoken, count: n => spoken.count.replace('{n}', String(n)) }
}

/// What a legacy state says to the frame.
function initFor(state: ShellState): { workspaces: { id: string; label: string }[]; workspace: string; runner: { label: string; detail: string }; bare: boolean; legacy: boolean; firstRun: boolean } {
  return {
    workspaces: state.spaces.map(space => ({ id: space.id, label: space.label })),
    workspace: state.space ?? '',
    runner: { label: state.runner.label, detail: state.runner.health },
    bare: state.screen !== 'work',
    // The old pages show something the URL doesn't name a screen of the frame's for (Terminals, Engine,
    // Workflow, a card) whenever it has no `view`; the frame then draws the page, not the orchestrator.
    legacy: state.screen === 'work',
    // First run is a workspace with nothing in it yet: no orchestrator and no terminals. It takes over only the
    // landing: the Terminals page (the app's fallback route, app.ts) with no terminal named. Shell.tsx reads the rest
    // from the URL as it moves (`terminal`, `view`), so a terminal opened from a link or Back shows at once; a card,
    // Engine or Workflow page stays up. A workspace with terminals keeps its landing: the old Terminals page holds
    // what the frame has no place for yet (the runner's health, Commands, Devices; ov-1760), and the pane hid it.
    firstRun: state.screen === 'work' && !state.orchestrator && !state.hasTerminals && state.page === 'terminals',
  }
}

/// The page slot: the old pages, which move to follow the frame's route.
function FramePage({ route, store }: { route: Route; store: ShellStore }): ReactNode {
  const first = useRef(true)
  const { screen, ticket } = route
  useEffect(() => {
    // The first draw is the page the history restored, not a move.
    if (first.current) {
      first.current = false
      return
    }
    // A URL that names no view is a page the frame has no screen for
    // (Terminals): the old pages are already showing it.
    if (new URL(location.href).searchParams.get('view') === null) return
    store.handlers.follow(screen, ticket)
  }, [screen, ticket, store])
  return <LegacyPage store={store} />
}

export function mountFrame(host: HTMLElement, deps: FrameDeps): Frame {
  const store = deps.store ?? legacy
  const transport = new PushTransport({
    after: (run, ms) => {
      const timer = window.setTimeout(run, ms)
      return () => window.clearTimeout(timer)
    },
  })
  const words = (): ShellWords => { try { return wordsFrom(deps.words()) } catch { return silent() } }
  const mounted: MountedShell = mountGlacierShell(host, transport, {
    ...initFor(store.read()),
    words: silent(),
    mac: undefined,
    page: route => <FramePage route={route} store={store} />,
    pane: () => <LegacyPane store={store} />,
    onWorkspace: id => store.handlers.pickSpace(id),
    onSettings: () => document.getElementById('show-account')?.click(),
    onShell: terminal => store.handlers.openTerminal(terminal),
  })
  let spoken = false
  let held = ''
  let page = store.read().page
  // ov-1751 §4: a terminal wants its columns, so the pane folds to its rail while the old Terminals page is on screen.
  // A split's second leaf sits in the pane's slot, so the pane stays open while there is one.
  const hold = (): void => mounted.actions.holdPane(store.read().screen === 'work' && store.read().page === 'terminals' && !store.read().split)
  hold()
  // The old pages moved the URL (opening a terminal names it with `terminal=`, which the store may not see): the frame looks again.
  const moved = (): void => mounted.nav.sync()
  window.addEventListener(URL_MOVED, moved)
  const stop = store.subscribe(() => {
    const state = store.read()
    const next = initFor(state)
    const key = JSON.stringify(next)
    if (key !== held || !spoken) {
      held = key
      // The core's words arrive with the wasm module, which has loaded by
      // the time anything but the sign-in screens is shown.
      let say: Partial<{ words: ShellWords }> = {}
      if (!spoken) {
        try {
          say = { words: words() }
          spoken = true
        } catch { /* not loaded yet */ }
      }
      mounted.update({ ...next, ...say })
    }
    // The old pages moved the URL themselves (Back, opening a terminal): the frame looks again.
    if (state.page !== page) {
      page = state.page
      mounted.nav.sync()
    }
    hold()
  })
  let front: LinkedRunner | null = null
  const beside = new Map<string, LinkedRunner>()
  const link = (): void => {
    if (front) transport.connect(runnerLink(front, deps.projections, [...beside.values()]))
  }
  return {
    connect(runner) {
      front = runner
      link()
    },
    join(id, runner) {
      beside.set(id, runner)
      link()
    },
    dispose() {
      window.removeEventListener(URL_MOVED, moved)
      stop()
      mounted.dispose()
    },
  }
}

/// The page's one frame, for app.ts: mounted at boot, and given each runner
/// as it connects (the first, and each that replaces a lost one). What it
/// holds is in the closure, not at module level.
function oneFrame(): { mount(host: HTMLElement, deps: FrameDeps): void; connect(runner: LinkedRunner): void; join(id: string, runner: LinkedRunner): void } {
  let mounted: Frame | null = null
  return {
    mount(host, deps) {
      mounted ??= mountFrame(host, deps)
    },
    connect(runner) {
      mounted?.connect(runner)
    },
    join(id, runner) {
      mounted?.join(id, runner)
    },
  }
}

export const frame = Object.freeze(oneFrame())
