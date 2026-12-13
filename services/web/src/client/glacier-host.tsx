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
///
/// Only Glacier's frame is drawn (ov-1778): the old app's footer, nav row and
/// Terminals list are gone, and what they held is in the frame's places. The
/// runner in the sidebar's foot opens its sheet (health, switch runner, Add
/// Runner, Devices); Settings (⌘,) opens the account's (who, Account, Saved
/// Copies, Web Push, Sign Out); one line under Agents opens the lost
/// terminals; Workflow Runs, Commands and New Terminal are in the palette.

import { useCallback, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { Board, mountGlacierShell, Orchestrator, PushTransport, type BoardWords, type Entity, type MountedShell, type Navigator, type PaneAt, type Refusal, type Route, type Screen, type ShellWords, type ThreadWords } from './glacier/app'
import { runnerLink, type LinkedRunner, type Projections } from './glacier-link'
import { LegacyPage, LegacyPane, legacyTools, RunnerSheet } from './shell/shell'
import { shell as legacy, type ShellState, type ShellStore } from './shell/store'
import { age } from './needs'
import { answerRefusal } from './needs-present'
import { sendFailure } from './chat-copy'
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
  /// The Board's (ov-1756): its words as JSON text, and a row's age. Without
  /// them (a browser check's harness of the old pages) the old Board shows.
  board?: { words(): string; age(at: number, now: number): string }
  store?: ShellStore
}

type Spoken = Omit<ShellWords, 'count' | 'lost' | 'thread'> & { count: string; lost: string; thread?: ShellWords['thread'] }

/// No words yet: every label empty, so nothing is drawn that the core has not said.
function silent(): ShellWords {
  const none = (): string => ''
  const keys = ['palette', 'composer', 'pane', 'sidebar', 'workspace', 'back', 'settings', 'help', 'region', 'go'] as const
  return {
    sidebar: '', page: '', pane: '', skip: '',
    screens: { home: '', needs: '', board: '', plan: '', landings: '' },
    search: '', agents: '', settings: '', keyboard: '', orchestrator: '', foldPane: '', openPane: '', dockPane: '', closePane: '',
    hideSidebar: '', showSidebar: '', switchWorkspace: '', back: '', tabBar: '',
    palette: { go: '', agents: '', workspaces: '', window: '', openWorkspace: '', focusComposer: '', tools: '' },
    help: { title: '', close: '' },
    keys: Object.fromEntries(keys.map(key => [key, none()])) as ShellWords['keys'],
    runner: '',
    lost: none,
    count: none,
    thread: {
      thread: '', composer: '', send: '', stop: '', older: '', reply: '', openOnNeeds: '', openLanding: '', notSent: '', noOrchestrator: '',
      firstRun: { intro: '', prompt: '', asks: [] },
    } satisfies ThreadWords,
  }
}

export function wordsFrom(json: string): ShellWords {
  const spoken = JSON.parse(json) as Spoken
  const fill = (words: string) => (n: number) => words.replace('{n}', String(n))
  // Words without the pane's (an older core) leave the pane silent rather than take the frame down.
  return { ...spoken, thread: spoken.thread ?? silent().thread, count: fill(spoken.count), lost: fill(spoken.lost) }
}

/// What a legacy state says to the frame.
function initFor(state: ShellState): {
  workspaces: { id: string; label: string }[]; workspace: string; runner: { label: string; detail: string }; bare: boolean
  legacy: boolean; current: Screen | null; firstRun: boolean; lost: number; tools: ReturnType<typeof legacyTools>
} {
  return {
    workspaces: state.spaces.map(space => ({ id: space.id, label: space.label })),
    workspace: state.space ?? '',
    runner: { label: state.runner.label, detail: [state.runner.health, state.runner.runtime].filter(Boolean).join(' · ') },
    bare: state.screen !== 'work',
    // The old pages show something the URL doesn't name a screen of the frame's for (a terminal, Engine,
    // Workflow, a card) whenever it has no `view`; the frame then draws the page, not the orchestrator.
    legacy: state.screen === 'work',
    // What the sidebar lights for that page (ov-1778): the Engine is Landings until Landings is drawn; a terminal,
    // Workflow Runs and a card stand for no screen.
    current: state.page === 'engine' ? 'landings' : null,
    // First run is a workspace with nothing in it yet: no orchestrator and no terminals. It takes over only the
    // landing, which is the Board (app.ts, ov-1778). Shell.tsx reads the rest from the URL as it moves (`terminal`,
    // `view`, `ticket`), so a terminal opened from a link or Back shows at once, and so does another screen.
    firstRun: state.screen === 'work' && !state.orchestrator && !state.hasTerminals && (state.page === 'board' || state.page === 'terminals'),
    lost: state.lost,
    tools: legacyTools(state),
  }
}

