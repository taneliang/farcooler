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

export function nativeGlacier(transport: Transport): Glacier & { connected(live: boolean): void; dispose(): void } {
  const store = new Store(initialState())
  const sync = new Sync(store, transport)
  const actions = new Actions(store, transport)
  const clock = new Clock()
  /// Whether the runner is connected, each time that moves. While it isn't, what was read stays (`Sync.connected`).
  /// Once it is, again or for the first time: an answer that didn't reach it is back on its list, and the
  /// line that said so has nothing left to say (ov-2111). What the runner itself refused carries its code, and stays.
  const connected = (live: boolean): void => {
    sync.connected(live)
    if (!live) return
    const { refused } = store.read().ui
    if (refused.some(each => !each.code)) store.ui({ refused: refused.filter(each => each.code) })
  }
  return { store, sync, actions, clock, connected, dispose() { sync.dispose(); clock.dispose() } }
}
