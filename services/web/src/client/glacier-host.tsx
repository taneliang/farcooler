/// Mounts Glacier's frame as the app's shell (ov-1742): the sidebar with the
/// Agents list, the keyboard map, the palette and navigation without a
/// reload, in the Electron window and the browser alike. The old pages that
/// Glacier does not draw yet (status and enrollment, Terminals, Needs You,
/// the Board, the old orchestrator pane) are hosted in the frame's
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

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { TerminalGone, TerminalPage, Board, Landings, mountGlacierShell, needCount, Needs, Orchestrator, orchestratorTerminal, Plan, PushTransport, routeUrl, type BoardWords, type CanOpen, type Clock, type Entity, type LandingsWords, type MountedShell, type Navigator, type NeedsNote, type NeedsWords, type PaneAt, type PlanWords, type Refusal, type Route, type Screen, type ShellWords, type ThreadWords } from './glacier/app'
import { runnerLinks, type LinkedRunner, type Projections } from './glacier-link'
import { LegacyPage, legacyTools, RunnerSheet } from './shell/shell'
import { shell as legacy, type ShellState, type ShellStore } from './shell/store'
import { TerminalHost, TicketPage, type TicketDeps } from './glacier-ticket'
import { links } from './readable-links'
import { onShow, type Seen } from './notice-withdraw'
import { age } from './needs'
import { answerRefusal } from './needs-present'
import { stopFailure } from './chat-copy'
import { planRefusal } from './copy'
import { URL_MOVED } from './url-moves'

export interface Frame {
  /// Read the Agents list and Needs you from `runner`, called `name`; it replaces the one before.
  /// `id` is its grant's, for notice-withdraw.ts.
  connect(runner: LinkedRunner, name: string, id?: string): void
  /// What Needs you says about the runners it can't list (unreachable, or
  /// waiting to be connected), from the old fleet that dials them.
  notes(notes: readonly NeedsNote[]): void
  /// Time passed: Needs you's ages look at the clock again.
  tick(): void
  /// Count the asks of a runner connected behind the one in front; `id` names
  /// it, so its replacement after a reconnect takes its place; `name` is what Needs you calls it.
  join(id: string, runner: LinkedRunner, name: string): void
  dispose(): void
}

export interface FrameDeps {
  projections: Projections
  /// The core's words for the frame, as JSON text (wasm must be loaded).
  words(): string
  /// The Board's (ov-1756): its words as JSON text, and a row's age. Without
  /// them (a browser check's harness of the old pages) the old Board shows.
  board?: { words(): string; age(at: number, now: number): string }
  /// The ticket page's words, as JSON text (ov-1757). Without them a ticket has no page.
  ticket?: { words(): string }
  /// The Landings page's words as JSON text (ov-1759).
  landings?: { words(): string }
  /// The Plan's (ov-1758).
  plan?: { words(): string }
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
    hideSidebar: '', showSidebar: '', switchWorkspace: '', back: '', tabBar: '', more: '',
    palette: { go: '', tickets: '', agents: '', workspaces: '', window: '', openWorkspace: '', focusComposer: '', tools: '' },
    help: { title: '', close: '', rebind: '' },
    keys: Object.fromEntries(keys.map(key => [key, none()])) as ShellWords['keys'],
    runner: '',
    lost: none,
    count: none,
    thread: {
      thread: '', composer: '', send: '', stop: '', older: '', reply: '', openOnNeeds: '', openLanding: '', notSent: '', noOrchestrator: '',
      attach: '', attached: '', remove: '', drop: '', refused: {}, retry: '',
      files: { download: '', tooLarge: '', failed: '', retry: '', load: '', loading: '', open: '', actual: '', fit: '', close: '' },
      firstRun: { intro: '', prompt: '', asks: [] },
    } satisfies ThreadWords,
    needs: {
      title: '', label: '', empty: '', opening: '', reply: '', replyLabel: '', send: '', cancel: '', openTicket: '', onGitHub: '',
      answering: '', refused: '', gone: '', keys: '', ages: { now: '', m: '', h: '', d: '' }, tab: '', tabCount: '',
    },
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
  workspaces: { id: string; label: string }[]; workspace: string; runner: { label: string; detail: string; busy: string }; bare: boolean
  legacy: boolean; ownHead: boolean; current: Screen | null; firstRun: boolean; lost: number; tools: ReturnType<typeof legacyTools>
} {
  return {
    workspaces: state.spaces.map(space => ({ id: space.id, label: space.label })),
    workspace: state.space ?? '',
    runner: { label: state.runner.label, detail: [state.runner.health, state.runner.runtime].filter(Boolean).join(' · '), busy: state.linking },
    bare: state.screen !== 'work',
    // The old pages show something the URL doesn't name a screen of the frame's for (a terminal, Engine,
    // Workflow, a card) whenever it has no `view`; the frame then draws the page, not the orchestrator.
    legacy: state.screen === 'work',
    ownHead: state.page === 'terminal' && !!(state.terminal || state.gone),
    // What the sidebar lights for that page (ov-1778): none. A terminal, the Engine, Workflow Runs and
    // a card stand for no screen.
    current: null,
    // First run is a workspace with nothing in it yet: no orchestrator and no terminals. It takes over only the
    // landing, which is the Board (app.ts, ov-1778). Shell.tsx reads the rest from the URL as it moves (`terminal`,
    // `view`, `ticket`), so a terminal opened from a link or Back shows at once, and so does another screen.
    firstRun: state.screen === 'work' && !state.orchestrator && !state.hasTerminals && state.page === 'board',
    lost: state.lost,
    tools: legacyTools(state),
  }
}

