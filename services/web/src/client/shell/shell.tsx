/// The pages Glacier's frame does not draw yet (ov-1742; ov-1760 removes
/// them). The frame (`glacier/shell/Shell.tsx`, mounted by `glacier-host.tsx`)
/// owns the sidebar, the navigation and the keyboard; this hosts what is
/// still the old screens in its page slot: the banners, the page head with
/// the view's title and at most one filled action, the status and
/// enrollment screens, Terminals, Needs You, the Board and the Plan, and in
/// its pane slot the old orchestrator pane.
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

const TOOLS: ShellTool[] = ['orchestrator', 'engine', 'workflow', 'commands']

const VIEWS = {
  banners: parked('update', 'notify-invite', 'copy-note'),
  screens: parked('status', 'runner-add', 'connect', 'enroll', 'compare', 'join', 'work'),
  account: parked('bar-count', 'who', 'web-push', 'web-push-note', 'show-account', 'show-saved-copies', 'sign-out-form'),
  side: parked('workspace-side'),
  unenrolled: parked('side-unenrolled'),
  terminals: parked('workspace-link', 'terminal-list'),
}

function Legacy({ view, state, className }: { view: LegacyView; state: ShellState; className?: string }) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    view.mount(host.current!)
    return () => view.dispose()
  }, [view])
  useLayoutEffect(() => view.update(state), [view, state])
  return <div className={className} ref={host} />
}

/// A page's heading. Needs You's nav label carries its count; the heading
/// doesn't.
function titleOf(page: ShellPage, state: ShellState): string {
  if (page === 'needs') return 'Needs You'
  if (page === 'engine') return state.tools.engine.label
  if (page === 'workflow') return state.tools.workflow.label
  if (page === 'ticket') return titleOf(state.nav.board.disabled ? 'needs' : 'board', state)
  return state.nav[page].label
}

function PageHead({ state, store }: { state: ShellState; store: ShellStore }) {
  const offered = state.startWork && (state.page === 'terminals' || state.page === 'board')
  const recovering = state.linkLost || (state.page === 'terminals' && state.terminalLost)
  const action = offered
    ? <Button id="show-start-work" className="control" variant={recovering ? 'secondary' : 'primary'}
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
    {(['terminals', 'needs', 'board', 'plan', 'engine', 'workflow', 'ticket'] as const).map(page =>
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

/// What fills the frame's page slot: the banners, the head (only at work),
/// the old screens, and the account's controls where the rail's footer was.
export function LegacyPage({ store = defaultStore }: { store?: ShellStore }): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.read)
  const work = state.screen === 'work'
  return <div className="page" data-screen={state.screen} data-page={work ? state.page : undefined}>
    <Legacy view={VIEWS.banners} state={state} className="banners" />
    {work && <Router location={{ pathname: '/' }} navigator={NOWHERE}><PageHead state={state} store={store} /></Router>}
    {work && state.page === 'terminals' && <Legacy view={VIEWS.terminals} state={state} className="rail-terminals" />}
    <Legacy view={VIEWS.screens} state={state} className="page-body" />
    <footer className="rail-footer" aria-label="Account">
      {work && <div className="runner-status" role="group" aria-label="Runner">
        {/* The runner's health, and the switch between runners: the frame's foot has the name only, as a tooltip. */}
        {state.runners.length > 1 && <Select id="runner-picker" label="Switch Runner" hideLabel items={state.runners} value={state.runner.id}
          onChange={id => { if (id !== state.runner.id) store.handlers.pickRunner(id) }} />}
        <p className="runner-health">
          <span id="runner-health" role="status">{state.runner.health}</span>
          {state.runner.runtime && <span id="runtime-health">{state.runner.runtime}</span>}
        </p>
        <Legacy view={VIEWS.unenrolled} state={state} />
      </div>}
      {work && <div className="runner-tools" role="group" aria-label="Workspace tools">
        {/* What the frame has no screen for yet: they leave as ov-1760 moves each over. */}
        <Button variant="ghost" id="show-terminals" aria-current={state.page === 'terminals' || undefined}
          onClick={() => store.handlers.showTab('terminals')}>{state.nav.terminals.label}</Button>
        {TOOLS.map(tool => <Button key={tool} variant="ghost" id={`show-${tool}`} disabled={state.tools[tool].disabled}
          aria-keyshortcuts={state.tools[tool].keys} aria-haspopup={tool === 'commands' ? 'dialog' : undefined}
          onClick={() => store.handlers.tool(tool)}>{state.tools[tool].label}</Button>)}
      </div>}
      {work && !state.local && <div className="runner-tools">
        <Button variant="ghost" id="add-runner" onClick={() => store.handlers.addRunner()}>Add Runner</Button>
        <Button variant="ghost" id="show-devices" aria-haspopup="dialog" onClick={() => store.handlers.devices()}>Devices</Button>
      </div>}
      <Legacy view={VIEWS.account} state={state} className="account" />
    </footer>
  </div>
}

/// The old orchestrator pane, in the frame's pane slot.
export function LegacyPane({ store = defaultStore }: { store?: ShellStore }): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.read)
  return <Legacy view={VIEWS.side} state={state} className="side-pane" />
}
