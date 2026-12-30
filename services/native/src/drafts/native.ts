/// Where an unfinished message is kept (ov-2209, keep.ts): the Keychain, or on
/// Android the Keystore's encryption, through expo-secure-store. The system
/// keeps it encrypted while the phone is locked, in no backup, and on no other
/// phone.

import * as SecureStore from 'expo-secure-store'
import { AppState } from 'react-native'

import type { Store } from '@farcooler/glacier-core/store/store'
import { Drafts } from './keep'

const OPTIONS: SecureStore.SecureStoreOptions = { keychainService: 'fc.drafts', keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
const NAME = 'drafts'

export const drafts = new Drafts({
  get: () => SecureStore.getItem(NAME, OPTIONS),
  set: value => SecureStore.setItem(NAME, value, OPTIONS),
})

const after = (run: () => void, ms: number) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) }

/// Restore into `store` and keep it, until the returned function is called. Written at once as the app leaves the
/// front, which iOS does before it ends it, and before the phone can lock.
export function keepDrafts(runner: string, store: Store): () => void {
  let keeper: ReturnType<Drafts['keep']>
  try {
    keeper = drafts.keep(runner, store, after)
  } catch {
    // A platform with no key store (the app's web export): nothing is kept.
    return () => {}
  }
  const front = AppState.addEventListener('change', () => keeper.flush())
  return () => { front.remove(); keeper.stop() }
}