/// Open one of the sheets in index.html (Settings, the runner's, the lost terminals'). Its Close button, a terminal
/// it lists, a runner's Set Up and a control that opens another dialog (Account, Saved Copies) close it: what they
/// open is on the page, and a sheet left over it would cover it (ov-1778). A lost terminal's Recover closes its sheet
/// only once it works (work-screen.ts). What the sheet said last time is not said again.
export function openSheet(id: string): void {
  const sheet = document.getElementById(id)
  if (!(sheet instanceof HTMLDialogElement) || sheet.open) return
  for (const note of sheet.querySelectorAll<HTMLElement>(':scope > [role="alert"]')) {
    note.textContent = ''
    note.hidden = true
  }
  sheet.onclick = event => {
    if ((event.target as Element | null)?.closest('[data-close], a[href], .unenrolled-list button, #show-account, #show-saved-copies')) sheet.close()
  }
  sheet.showModal()
}

/// A palette command of the app's own (`legacyTools`).
function runTool(store: ShellStore, id: string): void {
  if (id === 'start') store.handlers.startWork()
  else if (id === 'workflow' || id === 'shortcuts') store.handlers.tool(id)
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

/// What Landings and the Plan draw with, read the same way.
interface PageDeps<Words> {
  title: string
  words: Words
  age(ms: number): string
}

/// What the Needs you page reads beside the store: the frame's words and the
/// fleet's notes. Held in the frame's closure, never at module level.
interface Beside {
  words: NeedsWords
  notes: readonly NeedsNote[]
}

function besideStore(first: Beside) {
  let held = first
  const listeners = new Set<() => void>()
  return {
    read: (): Beside => held,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next: Partial<Beside>): void {
      held = { ...held, ...next }
      for (const listener of [...listeners]) listener()
    },
  }
}

/// Why the runner didn't take an answer, for Needs you and the pane's card alike: in the words the old Needs You
/// said it in (needs-present.ts, the core's).
function useNotTaken(store: ShellStore): (refusal: Refusal) => string {
  return useCallback((r: Refusal) => answerRefusal({ word: r.error, code: r.code, what: r.what }, store.read().runner.label, ''), [store])
}