/// Open one of the sheets in index.html (Settings, the runner's, the lost terminals'). Its Close button, a terminal
/// it lists, a lost terminal's Recover, a runner's Set Up and a control that opens another dialog (Account, Saved
/// Copies) close it: what they open is on the page, and a sheet left over it would cover it (ov-1778).
function openSheet(id: string): void {
  const sheet = document.getElementById(id)
  if (!(sheet instanceof HTMLDialogElement) || sheet.open) return
  sheet.onclick = event => {
    if ((event.target as Element | null)?.closest('[data-close], a[href], .lost-terminal button, .unenrolled-list button, #show-account, #show-saved-copies')) sheet.close()
  }
  sheet.showModal()
}

/// A palette command of the app's own (`legacyTools`).
function runTool(store: ShellStore, id: string): void {
  if (id === 'start') store.handlers.startWork()
  else if (id === 'orchestrator' || id === 'workflow' || id === 'engine' || id === 'commands') store.handlers.tool(id)
  else if (id === 'runner') openSheet('runner-sheet')
  else if (id === 'add-runner') store.handlers.addRunner()
  else if (id === 'devices') store.handlers.devices()
  else if (id === 'lost') openSheet('lost-sheet')
}

/// What the Board draws with, read once the wasm module has loaded.
interface BoardDeps {
  title: string
  words: BoardWords
  age(ms: number): string
}

/// The page slot: the old pages, which move to follow the frame's route.
/// The Board's list is Glacier's own (ov-1756); a ticket opened on it is
/// still the old page's (ov-1757).
function FramePage({ route, store, phone, board, nav }: {
  route: Route; store: ShellStore; phone: boolean; board(): BoardDeps | null; nav(): Navigator
}): ReactNode {
  const first = useRef(true)
  const { screen, ticket } = route
  // A URL that names no view is a page the frame has no screen for (a terminal): the old pages are already showing it.
  // Its route still reads as the landing's screen, so leaving it for that screen (Board, from a terminal) changes
  // only whether a view is named, and that must move the old pages too (ov-1778).
  const named = new URL(location.href).searchParams.get('view') !== null
  useEffect(() => {
    // The first draw is the page the history restored, not a move.
    if (first.current) {
      first.current = false
      return
    }
    if (!named) return
    store.handlers.follow(screen, ticket)
  }, [screen, ticket, named, store])
  const glacierBoard = (state: ShellState): ReactNode => {
    const deps = state.page === 'board' && !ticket && state.space ? board() : null
    if (!deps || !state.space) return null
    return <Board workspace={state.space} title={deps.title} words={deps.words} tab={route.tab} phone={phone} age={deps.age}
      onTab={tab => nav().go({ ...route, tab })} onOpen={id => nav().go({ ...route, ticket: id })} />
  }
  // The runner's sheet is a dialog outside the frame (index.html); its body follows the store from here.
  const body = document.getElementById('runner-sheet-body')
  const close = (): void => (document.getElementById('runner-sheet') as HTMLDialogElement | null)?.close()
  return <>
    <LegacyPage store={store} screen={glacierBoard} onSettings={() => openSheet('settings')} />
    {body && createPortal(<RunnerSheet store={store} close={close} />, body)}
  </>
}

