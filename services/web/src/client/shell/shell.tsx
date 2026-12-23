/// What the app draws in Glacier's frame that Glacier doesn't: the sign-in and
/// enrollment screens (`Parked`), the page's toasts and the runner's sheet.
/// `ShellStore` is what app.ts writes; this renders it and calls its handlers.
///
/// Base UI's styles are ours (components.css), never injected:
/// `CSPProvider disableStyleElements` (set by the frame) keeps the strict
/// `style-src 'self'` intact.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'

import { createNotifier, Toasts } from '../ui'
import { Button } from '../ui/button'
import { Select } from '../ui/field'
import type { Notices } from '../notices'
import { shell as defaultStore, type ShellState, type ShellStore } from './store'

/// The nodes with these ids (space-separated), drawn here and put back in index.html's `#parked` after: code that finds them by id finds
/// the same nodes in either place.
export function Parked({ ids, className, hidden }: { ids: string; className?: string; hidden?: boolean }): ReactNode {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const nodes = ids.split(' ').map(id => document.getElementById(id)).filter(n => n !== null)
    host.current!.append(...nodes)
    return () => document.getElementById('parked')?.append(...nodes)
  }, [ids])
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

/// The runner's sheet, opened from the runner in the sidebar's foot (ov-1751 §5: "Switching runner, adding one and
/// Devices go in its menu"): its health, the switch between runners, Add a New Runner, Devices, and the runners not set up
/// in this browser.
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
      {work && <Parked ids="side-unenrolled" />}
    </div>
    {work && !state.local && <div className="runner-tools">
      <Button variant="ghost" id="add-runner" onClick={() => { close(); store.handlers.addRunner() }}>Add a New Runner</Button>
      <Button variant="ghost" id="show-devices" aria-haspopup="dialog" onClick={() => { close(); store.handlers.devices() }}>Devices</Button>
    </div>}
  </div>
}

/// The app's own commands with no screen in the frame, for its palette (ov-1751 §5: Commands goes to the
/// palette; New Terminal too).
export function appTools(state: ShellState): { id: string; label: string; disabled?: boolean }[] {
  if (state.screen !== 'work') return []
  const tools: { id: string; label: string; disabled?: boolean }[] = []
  if (state.startWork) tools.push({ id: 'start', label: state.startWork })
  tools.push({ id: 'shortcuts', label: state.tools.shortcuts.label, disabled: state.tools.shortcuts.disabled })
  tools.push({ id: 'runner', label: state.runner.label ? `Runner: ${state.runner.label}` : 'Runner' })
  if (!state.local) tools.push({ id: 'add-runner', label: 'Add a New Runner' }, { id: 'devices', label: 'Devices' }, { id: 'add-device', label: 'Add a Device' })
  if (state.lost) tools.push({ id: 'lost', label: `Lost Terminals (${state.lost})` })
  return tools
}
