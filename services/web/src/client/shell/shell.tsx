/// The pages Glacier's frame does not draw yet (ov-1742; ov-1760 removes
/// them). The frame (`glacier/shell/Shell.tsx`, mounted by `glacier-host.tsx`)
/// owns the sidebar, the navigation and the keyboard; this hosts what is
/// still the old screens in its page slot: the banners, the page head with
/// the view's title and at most one filled action, the status and
/// enrollment screens, Needs You, the Board, the Plan and a terminal opened
/// from the Agents list, and in its pane slot the old orchestrator pane.
///
/// Nothing of the old app's own frame is drawn (ov-1778): no Terminals list
/// or workspace link, no footer, no nav row. What they held has a place in
/// Glacier's: the runner's sheet (`RunnerSheet`, opened from the sidebar's
/// runner), Settings (the account's controls, `#settings`), the lost
/// terminals' sheet, and the palette (Workflow Runs, Commands, New Terminal).
///
/// Each of those keeps its DOM and mounts through `LegacyView`: a set of
/// parked nodes, moved into place on mount and back on dispose, so code that
/// finds them by id finds the same nodes wherever the frame has put them.
/// `ShellStore` is still what app.ts writes; this renders it and calls its
/// handlers.
///
/// Base UI's styles are ours (components.css), never injected:
/// `CSPProvider disableStyleElements` (set by the frame) keeps the strict
/// `style-src 'self'` intact. React Router supplies the navigation context
/// the page head needs; the URL is the frame's and WorkspaceHistory's.

import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { Route, Router, Routes, type Navigator } from 'react-router'

import { Button } from '../ui/button'
import { Select } from '../ui/field'
import { shell as defaultStore, type ShellPage, type ShellState, type ShellStore, type ShellTool } from './store'

/// A view the shell does not render itself. `mount` puts it in `host`,
/// `update` hears each new shell state while it is mounted, and `dispose`
/// takes it back out, leaving it as it was found.
export interface LegacyView {
  mount(host: HTMLElement): void
  update(state: ShellState): void
  dispose(): void
}

/// The nodes with these ids, parked in `#legacy` until the shell mounts them.
export function parked(...ids: string[]): LegacyView {
  let nodes: HTMLElement[] = []
  return {
    mount(host) {
      nodes = ids.map(id => document.getElementById(id)).filter((n): n is HTMLElement => !!n)
      host.append(...nodes)
    },
    update() {},
    dispose() {
      const park = document.getElementById('legacy')
      if (park) park.append(...nodes)
      nodes = []
    },
  }
}

/// The node with this id, lent to the shell from wherever it stands and put
/// back in the same place on dispose.
export function lent(id: string): LegacyView {
  let node: HTMLElement | null = null
  let parent: Node | null = null
  let next: Node | null = null
  return {
    mount(host) {
      node = document.getElementById(id)
      if (!node) return
      parent = node.parentNode
      next = node.nextSibling
      host.append(node)
    },
    update() {},
    dispose() {
      if (node && parent) parent.insertBefore(node, next && next.parentNode === parent ? next : null)
      node = parent = next = null
    },
  }
}

const VIEWS = {
  banners: parked('update', 'notify-invite', 'copy-note'),
  // The connection's notice and its Reconnect live in #work, which a Glacier
  // screen hides: while one shows, the notice stands above it.
  link: lent('link-note'),
  screens: parked('status', 'runners', 'door', 'connect', 'enroll', 'compare', 'join', 'work'),
  side: parked('workspace-side'),
  unenrolled: parked('side-unenrolled'),
}

function Legacy({ view, state, className, hidden }: { view: LegacyView; state: ShellState; className?: string; hidden?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    view.mount(host.current!)
    return () => view.dispose()
  }, [view])
  useLayoutEffect(() => view.update(state), [view, state])
  return <div className={className} ref={host} hidden={hidden} />
}

/// A page's heading. Needs You's nav label carries its count; the heading
/// doesn't.
function titleOf(page: ShellPage, state: ShellState): string {
  if (page === 'needs') return 'Needs You'
  if (page === 'landings') return 'Landings'
  if (page === 'engine') return state.tools.engine.label
  if (page === 'workflow') return state.tools.workflow.label
  if (page === 'ticket') return titleOf(state.nav.board.disabled ? 'needs' : 'board', state)
  return state.nav[page].label
}

function PageHead({ state, store }: { state: ShellState; store: ShellStore }) {
  const offered = state.startWork && (state.page === 'terminals' || state.page === 'board')
  const recovering = state.linkLost || (state.page === 'terminals' && state.terminalLost)
  const action = offered
    ? <Button id="show-start-work" className="control" variant={recovering || state.paneAsks ? 'secondary' : 'primary'}
      aria-haspopup="dialog" onClick={() => store.handlers.startWork()}>{state.startWork}</Button>
    : null
  const head = (page: ShellPage): ReactNode => <header className="page-head" data-page={page}>
    <p className="crumb">{[state.runner.label, state.repository].filter(Boolean).join(' · ')}</p>
    <div className="title-row">
      <h1 id="page-title">{titleOf(page, state)}</h1>
      {action}
    </div>
  </header>
  return <Routes location={{ pathname: `/${state.page}` }}>
    {(['terminals', 'needs', 'board', 'plan', 'landings', 'engine', 'workflow', 'ticket'] as const).map(page =>
      <Route key={page} path={`/${page}`} element={head(page)} />)}
  </Routes>
}