/// Why a Stop failed (chat-copy.ts).
const useNotStopped = (store: ShellStore): (word: string) => string =>
  useCallback((word: string) => stopFailure(word, store.read().runner.label), [store])

/// The time, for Needs you's ages. It has no timer of its own: the page's one tick (app.ts) says when to look again.
function pageClock(): Clock & { tick(): void } {
  const listeners = new Set<() => void>()
  return {
    read: () => Date.now(),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    tick() { for (const listener of [...listeners]) listener() },
  }
}

/// A ticket's own address, for a new tab or a message: its board, on the runner and in the workspace it is on.
function addressOf(at: { runner?: string; workspace?: string | null; task?: string | null; key?: string }): string {
  const url = links.here()
  url.hash = ''
  if (at.runner) url.searchParams.set('runner', at.runner)
  if (at.task) links.ticket(at.task, at.key, !at.runner)
  return links.readable(routeUrl(url, { workspace: at.workspace ?? (at.runner ? null : url.searchParams.get('workspace')), screen: 'board', ticket: at.task ?? null, tab: null, agent: null })).href
}
const ticketHref = (need: Entity<'need'>): string => addressOf({ runner: need.runner, workspace: need.workspace, task: need.task, key: need.ticket })

/// Needs you (ov-1755): Glacier's screen. Enter opens the item's ticket on
/// its workspace's Board, or its card for a runner behind the one in front;
/// an Open answer opens the agent's terminal, where this page lists it.
function NeedsPage({ beside, clock, store }: { beside: ReturnType<typeof besideStore>; clock: Clock; store: ShellStore }): ReactNode {
  const { words, notes } = useSyncExternalStore(beside.subscribe, beside.read, beside.read)
  const places = useSyncExternalStore(store.subscribe, () => store.read().places)
  const canOpen = useCallback<CanOpen>((need, terminal) => !need.runner && Object.hasOwn(places, terminal), [places])
  const onTicket = useCallback((need: Entity<'need'>) => {
    if (need.task) store.handlers.openTicket({ runner: need.runner, workspace: need.workspace ?? null, task: need.task, key: need.ticket ?? '', title: need.ticketTitle ?? '' })
  }, [store])
  const onTerminal = useCallback((terminal: string) => store.handlers.openTerminal(terminal), [store])
  // A review's changes are on its ticket, on the front runner's Board (the core offers them nowhere else).
  const onChanges = useCallback((need: Entity<'need'>) => {
    if (need.task) store.handlers.openTicket({ runner: need.runner, workspace: need.workspace ?? null, task: need.task, key: need.ticket ?? '', title: need.ticketTitle ?? '', tab: 'changes' })
  }, [store])
  return <Needs words={words} notes={notes} clock={clock} notTaken={useNotTaken(store)} onTicket={onTicket} ticketHref={ticketHref} onTerminal={onTerminal} onChanges={onChanges} canOpen={canOpen} />
}

