/// What of the native parts answers on a Mac (ov-2260): one check each, sent to the local test setup's log like the
/// other device checks, for scripts/mac-shoot.mjs to tell and the report to quote. None on a phone or an iPad.
///
/// None asks the person for anything, as no one is at a CI Mac: a permission is read, never requested. An unsigned app is
/// refused the Keychain and Apple's push service, and then the refusal is the answer.

import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import * as Updates from 'expo-updates'
import { getCameraPermissionsAsync } from 'expo-image-picker'
import { Dimensions, PixelRatio, Platform } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import { ACCESSORY } from '../wiring/strip'
import { GLASS } from '../screens/glass'

const KEY = 'fc-test-mac'
/// What scripts/mac-shoot.mjs names the session key it leaves in the app's defaults, as another program could (ov-2264).
const PLANTED = 'fc-test-planted'
const OPTIONS = { keychainService: 'fc.test' }

/// Apple's push service can leave a request unanswered.
const within = <T,>(seconds: number, asked: Promise<T>): Promise<T> => Promise.race([
  asked,
  new Promise<never>((_, no) => setTimeout(() => no(new Error(`no answer in ${seconds} s`)), seconds * 1000)),
])

const checks: Record<string, () => Promise<string>> = {
  /// How the system says it draws the app, which is to be in the Mac's idiom (ov-2280): the run fails for another.
  async window() {
    const { width, height } = Dimensions.get('window')
    const idiom = (Platform.constants as { interfaceIdiom?: string }).interfaceIdiom
    return `iOS ${Platform.Version}, ${idiom === 'mac' ? 'the Mac’s idiom' : `the ${idiom} idiom`}, ${width} by ${height} points at ${PixelRatio.get()}x, glass ${GLASS}, bar accessory ${ACCESSORY}`
  },
  async keychain() {
    SecureStore.setItem(KEY, 'kept', OPTIONS)
    const read = SecureStore.getItem(KEY, OPTIONS)
    if (read !== 'kept') throw new Error(`the Keychain read back ${String(read)}`)
    await SecureStore.deleteItemAsync(KEY, OPTIONS)
    return 'the Keychain kept a value and gave it back'
  },
  async noticeKey() {
    if (!FcDevice.makeNoticeKey) throw new Error('no notice keys here')
    const point = FcDevice.makeNoticeKey(KEY, KEY)
    FcDevice.forgetNoticeKey?.(KEY)
    return `made a notice key, ${point.length} characters`
  },
  async notices() {
    const { status, canAskAgain } = await within(15, Notifications.getPermissionsAsync())
    return `permission ${status}, ${canAskAgain ? 'can ask' : 'can’t ask'}`
  },
  async pushToken() {
    const { type } = await within(20, Notifications.getDevicePushTokenAsync())
    return `Apple gave a push token (${type})`
  },
  async camera() {
    const { status } = await within(15, getCameraPermissionsAsync())
    return `permission ${status}`
  },
  async updates() {
    if (!Updates.isEnabled) throw new Error('updates are off')
    return `on, ${Updates.isEmbeddedLaunch ? 'running the embedded one' : `running ${Updates.updateId}`}, runtime ${Updates.runtimeVersion}`
  },
  /// The session key is kept in the Keychain and nowhere else (ios/SessionKeys.swift, ov-2264): one that is only in the
  /// app's defaults opens on this Mac, and must not sign. `sessionKey`, next, makes one and signs with it, and
  /// mac-shoot.mjs then looks for it in the defaults.
  async plantedKey() {
    let signed = false
    try {
      FcDevice.signBytes(PLANTED, 'AAAA')
      signed = true
    } catch (e) {
      if (!String((e as Error).message).includes(`No session key named ${PLANTED}`)) throw e
    }
    if (signed) throw new Error('SIGNED with a session key that was only in the app’s defaults')
    return 'a session key that was only in the app’s defaults was not used'
  },
}

export const MAC: Record<string, () => Promise<string>> = Platform.OS === 'ios' && Platform.isMacCatalyst ? checks : {}
