/// Whether the person wants the chat in a column of its own where there is room (ov-2273): this device's choice, kept with
/// the app's other small things. It is shown until it is hidden.

import * as SecureStore from 'expo-secure-store'

const OPTIONS: SecureStore.SecureStoreOptions = { keychainService: 'fc.window', keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }
const NAME = 'chat-beside'

/// What can't be read is as it was never chosen, and what can't be written lasts until the app quits.
export function readBeside(): boolean {
  try { return SecureStore.getItem(NAME, OPTIONS) !== '0' } catch { return true }
}
export function keepBeside(beside: boolean): void {
  try { SecureStore.setItem(NAME, beside ? '1' : '0', OPTIONS) } catch { /* as above */ }
}
