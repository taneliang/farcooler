/// The pages Glacier's frame does not draw (ov-1742, ov-1760): the status and
/// enrollment screens and the Workflow Runs sheet, hosted in its page slot, and
/// the runner's sheet. Each keeps its DOM and mounts through `LegacyView`: a set
/// of parked nodes, moved into place on mount and back on dispose, so code that
/// finds them by id finds the same nodes wherever the frame has put them.
/// `ShellStore` is what app.ts writes; this renders it and calls its handlers.
/// `notices` is said as toasts, one at a time.
///
/// Base UI's styles are ours (components.css), never injected:
/// `CSPProvider disableStyleElements` (set by the frame) keeps the strict
/// `style-src 'self'` intact.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'

import { createNotifier, Toasts } from '../ui'
import { Button } from '../ui/button'
import { Select } from '../ui/field'
import type { Notices } from '../notices'
import { shell as defaultStore, type ShellState, type ShellStore, type ShellTool } from './store'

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

const VIEWS = {
  screens: parked('status', 'runners', 'door', 'connect', 'enroll', 'compare', 'join', 'work'),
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

/// The page's notices as toasts (ov-1751 §5), one at a time. Each notice is one toast, added when it is said and
/// taken away when cleared; dismissing one clears it and tells whoever said it. While a notice that `stays` is up,
/// later ones aren't added, so none covers it; Escape or a swipe only brings it back.
export function NoticeToasts({ notices }: { notices: Notices }): ReactNode {
  const [notifier] = useState(createNotifier)
  useEffect(() => {
    const shown = new Map<string, { toast: string; notice: unknown }>()
    const draw = (): void => {
      const now = notices.read()
      for (const [id, held] of shown) {
        if (now.get(id) === held.notice) continue
        shown.delete(id)
        notifier.manager.close(held.toast)
      }
      const staying = [...now].find(([, notice]) => notice.stays)?.[0]
      for (const [id, notice] of now) {
        if (shown.has(id) || (staying !== undefined && id !== staying)) continue
        const toast = notifier.notify({
          ...notice,
          name: id,
          // Ours to close: a dismissal is the person's only while this notice still stands.
          dismissed: () => {
            if (shown.get(id)?.toast !== toast) return
            shown.delete(id)
            if (notice.stays) return draw()
            notices.clear(id)
            notice.dismissed?.()
          },
        })
        shown.set(id, { toast, notice })
      }
    }
    draw()
    const stop = notices.subscribe(draw)
    return () => {
      stop()
      for (const [id, held] of shown) {
        shown.delete(id)
        notifier.manager.close(held.toast)
      }
    }
  }, [notices, notifier])
  return <Toasts notifier={notifier} />
}

/// What fills the frame's page slot: the old screens. Before work (Connect, enrolling, the runner screens) the frame is bare,
/// with no sidebar and so no Settings in it: a Settings button at the foot keeps the account's controls and Sign Out
/// in reach there, as the old footer did (ov-1778).
///
/// `screen` is a Glacier screen that stands in for the old page showing (the Board, ov-1756, Landings, ov-1759, the
/// Plan, ov-1758, a ticket, ov-1757, a terminal, ov-1760): it takes the body's place, and the old nodes stay mounted,
/// hidden, for the code that finds them by id.
export function LegacyPage({ store = defaultStore, onSettings, screen }: { store?: ShellStore; onSettings?: () => void; screen?: (state: ShellState) => ReactNode }): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.read)
  const work = state.screen === 'work'
  const glacier = work ? screen?.(state) : null
  return <div className="page" data-screen={state.screen} data-page={work ? state.page : undefined}>
    <NoticeToasts notices={store.notices} />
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
  for (const tool of ['workflow', 'shortcuts'] as const satisfies readonly ShellTool[]) {
    tools.push({ id: tool, label: state.tools[tool].label, disabled: state.tools[tool].disabled })
  }
  tools.push({ id: 'runner', label: state.runner.label ? `Runner: ${state.runner.label}` : 'Runner' })
  if (!state.local) tools.push({ id: 'add-runner', label: 'Add a New Runner' }, { id: 'devices', label: 'Devices' })
  if (state.lost) tools.push({ id: 'lost', label: `Lost Terminals (${state.lost})` })
  return tools
}
