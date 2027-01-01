/// Where the places are kept (keep.ts): beside the unfinished messages (drafts/native.ts), by the same system store, on both
/// systems.

import * as SecureStore from 'expo-secure-store'

import { PlacesKeeper } from './keep'

const OPTIONS: SecureStore.SecureStoreOptions = { keychainService: 'fc.places', keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
const NAME = 'places'

/// The stand-in runner's aren't kept, as its words aren't.
export const STAND_IN: string | null = null

export const places = new PlacesKeeper({
  get: () => SecureStore.getItem(NAME, OPTIONS),
  set: value => SecureStore.setItem(NAME, value, OPTIONS),
})
