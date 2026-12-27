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
    const app = AppState.addEventListener('change', state => {
      if (state === 'background') left = true
      else if (state === 'active' && left) {
        left = false
        listener()
      }
    })
    const network = FcDevice.addListener?.('onNetwork', listener)
    return () => {
      app.remove()
      network?.remove()
    }
  },
}