/// A router that goes nowhere: the head's `Routes` only picks which head to
/// draw for the page, and every link in it is a handler's.
function stay(): Navigator {
  const href = (to: Parameters<Navigator['createHref']>[0]) =>
    typeof to === 'string' ? to : `${to.pathname ?? ''}${to.search ?? ''}${to.hash ?? ''}`
  return { createHref: href, go() {}, push() {}, replace() {} }
}
const NOWHERE = stay()

/// What fills the frame's page slot: the banners, the head (at work, but not
/// over a terminal: its own bar names it), and the old screens. Before work
/// (Connect, enrolling, the runner screens) the frame is bare, with no sidebar and so no
/// Settings in it: a Settings button at the foot keeps the account's controls
/// and Sign Out in reach there, as the old footer did (ov-1778).
///
/// `screen` is a Glacier screen that stands in for the old page showing (the
/// Board, ov-1756, Landings, ov-1759, and the Plan, ov-1758): it takes the head's and the body's place, and the old
/// nodes stay mounted, hidden, for the code that finds them by id.
export function LegacyPage({ store = defaultStore, onSettings, screen }: { store?: ShellStore; onSettings?: () => void; screen?: (state: ShellState) => ReactNode }): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.read)
  const work = state.screen === 'work'
  const glacier = work ? screen?.(state) : null
  return <div className="page" data-screen={state.screen} data-page={work ? state.page : undefined}>
    <Legacy view={VIEWS.banners} state={state} className="banners" />
    {work && !glacier && state.page !== 'terminals' && <Router location={{ pathname: '/' }} navigator={NOWHERE}><PageHead state={state} store={store} /></Router>}
    {glacier && <Legacy view={VIEWS.link} state={state} className="page-link" />}
    {glacier}
    <Legacy view={VIEWS.screens} state={state} className="page-body" hidden={!!glacier} />
    {!work && !state.local && onSettings && <footer className="bare-foot">
      <Button variant="ghost" id="open-settings" aria-haspopup="dialog" onClick={onSettings}>Settings</Button>
    </footer>}
  </div>
}

/// The runner's sheet, opened from the runner in the sidebar's foot (ov-1751 §5: "Switching runner, adding one and
/// Devices go in its menu"): its health, the switch between runners, Add a New Runner, Devices, and the runners not set up
/// in this browser. What the old footer showed under every page.
export function RunnerSheet({ store = defaultStore, close }: { store?: ShellStore; close(): void }): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.read)
  const work = state.screen === 'work'
  return <div className="runner-sheet">
    <div className="runner-status" role="group" aria-label="Runner">
      <p className="runner-name">{state.runner.label}</p>
      {state.runners.length > 1 && <Select id="runner-picker" label="Switch Runner" items={state.runners} value={state.runner.id}
        container={document.getElementById('runner-sheet')}
        onChange={id => { if (id !== state.runner.id) store.handlers.pickRunner(id) }} />}
      <p className="runner-health">
        <span id="runner-health" role="status">{state.runner.health}</span>
        {state.runner.runtime && <span id="runtime-health">{state.runner.runtime}</span>}
      </p>
      {work && <Legacy view={VIEWS.unenrolled} state={state} />}
    </div>
    {work && !state.local && <div className="runner-tools">
      <Button variant="ghost" id="add-runner" onClick={() => { close(); store.handlers.addRunner() }}>Add a New Runner</Button>
      <Button variant="ghost" id="show-devices" aria-haspopup="dialog" onClick={() => { close(); store.handlers.devices() }}>Devices</Button>
    </div>}
  </div>
}

/// The app's own commands with no screen in the frame, for its palette (ov-1751 §5: Workflow Runs and Commands go to
/// the palette; New Terminal too), each by the words the old footer and head said.
export function legacyTools(state: ShellState): { id: string; label: string; disabled?: boolean; keys?: string }[] {
  if (state.screen !== 'work') return []
  const tools: { id: string; label: string; disabled?: boolean; keys?: string }[] = []
  if (state.startWork) tools.push({ id: 'start', label: state.startWork })
  for (const tool of ['orchestrator', 'workflow', 'engine', 'commands'] as const satisfies readonly ShellTool[]) {
    tools.push({ id: tool, label: state.tools[tool].label, disabled: state.tools[tool].disabled })
  }
  tools.push({ id: 'runner', label: state.runner.label ? `Runner: ${state.runner.label}` : 'Runner' })
  if (!state.local) tools.push({ id: 'add-runner', label: 'Add a New Runner' }, { id: 'devices', label: 'Devices' })
  if (state.lost) tools.push({ id: 'lost', label: `Lost Terminals (${state.lost})` })
  return tools
}

/// The old orchestrator pane, in the frame's pane slot.
export function LegacyPane({ store = defaultStore }: { store?: ShellStore }): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.read)
  return <Legacy view={VIEWS.side} state={state} className="side-pane" />
}