/// The page slot: the old pages, which move to follow the frame's route.
/// The Board's list is Glacier's own (ov-1756), and so is a ticket opened on
/// it, from a runner behind the one in front too (ov-1757). Needs you is Glacier's own; the old pages
/// stay mounted behind it, hidden, so what they hold (the terminals' DOM) is
/// there when you go back. Landings (ov-1759) and the Plan (ov-1758) take the old page's place the way the Board does.
function FramePage({ route, store, narrow, phone, shown, news, board, landings, plan, ticketDeps, nav, needs, words, holdPane, choose }: {
  route: Route; store: ShellStore; narrow: boolean; phone: boolean; shown: boolean; news: News; board(): BoardDeps | null; landings(): PageDeps<LandingsWords> | null; plan(): PageDeps<PlanWords> | null; ticketDeps(): TicketDeps | null; nav(): Navigator; needs: ReactNode
  words(): ShellWords; holdPane(hold: boolean): void; choose(need: string): void
}): ReactNode {
  const first = useRef(true)
  const { screen, ticket, tab, agent } = route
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
    store.handlers.follow(screen, ticket, tab, agent)
  }, [screen, ticket, tab, agent, named, store])
  const notTaken = useNotTaken(store)
  const notStopped = useNotStopped(store)
  // A ticket on a runner behind the one in front has no address of its own here: its tab and agent are this page's.
  const [cardTab, setCardTab] = useState<string | null>(null)
  const [cardAgent, setCardAgent] = useState<string | null>(null)
  const card = useSyncExternalStore(store.subscribe, () => store.read().card)
  useEffect(() => { setCardTab(null); setCardAgent(null) }, [card])
  const onTab = useCallback((to: string | null) => nav().go({ ...route, tab: to }), [nav, route])
  const onTerminal = useCallback((terminal: string) => nav().go({ ...route, tab: 'terminal', agent: terminal }), [nav, route])
  const onReply = useCallback((need: Entity<'need'>) => {
    choose(need.id)
    nav().go({ ...route, screen: 'needs', ticket: null, tab: null, agent: null })
  }, [choose, nav, route])
  const glacierTicket = (state: ShellState): ReactNode => {
    const open = state.page === 'ticket' ? state.card : state.page === 'board' && ticket ? { runner: '', id: ticket, from: 'board' as const } : null
    const deps = open ? ticketDeps() : null
    if (!open || !deps) return null
    const said = words()
    const isCard = state.page === 'ticket'
    const leave = (): void => store.handlers.leave()
    const toBoard: Route = { ...route, ticket: null, tab: null, agent: null }
    // A card's address names no view, so with one named the page is on its way to another screen.
    return <><NewsShown news={news} of={{ runner: open.runner, ticket: open.id }} shown={shown && !(isCard && named)} />
    <TicketPage key={`${open.runner}:${open.id}`} deps={deps} store={store} thread={said.thread} ticket={open.id} runner={open.runner || undefined}
      tab={isCard ? cardTab : tab} onTab={isCard ? setCardTab : onTab} agent={isCard ? cardAgent : route.agent}
      onTerminal={isCard ? terminal => { setCardAgent(terminal); setCardTab('terminal') } : onTerminal} phone={narrow}
      crumb={isCard ? { label: said.screens[open.from], go: leave }
        : { label: said.screens.board, href: nav().href(toBoard), go: () => nav().go(toBoard) }}
      back={{ label: said.back, go: isCard ? leave : () => { nav().back(route) } }}
      href={key => addressOf({ runner: open.runner, workspace: isCard ? null : state.space, task: open.id, key })}
      holdPane={holdPane} onReply={onReply} notTaken={notTaken} notStopped={notStopped} /></>
  }
  // The tab of an agent's own page, and whose it is.
  const [terminalTab, setTerminalTab] = useState<{ of: string; tab: 'activity' | 'terminal' }>({ of: '', tab: 'activity' })
  const glacierTerminal = (state: ShellState): ReactNode => {
    const term = state.page === 'terminal' ? state.terminal : null
    const gone = state.page === 'terminal' && !term ? state.gone : null
    const deps = term || gone ? ticketDeps() : null
    if (!deps) return null
    const said = words()
    const toBoard: Route = { ...route, screen: 'board', ticket: null, tab: null, agent: null }
    // Shells, the orchestrator and agents with no ticket live in the sidebar's Agents list, which is no screen of its
    // own: leaving goes back to where it was opened from, or to the Board when there is no earlier place here.
    const leave = (): void => { if (!nav().back(route)) nav().go(toBoard) }
    const crumb = { label: said.agents, go: leave }
    const back = { label: said.back, go: leave }
    if (!term) return gone ? <TerminalGone title={deps.words.terminalPage.terminal} words={gone.words} crumb={crumb} back={back} phone={narrow} /> : null
    return <TerminalPage key={term.id} term={term} words={deps.words} thread={said.thread} age={deps.age} phone={narrow}
      tab={terminalTab.of === term.id ? terminalTab.tab : 'activity'} onTab={tab => setTerminalTab({ of: term.id, tab })}
      crumb={crumb} back={back} notStopped={notStopped} asked={state.asked ?? undefined}
      onRename={name => store.handlers.renameTerminal(term.id, name)} onClose={() => store.handlers.closeTerminal(term.id)}
      onRecover={() => store.handlers.recoverTerminal(term.id)} onPrimary={held => store.set({ pagePrimary: held })}
      terminal={() => <TerminalHost key={term.id} terminal={term.id} ticket={term.title} words={{ ...deps.words, terminal: { ...deps.words.terminal, bar: deps.words.terminalPage.bar, ...(term.agent ? {} : { typing: deps.words.terminalPage.typingShell }) } }} store={store} holdPane={holdPane} remember />} />
  }
  const onChanges = useCallback((commit: Entity<'landingRow'>['commits'][number]) => {
    store.handlers.openTicket({ runner: '', workspace: store.read().space, task: commit.task, key: commit.key, title: commit.title, tab: 'changes' })
  }, [store])
  const onPlanned = useCallback(({ task, key, title }: { task: string; key: string; title: string }) => {
    store.handlers.openTicket({ runner: '', workspace: store.read().space, task, key, title })
  }, [store])
  const onReorder = useCallback(() => store.handlers.reorder(), [store])
  const planNotTaken = useCallback((r: Refusal, what: string) => planRefusal({ word: r.error, code: r.code, what: r.what }, store.read().runner.label, what), [store])
  const glacierScreen = (state: ShellState): ReactNode => {
    if (state.page === 'plan') {
      const said = plan()
      return said && state.space ? <Plan key={state.space} workspace={state.space} {...said} narrow={narrow} phone={phone} onTicket={onPlanned} onReorder={onReorder} notTaken={planNotTaken} /> : null
    }
    if (state.page === 'landings') {
      const said = landings()
      // The old page follows the route a moment late, and not at all to a phone's Home, so the route says too.
      return said && state.space ? <><NewsShown news={news} of={{ runner: '', workspace: state.space }} shown={shown && screen === 'landings'} />
        <Landings workspace={state.space} {...said} narrow={narrow} onChanges={onChanges} /></> : null
    }
    const deps = state.page === 'board' && !ticket && state.space ? board() : null
    if (!deps || !state.space) return null
    return <Board workspace={state.space} title={deps.title} words={deps.words} tab={route.tab} said={state.said} narrow={narrow} age={deps.age}
      onTab={tab => nav().go({ ...route, tab })} onOpen={id => nav().go({ ...route, ticket: id, tab: null, agent: null })} />
  }
  // The runner's sheet is a dialog outside the frame (index.html); its body follows the store from here.
  const body = document.getElementById('runner-sheet-body')
  const close = (): void => (document.getElementById('runner-sheet') as HTMLDialogElement | null)?.close()
  // Only on the work screen: before a runner is connected the old page holds the status and enrollment screens
  // (Connect, sign-in), which must not be hidden behind Needs you on a reload.
  const working = useSyncExternalStore(store.subscribe, () => store.read().screen === 'work')
  const own = working && screen === 'needs' && new URL(location.href).searchParams.get('view') === 'needs'
  const page = <LegacyPage store={store} screen={state => glacierTicket(state) ?? glacierTerminal(state) ?? glacierScreen(state)} onSettings={() => openSheet('settings')} />
  return <>
    {/* The old page keeps its place whatever the screen, so it is never remounted: Needs you hides it (shell.css),
        holding the terminals' DOM for when you go back. */}
    {own ? needs : null}
    {page}
    {body && createPortal(<RunnerSheet store={store} close={close} />, body)}
  </>
}