/// The pane slot: the orchestrator pane (ov-1743). While the old pages hold a
/// split (a second terminal beside the page, which ov-1751 moves to a ticket's
/// Terminal tab with ov-1760), that split is the pane's.
function FramePane({ at, store, words }: { at: PaneAt; store: ShellStore; words: ShellWords }): ReactNode {
  const split = useSyncExternalStore(store.subscribe, () => store.read().split)
  // The old Needs You page, reached by a URL that names no `view` (its sidebar link, a card's Details): the frame's
  // route reads that as the Board, but the page lists every question.
  const oldNeeds = useSyncExternalStore(store.subscribe, () => store.read().screen === 'work' && store.read().page === 'needs')
  // An old card (a Needs You item's Details, a plan ticket) carries that item's own answers, the first of them the
  // window's one primary (ov-1510), so no question in the pane takes it while one is open.
  const oldCard = useSyncExternalStore(store.subscribe, () => store.read().screen === 'work' && store.read().page === 'ticket')
  // Reconnect and Recover are the filled action while they show (shell.tsx), ahead of any question.
  const recovering = useSyncExternalStore(store.subscribe, () => store.read().linkLost || (store.read().page === 'terminals' && store.read().terminalLost))
  const onPrimary = useCallback((held: boolean) => store.set({ paneAsks: held }), [store])
  const { route, open } = at
  // A question is open on Needs you while that page shows it: the whole list, or the ticket it names.
  const openOnNeeds = useCallback((need: Entity<'need'>) =>
    route.screen === 'needs' ? !route.ticket || route.ticket === need.ticket : oldNeeds, [route, oldNeeds])
  const onOpenNeeds = useCallback((need: Entity<'need'>) => open({ ...route, screen: 'needs', ticket: need.ticket ?? null, tab: null }), [route, open])
  const onOpenLanding = useCallback((landing: Entity<'landing'>) => open({ ...route, screen: 'landings', ticket: landing.ticket ?? null, tab: null }), [route, open])
  const onOpenAgent = useCallback((agent: Entity<'agent'>) => {
    if (agent.ticket) open({ ...route, ticket: agent.ticket })
    else store.handlers.openTerminal(agent.terminal)
  }, [route, open, store])
  const ago = useCallback((ms: number) => age(ms, Date.now()), [])
  // In the words the old Needs You says it in (needs-present.ts, the core's).
  const notTaken = useCallback((r: Refusal) => answerRefusal({ word: r.error, code: r.code, what: r.what }, store.read().runner.label, ''), [store])
  // In the words the old chat said it in (chat-copy.ts).
  const notStopped = useCallback((word: string) => sendFailure(word, store.read().runner.label, 'stop'), [store])
  if (split) return <LegacyPane store={store} />
  return <Orchestrator workspace={at.workspace} words={words.thread} label={words.orchestrator} openOnNeeds={openOnNeeds} pagePrimary={oldCard || recovering} onPrimary={onPrimary} onOpenNeeds={onOpenNeeds}
    onOpenLanding={onOpenLanding} onOpenAgent={onOpenAgent} age={ago} notTaken={notTaken} notStopped={notStopped} />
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
  // The words the pane draws with: silent until the core's arrive with the wasm module.
  let current = silent()
  let boardDeps: BoardDeps | null = null
  // The Board's words come with the wasm module; until it loads there is no Board to draw.
  const board = (): BoardDeps | null => {
    if (!deps.board) return null
    const { words: boardWords, age } = deps.board
    try {
      boardDeps ??= {
        title: wordsFrom(deps.words()).screens.board,
        words: JSON.parse(boardWords()) as BoardWords,
        age: ms => age(ms, Date.now()),
      }
    } catch { /* not loaded yet */ }
    return boardDeps
  }
  // The page asks for `mounted.nav` only when a row or a tab is chosen, long after this returns.
  const mounted: MountedShell = mountGlacierShell(host, transport, {
    ...initFor(store.read()),
    words: silent(),
    mac: undefined,
    page: (route, phone) => <FramePage route={route} store={store} phone={phone} board={board} nav={() => mounted.nav} />,
    pane: (_mode, at) => <FramePane at={at} store={store} words={current} />,
    onWorkspace: id => store.handlers.pickSpace(id),
    onSettings: () => openSheet('settings'),
    onRunner: () => openSheet('runner-sheet'),
    onLost: () => openSheet('lost-sheet'),
    onTool: id => runTool(store, id),
    // The Agents list's orchestrator puts it back in the pane when nothing is there (a split closed).
    onOrchestrator: () => { if (!store.read().split) store.handlers.tool('orchestrator') },
    onShell: terminal => store.handlers.openTerminal(terminal),
  })
  let spoken = false
  let held = ''
  let page = store.read().page
  let runtime = store.read().runner.runtime
  let linked: ReturnType<typeof runnerLink> | null = null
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
          current = say.words ?? current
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
    // The runner's health moved (tmux out of reach, then back): its terminals may have too, with no event to say so.
    if (state.runner.runtime !== runtime) {
      runtime = state.runner.runtime
      linked?.reread()
    }
    // The lost terminals' sheet lists nothing once the last is recovered (here or from another window), and the sidebar's
    // line that opened it is gone: an open sheet with only its sentence left would cover the page (ov-1778).
    if (state.lost === 0) {
      const sheet = document.getElementById('lost-sheet')
      if (sheet instanceof HTMLDialogElement && sheet.open) sheet.close()
    }
    hold()
  })
  // "Landed today" turns over at local midnight, with nothing read (ov-1784).
  const stopDay = mounted.clock.onNewDay(() => transport.reproject())
  let front: LinkedRunner | null = null
  const beside = new Map<string, LinkedRunner>()
  const link = (): void => {
    if (!front) return
    linked = runnerLink(front, deps.projections, [...beside.values()])
    transport.connect(linked)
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
      stopDay()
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
