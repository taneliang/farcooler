/// Glacier's root (ARCHITECTURE.md, "Layers"): the one place that makes the
/// store, the sync layer and the actions for a runner's transport and gives
/// them to the screens. The only Glacier module the rest of the client may
/// import.

import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { Transport } from './protocol/transport'
import { GlacierContext, type Glacier } from './select/hooks'
import { Store } from './store/store'
import { Actions } from './sync/actions'
import { Sync, type SyncOptions } from './sync/sync'

export interface Mounted extends Glacier {
  root: Root
  render(screen: ReactNode): void
  dispose(): void
}

/// Make a Glacier root in `host` over `transport`. One per connected runner.
export function mountGlacier(host: HTMLElement, transport: Transport, options: SyncOptions = {}): Mounted {
  const store = new Store()
  const sync = new Sync(store, transport, options)
  const actions = new Actions(store, transport)
  const root = createRoot(host)
  const glacier: Glacier = { store, sync, actions }
  return {
    ...glacier,
    root,
    render(screen) {
      root.render(<GlacierContext.Provider value={glacier}>{screen}</GlacierContext.Provider>)
    },
    dispose() {
      root.unmount()
      sync.dispose()
    },
  }
}

export { Board } from './screens/Board'
export { Thread } from './screens/Thread'
export { MemoryRunner } from './protocol/memory'
export { PushTransport, type Delay, type PushLink, type TopicRead } from './protocol/push'
export { parseRoute, routeUrl, type Route } from './route/route'