/// What the page shows that a notification may be about, for taking it down (ov-1926).
interface News {
  subscribe(listener: () => void): () => void
  /// The id of the runner `of` is on ("" names the one in front), once it has been read there.
  read(of: Seen): string | null
}

/// While `shown`, `of` is on screen: the news of it comes off the lock screen once it is read. Draws nothing.
function NewsShown({ news, of, shown }: { news: News; of: Exclude<Seen, { terminal: string }>; shown: boolean }): null {
  const runner = useSyncExternalStore(news.subscribe, () => (shown ? news.read(of) : null))
  const ticket = 'ticket' in of ? of.ticket : null
  const workspace = 'workspace' in of ? of.workspace : null
  useEffect(() => {
    if (runner === null) return
    return onShow(ticket !== null ? { runner, ticket } : { runner, workspace: workspace! })
  }, [runner, ticket, workspace])
  return null
}

/// The pane slot: the orchestrator pane (ov-1743).
function FramePane({ at, store, words, choose, chooseLanding, thread }: {
  at: PaneAt; store: ShellStore; words: ShellWords; choose(need: string): void; chooseLanding(landing: string): void; thread: PaneThread
}): ReactNode {
  // The ticket beside the pane draws its own questions (ov-1757): each is one line here, and one of them may hold the
  // window's one primary (ov-1510).
  const pageAsks = useSyncExternalStore(store.subscribe, () => store.read().pageAsks)
  const pagePrimary = useSyncExternalStore(store.subscribe, () => store.read().pagePrimary)
  // A terminal page's Recover is the filled action while it shows, ahead of any question.
  const recovering = useSyncExternalStore(store.subscribe, () => store.read().page === 'terminal' && store.read().terminalLost)
  const { route, open, shown } = at
  // Needs you lists every question, so while it is on screen each card here is one line.
  const onPage = useCallback((need: Entity<'need'>) => !!pageAsks && need.task === pageAsks, [pageAsks])
  const openOnNeeds = useCallback((need: Entity<'need'>) => route.screen === 'needs' || onPage(need), [route, onPage])
  const openWhere = useCallback((need: Entity<'need'>) => (onPage(need) ? words.thread.openOnTicket : undefined), [onPage, words])
  const onOpenNeeds = useCallback((need: Entity<'need'>) => {
    if (onPage(need)) return
    choose(need.id)
    open({ ...route, screen: 'needs', ticket: null, tab: null, agent: null })
  }, [route, open, choose, onPage])
  const onOpenLanding = useCallback((landing: Entity<'landing'>) => {
    chooseLanding(landing.id)
    open({ ...route, screen: 'landings', ticket: null, tab: null, agent: null })
  }, [route, open, chooseLanding])
  const ago = useCallback((ms: number) => age(ms, Date.now()), [])
  const notTaken = useNotTaken(store)
  const notStopped = useNotStopped(store)
  // Once made it stays mounted behind a phone's page (ov-2025), so its thread is on screen only while `shown`, once read (ov-1926).
  const reading = useSyncExternalStore(thread.subscribe, () => (shown ? thread.read(at.workspace) : null))
  useEffect(() => (reading === null ? undefined : thread.show(reading)), [thread, reading])
  return <Orchestrator workspace={at.workspace} words={words.thread} label={words.orchestrator} openOnNeeds={openOnNeeds} openWhere={openWhere} pagePrimary={pagePrimary || recovering} onOpenNeeds={onOpenNeeds}
    onOpenLanding={onOpenLanding} onOpenAgent={at.openAgent} age={ago} notTaken={notTaken} notStopped={notStopped} />
}

