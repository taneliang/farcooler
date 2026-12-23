/// The app's frame (ov-1751 §2 and §4): the sidebar, the panel holding the
/// page and the orchestrator pane, the phone's tab bar, the keyboard map and
/// the command palette. Every screen ticket fills `page`; the pane ticket
/// (ov-1743) fills `pane`. Nothing here knows what a screen shows.
///
/// - Which of these goes where at a width is the shared Frame's
///   (services/native/src/shared/Frame.tsx, ov-2025), which the app draws too:
///   from 744 px the orchestrator is docked beside the page; under it, it is
///   the phone's home.
/// - Where you are is the URL, read from the navigator. Moving is
///   `history.pushState`: no click, key or palette command reloads the page.
/// - The pane's mode is the store's (`ui.paneHome`, `ui.sheet`, `ui.paneHold`)
///   with the layout and the first run, through `paneMode`.
/// - The frame renders on the route, the viewport, the pane's mode and the
///   palette: a list scrolling or a ticket changing renders none of it (the
///   palette reads the tickets it searches, in Palette.tsx).

// First: where react-native-web writes its CSS, before it loads.
import '../components/rnw/sheet'

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'

import { Button, Dialog } from '../../ui'
import { Linking } from '../../ui/states'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { parseRoute, type Route, type Screen } from '../route/route'
import { agentIds, askOf, orchestratorUrgent } from '@farcooler/glacier-core/select/agents'
import { orchestratorTerminal } from '@farcooler/glacier-core/select/thread'
import { useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { narrowPage, paneMode, sidebarMode } from '@farcooler/glacier-core/select/layout'
import type { PaneMode } from '@farcooler/glacier-core/store/store'
import { Frame, useLayout } from '@farcooler/screens/Frame'
import { commandRoute, paletteCommands, SCREEN_ORDER, type Tool } from './commands'
import { trafficPosition, type DesktopBridge } from './desktop'
import { focusRegion, isPlace, nextRegion, pageEntry, regionOf, regionsIn } from './focus'
import { chord, contextOf, Keymap, type Do } from './keys'
import type { Navigator } from './navigator'
import { Palette } from './Palette'
import { Pane, PaneRail } from './Pane'
import { Sidebar } from './Sidebar'
import { TabBar } from './TabBar'
import type { ShellWords } from './words'

export interface ShellProps {
  words: ShellWords
  nav: Navigator
  workspaces: readonly { id: string; label: string }[]
  workspace: string
  /// `busy`: the connection is coming back by itself, in the core's words (ov-1909).
  runner: { label: string; detail: string; busy?: string }
  /// A workspace's first run on its landing page (no orchestrator yet): the orchestrator takes over the panel
  /// unless the URL names a terminal or a `view`.
  firstRun: boolean
  /// No workspace to show yet (signing in, enrolling, connecting): just the
  /// page, with no sidebar, pane, tab bar or topics.
  bare?: boolean
  /// The old pages are showing: on a phone, a URL that names no screen of the
  /// frame's (Terminals, Engine, Workflow, a card from Needs you or the Plan)
  /// is the page, not the orchestrator's Home.
  legacy?: boolean
  /// The page on show has a head of its own, which on a phone is the top bar.
  ownHead?: boolean
  /// The screen the old page on show stands for while the URL names no view (ov-1778): the sidebar lights it,
  /// not the Board the route falls back to. Null, or left out, lights none (a terminal opened from Agents).
  current?: Screen | null
  /// What the app offers that has no screen of its own, for the palette (the old footer's tools).
  tools?: readonly Tool[]
  onTool?(id: string): void
  /// The workspace's lost terminals: one line under Agents offers them, out of the way (ov-1778).
  lost?: number
  onLost?(): void
  /// The runner in the sidebar foot: its health, switching runner, adding one, Devices (ov-1751 §5).
  onRunner?(): void
  mac: boolean
  /// The Electron wrapper's bridge, when the page runs inside it.
  desktop: DesktopBridge | null
  /// The page for `route`: the screen's own head and list.
  page(route: Route, at: PageAt): ReactNode
  /// The pane's thread and composer, in its current mode, beside the page at
  /// `at.route`; `at.open` moves the page (a question to Needs you, a landing
  /// to Landings, an agent to its ticket).
  pane(mode: PaneMode, at: PaneAt): ReactNode
  onWorkspace(id: string): void
  onSettings(): void
  /// A terminal's own page: a plain shell or an agent with no ticket opened from the Agents list, or the
  /// orchestrator's raw terminal.
  onShell?(terminal: string): void
}

/// How the page is drawn right now.
export interface PageAt {
  /// The page is a phone's width, where lists draw their phone rows: a phone, or a small tablet beside the docked pane.
  narrow: boolean
  /// The window is a phone's: too narrow to dock the orchestrator. What a phone doesn't offer goes by this, not by `narrow`.
  phone: boolean
  /// It is on screen, not held behind the orchestrator (a phone's Home).
  shown: boolean
}

/// Where the page beside the pane is, and how the pane moves it.
export interface PaneAt {
  route: Route
  /// The workspace on show: whose orchestrator the pane is.
  workspace: string
  /// It is on screen, not kept unseen behind a phone's page (the Frame keeps it once made).
  shown: boolean
  open(route: Route): void
  /// What an agent's row in Agents does, for the pane's lines about agents.
  openAgent(agent: Entity<'agent'>): void
}

export function Shell(props: ShellProps): ReactNode {
  const { words, nav, mac } = props
  const { actions, store } = useGlacier()
  const layout = useLayout()
  // Too narrow to dock the orchestrator: it is the home screen.
  const phone = layout.dock === null
  const tabs = layout.nav === 'tabs'
  const href = useSyncExternalStore(nav.subscribe, nav.read, nav.read)
  const route = useMemo(() => parseRoute(new URL(href), phone ? 'home' : 'board'), [href, phone])
  // A desktop window has no home page: the orchestrator is the pane.
  const screen: Screen = route.screen === 'home' && !phone ? 'board' : route.screen
  useTopic(props.bare ? null : { kind: 'needs' })
  useTopic(props.bare ? null : { kind: 'agents', workspace: props.workspace })
  // The orchestrator's thread is the frame's, like Needs you and the Agents list: it stays open while the pane folds,
  // opens as a sheet or docks again, so reopening the pane reads nothing (ov-1500).
  const orchestrator = useSelector(useCallback(state => orchestratorTerminal(state, props.workspace), [props.workspace]))
  useTopic(props.bare || !orchestrator ? null : { kind: 'thread', terminal: orchestrator })
  // And so is its input lease: a device another took the orchestrator from says it only watches (ov-2034).
  useEffect(() => props.bare || !orchestrator ? undefined : actions.watchWriter(orchestrator), [actions, orchestrator, props.bare])
  useTopic(props.bare ? null : { kind: 'landings', workspace: props.workspace })

  // First run takes over the landing only (props.firstRun: no orchestrator and no terminals), read from the URL as it
  // moves: a terminal it names (a link, the Agents list) shows, and so does a screen it names with `view`, so the asks
  // waiting on it stay reachable with no orchestrator yet.
  // The landing is the Board (ov-1778), so `view=board` is still the landing; another screen, a ticket or a
  // terminal is not.
  const params = new URL(href).searchParams
  const firstRun = props.firstRun && !params.has('terminal') && !params.has('ticket') && (params.get('view') ?? 'board') === 'board'

  const mode = useSelector(useCallback(state => paneMode(state.ui, layout, firstRun), [layout, firstRun]))
  const held = useSelector(state => state.ui.paneHold)
  const sidebarOver = useSelector(state => state.ui.sidebarOver)
  const folded = useSelector(state => state.ui.sidebarFolded)
  const urgent = useSelector(useMemo(() => orchestratorUrgent(props.workspace), [props.workspace]))
  const side = props.bare ? 'none' : sidebarMode(layout, folded)
  // On a phone the pane is the home tab; on the others it takes over only at first run.
  const legacy = !!props.legacy && !params.has('view')
  // What the sidebar lights: the frame's screen, or while an old page shows, the screen it stands for (none for a terminal).
  const lit: Screen | null = firstRun ? null : legacy ? props.current ?? null : screen
  const terminal = legacy ? params.get('terminal') : null
  const paneHidden = props.bare || (mode === 'takeover' && phone && (screen !== 'home' || legacy) && !firstRun)
  const pageHidden = !props.bare && mode === 'takeover' && !paneHidden

  const [palette, setPalette] = useState<null | 'all' | 'workspaces'>(null)
  /// Where the page and the focus were as the palette opened.
  const openedOn = useRef<{ url: string; from: Element | null }>({ url: '', from: null })
  const openPalette = useCallback((which: 'all' | 'workspaces'): void => {
    openedOn.current = { url: nav.read(), from: document.activeElement }
    setPalette(which)
  }, [nav])
  const [help, setHelp] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  /// Where focus was before ⌘J took it to the composer.
  const before = useRef<HTMLElement | null>(null)
  const [composerAsk, askComposer] = useState(0)
  const keymap = useMemo(() => new Keymap(mac), [mac])

  const go = useCallback((target: Screen): void => {
    const was = nav.read()
    nav.screen(parseRoute(new URL(was), 'board'), target)
    actions.setSidebarOver(false)
    actions.setSheet(false)
    // Already there: nothing is drawn anew, so the list is given the focus here.
    if (nav.read() === was && root.current) pageEntry(root.current)?.focus({ preventScroll: true })
  }, [nav, actions])
  // Links are drawn again when a name for the address is learned.
  const shown = useSyncExternalStore(nav.subscribe, nav.shown, nav.shown)
  const hrefOf = useCallback((target: Screen): string => {
    return nav.href({ ...route, screen: target, ticket: null, tab: null, agent: null })
  }, [nav, route, shown])
  const openAgent = useCallback((agent: Entity<'agent'>): void => {
    // A plain shell's row isn't drawn as asking, so it opens its terminal whatever it has on Needs you.
    const ask = agent.orchestrator || agent.shell ? null : askOf(store.read(), agent.terminal)
    if (agent.orchestrator && !agent.stopped) {
      // Its thread is the pane, which is there already; its row is the way to its raw terminal (ov-1751 §5).
      props.onShell?.(agent.terminal)
    } else if (agent.orchestrator) {
      if (phone) go('home')
      else if (mode === 'collapsed') actions.setSheet(true)
      askComposer(n => n + 1)
    } else if (ask) {
      // An asking agent opens its ask (ov-1894).
      actions.activate('needs', ask)
      go('needs')
    } else if (agent.ticket) {
      nav.go({ ...parseRoute(new URL(nav.read()), 'board'), screen: 'board', ticket: agent.ticket, tab: null, agent: agent.terminal })
    } else props.onShell?.(agent.terminal)
  }, [phone, mode, go, nav, actions, store, props.onShell])

  const paneAt = useMemo((): PaneAt => ({
    route: { ...route, screen },
    workspace: props.workspace,
    shown: !paneHidden,
    open: next => {
      nav.go(next)
      actions.setSidebarOver(false)
    },
    openAgent,
  }), [route, screen, props.workspace, paneHidden, nav, actions, openAgent])
  /// ⌘\\: at 1280 px and up fold the sidebar or unfold it; below, open the
  /// full one over the page, or close it.
  const toggleSidebar = (): void => {
    const ui = store.read().ui
    if (layout.nav === 'full') actions.foldSidebar(!ui.sidebarFolded)
    else if (!tabs) actions.setSidebarOver(!ui.sidebarOver)
  }

  // ⌘J: the composer, and back to where you were.
  const composer = (): void => {
    const host = root.current
    if (!host) return
    const inPane = regionOf(document.activeElement) === 'pane'
    // Nothing, or the page as a whole, is no place to go back to: the page's list is.
    const came = before.current
    if (inPane && came && isPlace(came)) {
      came.focus()
      before.current = null
      return
    }
    if (inPane) {
      focusRegion(host, 'page')
      return
    }
    before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (phone && screen !== 'home') go('home')
    else if (mode === 'collapsed') actions.setSheet(true)
    askComposer(n => n + 1)
  }
  useEffect(() => {
    if (!composerAsk) return
    const target = root.current?.querySelector<HTMLElement>('[data-region="pane"] [data-composer]')
    if (target) target.focus()
    else if (root.current) focusRegion(root.current, 'pane')
  }, [composerAsk])

  const run = (action: Do): void => {
    if (props.bare) return
    switch (action.do) {
      case 'palette': openPalette('all'); break
      case 'workspace': openPalette('workspaces'); break
      case 'help': setHelp(true); break
      case 'settings': props.onSettings(); break
      case 'composer': composer(); break
      case 'pane':
        if (!phone && mode !== 'takeover') actions.togglePane(mode)
        break
      case 'sidebar': toggleSidebar(); break
      case 'back': nav.back(route); break
      case 'go': go(action.screen); break
      case 'region': {
        const host = root.current
        if (!host) break
        const next = nextRegion(regionOf(document.activeElement), action.step, regionsIn(host))
        if (next) focusRegion(host, next)
        break
      }
      case 'armed': break
    }
  }
  // The latest `run`, for the one window listener.
  const latest = useRef(run)
  latest.current = run

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        // An open dialog or menu is Esc's first. (A tooltip also answers it and
        // stops it, which is why this listens before the page does.)
        if (document.querySelector('[role="dialog"], [role="menu"]')) return
        const ui = store.read().ui
        if (ui.sheet) { actions.setSheet(false); event.preventDefault() }
        else if (ui.sidebarOver) { actions.setSidebarOver(false); event.preventDefault() }
        return
      }
      if (event.defaultPrevented) return
      const action = keymap.handle(event, contextOf(event.target))
      if (action) {
        event.preventDefault()
        latest.current(action)
      }
    }
        window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [keymap, store, actions])

  // An open sheet gives way to whatever was opened, and to a press anywhere outside it, which then lands (ov-2038).
  useEffect(() => { if (store.read().ui.sheet) actions.setSheet(false) }, [store, actions, screen, route.ticket, terminal])
  useEffect(() => {
    const host = root.current
    if (mode !== 'overlay' || !host) return
    const press = (event: PointerEvent): void => { if (!(event.target as Element).closest('.g-pane')) actions.setSheet(false) }
    host.addEventListener('pointerdown', press, true)
    return () => host.removeEventListener('pointerdown', press, true)
  }, [mode, actions])

  // Focus starts in the page.
  useEffect(() => {
    if (root.current && (document.activeElement === document.body || !document.activeElement)) focusRegion(root.current, 'page')
  }, [])

  // The full sidebar opened over the page takes focus; closing it gives focus back.
  useEffect(() => {
    if (!sidebarOver || !root.current) return
    const was = document.activeElement
    focusRegion(root.current, 'sidebar')
    return () => {
      // Unless the screen it went to has taken it.
      if (document.activeElement && document.activeElement !== document.body) return
      if (was instanceof HTMLElement && was.isConnected) was.focus()
    }
  }, [sidebarOver])

  // The macOS traffic lights move with the sidebar's width (desktop.ts).
  useEffect(() => {
    props.desktop?.setTrafficLights?.(trafficPosition(side))
  }, [props.desktop, side])

  // The palette takes the agents as they are when it opens, so the frame
  // does not render each time one of them changes.
  const commands = useMemo(() => {
    if (palette === null) return []
    const all = paletteCommands({
      words, mac,
      screens: phone ? ['home', ...SCREEN_ORDER] : SCREEN_ORDER,
      agents: agentIds(store.read(), props.workspace).map(id => store.read().server.agent.byId.get(id)!),
      tools: props.tools,
      workspaces: props.workspaces,
      workspace: props.workspace,
      paneDocked: mode === 'docked',
      canGoBack: nav.depth > 0 || route.ticket !== null,
      sidebar: side === 'full' || sidebarOver,
    })
    return palette === 'workspaces' ? all.filter(command => command.id.startsWith('w:')) : all
  }, [words, mac, phone, store, props.workspaces, props.workspace, props.tools, mode, nav, route.ticket, side, sidebarOver, palette])
  /// As the palette closes, the focus goes back to what had it, unless a command moved the page or nothing
  /// had it: then the page's list takes it.
  const focusAfter = useCallback((): HTMLElement | null => {
    const { url, from } = openedOn.current
    return root.current && (nav.read() !== url || !isPlace(from)) ? pageEntry(root.current) : null
  }, [nav])
  const runCommand = (id: string): void => {
    setPalette(null)
    const what = commandRoute(id)
    // The screen already showing was asked for all the same.
    if (what.run === 'go') openedOn.current.from = null
    if (what.run === 'go') go(what.screen)
    else if (what.run === 'ticket') {
      nav.go({ ...parseRoute(new URL(nav.read()), 'board'), screen: 'board', ticket: what.id, tab: null })
      actions.setSidebarOver(false)
    } else if (what.run === 'workspace') props.onWorkspace(what.id)
    else if (what.run === 'tool') props.onTool?.(what.id)
    else if (what.run === 'agent') {
      const agent = store.read().server.agent.byId.get(what.id)
      if (agent) openAgent(agent)
    } else run({ do: what.id } as Do)
  }

  // One the runner doesn't list has no name, and its id is nobody's: the runner's stands in (ov-2035).
  const workspaceName = props.workspaces.find(w => w.id === props.workspace)?.label || props.runner.label
  const desktop = props.desktop ? props.desktop.platform : undefined
  /// Rebinding the app's own commands, offered beside the key map (ov-1751 §5).
  const shortcuts = props.tools?.find(tool => tool.id === 'shortcuts' && !tool.disabled)
  const ownHead = (screen === 'board' && !!route.ticket && !legacy) || (!!props.ownHead && legacy)
  const sidebarEl = (over: boolean): ReactNode => side !== 'none' && (
    <Sidebar
      words={words} mode={over ? 'full' : side} route={route} href={hrefOf} screen={lit} terminal={terminal} firstRun={firstRun} workspace={workspaceName}
      here={props.workspace}
      runner={props.runner} mac={mac} region={over || !sidebarOver} lights={desktop === 'mac'} lost={props.lost ?? 0}
      home={phone} onGo={go} onSearch={() => openPalette('all')} onSwitch={() => openPalette('workspaces')} onSettings={props.onSettings}
      onRunner={props.onRunner ?? props.onSettings} onLost={props.onLost}
      onToggle={toggleSidebar} onOpenAgent={openAgent}
    />
  )
  const pageRows = narrowPage(layout, mode)
  return (
    <Frame layout={layout} mode={paneHidden ? 'hidden' : mode} words={words} frameRef={root as never}
      data={{
        band: layout.band, viewport: phone ? 'phone' : 'wide', narrow: pageRows || undefined, sidebar: side, pane: paneHidden ? 'none' : mode,
        desktop, screen, workspace: props.workspace || undefined,
      }}
      before={<>
        <a className="g-skip" href="#g-page" onClick={event => { event.preventDefault(); if (root.current) focusRegion(root.current, 'page') }}>{words.skip}</a>
        {/* An open ticket's own head, or a terminal page's, is the top bar on a phone: Back, its name and menu (ov-1751). */}
        {tabs && !props.bare && !ownHead && (
          <header className="g-phonetop">
            <button type="button" className="g-switch" data-ui="switch" onClick={() => openPalette('workspaces')}>
              <span className="g-switch-name">{workspaceName}</span>
            </button>
            <Linking words={props.runner.busy} />
            <button type="button" className="ui-icon-button" data-ui="icon-button" aria-label={words.search} onClick={() => openPalette('all')}>
              <svg className="ui-icon" width="20" height="20" aria-hidden focusable="false"><use href="#i-search" /></svg>
            </button>
          </header>
        )}
      </>}
      nav={props.bare ? null : tabs ? (
        <TabBar busy={ownHead ? props.runner.busy : undefined} words={words} workspace={props.workspace} runner={props.runner}
          onOpenAgent={openAgent} onRunner={props.onRunner ?? props.onSettings} onSettings={props.onSettings} screen={legacy ? props.current ?? null : screen} href={hrefOf} onGo={go} />
      ) : (
        <>
          {sidebarEl(false)}
          {sidebarOver && side === 'rail' && (
            <>
              <div className="g-scrim" onPointerDown={() => actions.setSidebarOver(false)} />
              <div className="g-sidebar-over">{sidebarEl(true)}</div>
            </>
          )}
        </>
      )}
      page={props.page({ ...route, screen }, { narrow: pageRows, phone, shown: !pageHidden })}
      rail={<PaneRail words={words} mac={mac} open={mode === 'overlay'} urgent={urgent} onOpen={() => actions.setSheet(true)} />}
      pane={props.bare ? null : (
        <Pane words={words} mode={mode} mac={mac} canDock={!held}
          onFold={() => actions.togglePane('docked')} onCloseSheet={() => actions.setSheet(false)} onDock={() => actions.dockPane()}>
          {props.pane(mode, paneAt)}
        </Pane>
      )}
      after={<>
        <Palette open={palette !== null} tickets={palette === 'all' && !props.bare} workspace={props.workspace} heading={words.palette.tickets}
          onClose={() => setPalette(null)} commands={commands} onRun={runCommand} focusAfter={focusAfter} />
        <Dialog title={words.help.title} open={help} onClose={() => setHelp(false)} primary={words.help.close} onSubmit={() => setHelp(false)}>
          <KeyMap words={words} mac={mac} />
          {shortcuts && <Button variant="ghost" className="g-keymap-rebind" onClick={() => { setHelp(false); props.onTool?.(shortcuts.id) }}>{words.help.rebind}</Button>}
        </Dialog>
      </>}
    />
  )
}

/// The keyboard map, as rows of keys and what they do, from the same table
/// the keys are handled from.
export function KeyMap({ words, mac }: { words: ShellWords; mac: boolean }): ReactNode {
  const rows: [string, string][] = [
    [chord(mac, 'k'), words.keys.palette],
    [chord(mac, 'j'), words.keys.composer],
    [chord(mac, 'j', true), words.keys.pane],
    [chord(mac, '\\'), words.keys.sidebar],
    [chord(mac, 'o'), words.keys.workspace],
    [chord(mac, '['), words.keys.back],
    [chord(mac, ','), words.keys.settings],
    ['F6', words.keys.region],
    ['G I · B · P · L', words.keys.go],
    ['?', words.keys.help],
  ]
  return (
    <dl className="g-keymap">
      {rows.map(([keys, what]) => (
        <div key={keys}><dt className="ui-keys">{keys}</dt><dd>{what}</dd></div>
      ))}
    </dl>
  )
}
