/// A Glacier root without react-dom (ov-1945): the store, sync layer, actions
/// and clock that `mountGlacier` makes, for a React Native tree. Everything
/// under protocol/, store/, sync/ and select/ runs unchanged on Hermes; only
/// screens/ and components/ draw the DOM.

import type { Transport } from '@farcooler/glacier-core/protocol/transport'
import type { Glacier } from '@farcooler/glacier-core/select/hooks'
import { initialState, Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { Clock } from '@farcooler/glacier-core/sync/clock'
import { Sync } from '@farcooler/glacier-core/sync/sync'

export function nativeGlacier(transport: Transport): Glacier & { dispose(): void } {
  const store = new Store(initialState())
  const sync = new Sync(store, transport)
  const actions = new Actions(store, transport)
  const clock = new Clock()
  return { store, sync, actions, clock, dispose() { sync.dispose(); clock.dispose() } }
}