/// The orchestrator's thread, for telling when its pane is read.
interface PaneThread {
  subscribe(listener: () => void): () => void
  /// `workspace`'s orchestrator's terminal, once its thread has been read.
  read(workspace: string): string | null
  /// It is on screen, until the returned function is called.
  show(terminal: string): (() => void) | undefined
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
  let ticketHeld: TicketDeps | null = null
  const ticketDeps = (): TicketDeps | null => {
    if (!deps.ticket || !deps.board) return null
    const { age } = deps.board
    try {
      ticketHeld ??= { words: JSON.parse(deps.ticket.words()) as TicketDeps['words'], age: ms => age(ms, Date.now()) }
    } catch { /* not loaded yet */ }
    return ticketHeld
  }
  const pageDeps = <Words,>(screen: 'landings' | 'plan', from?: { words(): string }): (() => PageDeps<Words> | null) => {
    let held: PageDeps<Words> | null = null
    return () => {
      if (!from || !deps.board) return null
      const { age } = deps.board
      try {
        held ??= { title: wordsFrom(deps.words()).screens[screen], words: JSON.parse(from.words()) as Words, age: ms => age(ms, Date.now()) }
      } catch { /* not loaded yet */ }
      return held
    }
  }
  const landings = pageDeps<LandingsWords>('landings', deps.landings)
  const plan = pageDeps<PlanWords>('plan', deps.plan)
  const beside = besideStore({ words: silent().needs, notes: [] })
  const clock = pageClock()
  const needsPage = <NeedsPage beside={beside} clock={clock} store={store} />
  // The pane's one-line question opens its item on Needs you.
  const chooseNeed = (need: string): void => mounted.actions.activate('needs', need)
  const theNav = (): Navigator => mounted.nav
  // A ticket's Terminal tab wants the pane's width while it shows.
  let terminalTab = false
  const holdPane = (on: boolean): void => {
    terminalTab = on
    hold()
  }
  // The thread's line for a landing opens it on Landings.
  const chooseLanding = (landing: string): void => {
    mounted.actions.activate('landings', `landing:${landing}`)
    mounted.actions.open(landing, true)
  }
  const paneThread: PaneThread = {
    subscribe: listener => mounted.store.subscribe(listener),
    read: workspace => {
      const state = mounted.store.read()
      const terminal = orchestratorTerminal(state, workspace)
      return terminal !== null && state.topics[`thread:${terminal}`]?.status === 'live' ? terminal : null
    },
    show: terminal => (front?.id ? onShow({ runner: front.id, terminal }) : undefined),
  }
  const news: News = {
    subscribe: paneThread.subscribe,
    read: of => {
      const runner = of.runner || front?.id
      const { topics, server } = mounted.store.read()
      if (!runner) return null
      if ('workspace' in of) return topics[`landings:${of.workspace}`]?.status === 'live' ? runner : null
      if (!('ticket' in of) || topics[`ticket:${of.ticket}${of.runner ? `@${of.runner}` : ''}`]?.status !== 'live') return null
      // One the runner won't show says only why.
      const page = server.page.byId.get(of.ticket)
      return page && !page.missing ? runner : null
    },
  }
  // The page asks for `mounted.nav` only when a row or a tab is chosen, long after this returns.
  const mounted: MountedShell = mountGlacierShell(host, transport, {
    ...initFor(store.read()),
    words: silent(),
    mac: undefined,
    page: (route, at) => <FramePage route={route} store={store} {...at} news={news} board={board} landings={landings} plan={plan} ticketDeps={ticketDeps} nav={theNav} needs={needsPage} words={() => current} holdPane={holdPane} choose={chooseNeed} />,
    pane: (_mode, at) => <FramePane at={at} store={store} words={current} choose={chooseNeed} chooseLanding={chooseLanding} thread={paneThread} />,
    onWorkspace: id => store.handlers.pickSpace(id),
    onSettings: () => openSheet('settings'),
    onRunner: () => openSheet('runner-sheet'),
    onLost: () => openSheet('lost-sheet'),
    onTool: id => runTool(store, id),
    onShell: terminal => store.handlers.openTerminal(terminal),
  }, { win: links.frame })
  // The rows know their tickets' keys, so an address that names one can say it (ov-1885), as soon as its row arrives.
  links.drawnBy(ticket => mounted.store.read().server.ticket.byId.get(ticket)?.key ?? (mounted.store.read().server.page.byId.get(ticket)?.key || undefined), () => mounted.nav.sync())
  const stopLinks = mounted.store.subscribe(() => links.refresh())
  // The tab's title says how many wait, from the same count as the sidebar's (ov-1751: the count stays on the
  // sidebar item and in the tab title).
  let titled = -1
  const title = (): void => {
    const { tab, tabCount } = beside.read().words
    if (!tab) return
    const count = needCount(mounted.store.read())
    if (count === titled) return
    titled = count
    document.title = count > 0 ? tabCount.replace('{n}', String(count)) : tab
  }
  const stopTitle = mounted.store.subscribe(title)
  let spoken = false
  let held = ''
  let page = store.read().page
  let runtime = store.read().runner.runtime
  let linked: ReturnType<typeof linkTo> | null = null
  // ov-1751 §4: a terminal wants its columns, so the pane folds to its rail while one is on screen (`holdPane`).
  const hold = (): void => mounted.actions.holdPane(terminalTab)
  hold()
  // The old pages moved the URL (opening a terminal names it with `terminal=`, which the store may not see): the frame looks again.
  const moved = (): void => mounted.nav.sync()
  window.addEventListener(URL_MOVED, moved)
  // A terminal's own page shows a pane too (ov-1926): a finished orchestrator's notification opens it there.
  let terminalShown = ''
  let hideTerminal: (() => void) | undefined
  const showTerminal = (): void => {
    const { screen, page: on, linkLost, terminalLost } = store.read()
    const at = new URL(mounted.nav.read()).searchParams
    // With a view named, the frame's own screen has the page.
    const terminal = screen === 'work' && on === 'terminal' && !linkLost && !terminalLost && !at.has('view') ? at.get('terminal') : null
    const next = front?.id && terminal ? `${front.id} ${terminal}` : ''
    if (next === terminalShown) return
    terminalShown = next
    hideTerminal?.()
    hideTerminal = front?.id && terminal ? onShow({ runner: front.id, terminal }) : undefined
  }
  const stopShown = mounted.nav.subscribe(showTerminal)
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
          beside.set({ words: say.words!.needs ?? silent().needs })
          titled = -1
          title()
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
    showTerminal()
  })
  // "Landed today" turns over at local midnight, with nothing read (ov-1784).
  const stopDay = mounted.clock.onNewDay(() => transport.reproject())
  let front: { runner: LinkedRunner; name: string; id?: string } | null = null
  const linkTo = runnerLinks(deps.projections)
  const behind = new Map<string, { runner: LinkedRunner; name: string }>()
  const link = (): void => {
    if (!front) return
    linked = linkTo(front.runner, [...behind].map(([id, other]) => ({ id, ...other })), front.name, front.id)
    transport.connect(linked)
  }
  return {
    connect(runner, name, id) {
      front = { runner, name, id }
      link()
      showTerminal()
    },
    join(id, runner, name) {
      behind.set(id, { runner, name })
      link()
    },
    notes(notes) {
      beside.set({ notes })
    },
    tick: clock.tick,
    dispose() {
      window.removeEventListener(URL_MOVED, moved)
      stopTitle()
      stopLinks()
      stop()
      stopDay()
      stopShown()
      hideTerminal?.()
      mounted.dispose()
    },
  }
}

/// The page's one frame, for app.ts: mounted at boot, and given each runner
/// as it connects (the first, and each that replaces a lost one). What it
/// holds is in the closure, not at module level.
function oneFrame(): { mount(host: HTMLElement, deps: FrameDeps): void; connect(runner: LinkedRunner, name: string, id?: string): void; join(id: string, runner: LinkedRunner, name: string): void; notes(notes: readonly NeedsNote[]): void; tick(): void } {
  let mounted: Frame | null = null
  return {
    mount(host, deps) {
      mounted ??= mountFrame(host, deps)
    },
    connect(runner, name, id) {
      mounted?.connect(runner, name, id)
    },
    join(id, runner, name) {
      mounted?.join(id, runner, name)
    },
    notes(notes) {
      mounted?.notes(notes)
    },
    tick() {
      mounted?.tick()
    },
  }
}

export const frame = Object.freeze(oneFrame())
