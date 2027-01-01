/// The account and this phone, over the platform (ov-2022): the Keychain or
/// Keystore through expo-secure-store, the system's browser sheet through
/// expo-web-browser, and randomness from expo-crypto. The rules are relay.ts's
/// and phone.ts's, which know none of these.

import { getRandomBytes } from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import * as WebBrowser from 'expo-web-browser'
import { Platform } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import { drafts } from '../drafts/native'
import { faultsOf, forgetFaults } from '../faults/native'
import { vault } from '../kept/native'
import { places } from '../places/native'
import { installPinCrypto } from '../signin/web-crypto'
import { CANARY } from './channel'
import { Phone } from './phone'
import { type Kept, Relay } from './relay'

installPinCrypto(getRandomBytes)

/// Readable only while this phone is unlocked, and in no backup and on no other phone.
const OPTIONS: SecureStore.SecureStoreOptions = { keychainService: 'fc.account', keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }

/// Where the platform has none (the app's tree on react-native-web, scripts/nav-walk.mjs), nothing is ever kept, and the app is signed out.
const kept: Kept = {
  get(key) {
    try {
      return SecureStore.getItem(key, OPTIONS) || null
    } catch {
      return null
    }
  },
  set: (key, value) => SecureStore.setItem(key, value, OPTIONS),
  // Written over, not deleted: expo-secure-store deletes only later, which could take a value set since.
  remove: key => SecureStore.setItem(key, '', OPTIONS),
}

export const relay = new Relay({
  kept,
  channel: CANARY,
  fetch: (url, init) => fetch(url, init),
  async browse(url, redirect) {
    const done = await WebBrowser.openAuthSessionAsync(url, redirect)
    return done.type === 'success' ? done.url : null
  },
  random: getRandomBytes,
})

/// What this phone kept of its crashes (ov-2103) and unfinished messages (ov-2209) is the account's that is signed in:
/// before any screen or runner hears of it.
const own = (): void => { if (relay.account) { faultsOf(relay.account.id); drafts.claim(relay.account.id); places.claim(relay.account.id) } }
own()
relay.onAccount(own)

let phone: Phone | null = null
/// This phone for the account signed in, or null.
export function phoneNow(): Phone | null {
  const { account } = relay
  if (phone && phone.account !== account) phone = null
  if (account && !phone) {
    const made = phone = new Phone({ kept, device: FcDevice, call: relay.call, random: getRandomBytes, now: () => Date.now(), rpId: CANARY.appHost }, account)
    prune(made)
    made.onChange(() => prune(made))
  }
  return phone
}

/// A sign-in the relay ended takes the kept lists with it (ov-2207).
relay.onAccount(() => { if (!relay.account) vault.clear() })

/// The kept lists of runners the account's pins no longer name go. Not while the pins can't be read: a locked phone
/// reads none, and every file would look like a stranger's.
const prune = (of: Phone): void => { if (of.passkey) vault.drop(of.runners.map(runner => runner.id)) }

/// Sign out: the kept lists (ov-2207), every key and pin list on this phone first, with what it kept of its crashes (ov-2103) and unfinished messages (ov-2209), then the account's tokens and its notifications.
/// `pushToken` is where Apple reaches this phone (notices/native.ts `leaveNotices`).
export async function signOut(pushToken: string | null): Promise<void> {
  vault.clear()
  phoneNow()?.forget()
  forgetFaults()
  // Never keeps the sign-out from finishing.
  try { drafts.forget() } catch {}
  try { places.forget() } catch {}
  await relay.signOut(pushToken)
}

/// What a runner somewhere else is dialed with (runner/remote.ts), beside the bridge.
export const remoteParts = (of: Phone) => ({
  phone: of,
  device: FcDevice,
  call: relay.call,
  rpId: CANARY.appHost,
  label: Platform.OS === 'ios' ? (Platform.isMacCatalyst ? 'Mac app' : Platform.isPad ? 'iPad app' : 'iPhone app') : 'Android app',
  memory: {
    get: (key: string) => kept.get(name(key)),
    set: (key: string, value: string) => kept.set(name(key), value),
    remove: (key: string) => kept.remove(name(key)),
  },
})
/// The key store takes letters, digits and `._-` in a name.
const name = (key: string): string => key.replace(/[^A-Za-z0-9._-]/g, '_')
