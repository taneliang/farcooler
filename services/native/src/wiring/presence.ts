/// The app coming back, and the network with it (ov-2116): what the connection
/// (runner/link.ts) dials on without waiting.
///
/// "Back" is from the background. An iPhone's passkey sheet, Face ID and
/// Control Centre only make the app `inactive`, and it never left.

import { AppState } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import type { Presence } from '../runner/link'

export const presence: Presence = {
  away: () => AppState.currentState === 'background',
  onBack(listener) {
    let left = AppState.currentState === 'background'
    // The wall clock, which goes on while iOS has the app frozen.
    let at = Date.now()
    const app = AppState.addEventListener('change', state => {
      if (state === 'background') {
        if (!left) at = Date.now()
        left = true
      } else if (state === 'active' && left) {
        left = false
        listener(Math.max(0, Date.now() - at))
      }
    })
    const network = FcDevice.addListener?.('onNetwork', () => listener())
    return () => {
      app.remove()
      network?.remove()
    }
  },
  onAway(listener) {
    const app = AppState.addEventListener('change', state => { if (state === 'background') listener() })
    return () => app.remove()
  },
}
