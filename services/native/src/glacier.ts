/// A Glacier root without react-dom (ov-1945): the store, sync layer, actions
/// and clock that `mountGlacier` makes, for a React Native tree. Everything
/// under protocol/, store/, sync/ and select/ runs unchanged on Hermes; only
/// screens/ and components/ draw the DOM.

import type { Transport } from '../../web/src/client/glacier/protocol/transport'
import type { Glacier } from '../../web/src/client/glacier/select/hooks'
import { initialState, Store } from '../../web/src/client/glacier/store/store'
import { Actions } from '../../web/src/client/glacier/sync/actions'
import { Clock } from '../../web/src/client/glacier/sync/clock'
import { Sync } from '../../web/src/client/glacier/sync/sync'

export function nativeGlacier(transport: Transport): Glacier & { dispose(): void } {
  const store = new Store(initialState())
  const sync = new Sync(store, transport)
  const actions = new Actions(store, transport)
  const clock = new Clock()
  return { store, sync, actions, clock, dispose() { sync.dispose(); clock.dispose() } }
}
