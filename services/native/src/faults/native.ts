/// Keeping this phone's crashes, errors and failed screens, over the platform
/// (ov-2103). index.ts imports it before the app, so an error in the app's own
/// first lines is kept too: importing it is what starts it. The rules are
/// report.ts's, log.ts's and send.ts's, which know no platform.
///
/// - **A JavaScript error** nothing caught comes through React Native's global
///   handler, which still does what it did: in a release build it ends the app.
///   A promise nobody handled comes from Hermes.
/// - **A failed screen** comes from Held.tsx.
/// - **A native crash** is told by iOS's MetricKit on the launch after, and the
///   device module keeps it, read down to a signature, until it is here
///   (modules/fc-device/ios/Crashes.swift). Android has none yet.

import * as Application from 'expo-application'
import { randomUUID } from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import * as Updates from 'expo-updates'
import { Platform } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import { FaultLog } from './log'
import { type Build, buildOf, crashReport, errorReport } from './report'

/// No secret. Readable while the phone is locked, as the app may start then; in no backup and on no other phone.
const OPTIONS: SecureStore.SecureStoreOptions = { keychainService: 'fc.faults', keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }

export const faults = new FaultLog({
  get: key => SecureStore.getItem(key, OPTIONS),
  set: (key, value) => SecureStore.setItem(key, value, OPTIONS),
}, randomUUID)

/// The build an offset is into: with an over-the-air update running, that update's.
function build(): Build {
  const update = Updates.isEnabled && !Updates.isEmbeddedLaunch && Updates.updateId ? `-${Updates.updateId.slice(0, 8)}` : ''
  const system = Platform.OS === 'ios' ? (Platform.isMacCatalyst ? 'Mac Catalyst' : Platform.isPad ? 'iPadOS' : 'iOS') : 'Android'
  const release = Platform.OS === 'android' ? Platform.constants.Release : Platform.Version
  return buildOf(Application.nativeApplicationVersion, `${Application.nativeBuildVersion ?? ''}${update}`, `${system} ${release}`)
}

/// Each error once, though a screen's may be thrown on to the next Held.
const seen = new WeakSet<object>()
export function saw(error: unknown, screen?: string): void {
  // Never the cause of another.
  try {
    if (typeof error === 'object' && error !== null) {
      if (seen.has(error)) return
      seen.add(error)
    }
    faults.add(errorReport(error, build(), screen))
  } catch {}
}

/// React Native ends the app for a JavaScript error by raising this, which MetricKit then reports as a crash too.
const JAVASCRIPT_ENDED = 'RCTFatalException'

function takeCrashes(): void {
  try {
    const kept = JSON.parse(FcDevice.crashes?.() ?? '[]') as unknown[]
    if (!kept.length) return
    for (const one of kept) {
      const report = crashReport(one)
      // The error itself is here already and says more; without it, the crash is all there is.
      if (report && !(report.exception_name === JAVASCRIPT_ENDED && faults.items.some(item => item.report.kind === 'error'))) faults.add(report)
    }
    FcDevice.forgetCrashes?.(kept.length)
  } catch {}
}

/// The crashes the device module still holds go too: whose they are is not known.
function dropCrashes(): void {
  try { FcDevice.forgetCrashes?.((JSON.parse(FcDevice.crashes?.() ?? '[]') as unknown[]).length) } catch {}
}
/// `account` is signed in (account/native.ts). What another left here, its sign-in ended without a sign-out, is never sent to this one's runner.
export function faultsOf(account: string): void {
  if (faults.claim(account)) dropCrashes()
}
/// Signing out.
export function forgetFaults(): void {
  faults.forget()
  dropCrashes()
}

interface Globals {
  ErrorUtils?: { getGlobalHandler(): (error: unknown, fatal?: boolean) => void; setGlobalHandler(handler: (error: unknown, fatal?: boolean) => void): void }
  HermesInternal?: { enablePromiseRejectionTracker?(options: { allRejections: boolean; onUnhandled(id: number, error: unknown): void }): void }
}

// In development Metro's own error screens have these.
if (!__DEV__) {
  const { ErrorUtils, HermesInternal } = globalThis as Globals
  const before = ErrorUtils?.getGlobalHandler()
  ErrorUtils?.setGlobalHandler((error, fatal) => {
    saw(error)
    before?.(error, fatal)
  })
  HermesInternal?.enablePromiseRejectionTracker?.({ allRejections: true, onUnhandled: (_id, error) => saw(error) })
  takeCrashes()
  FcDevice.addListener?.('onCrash', takeCrashes)
}
