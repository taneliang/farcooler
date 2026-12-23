/// Where an assertion by one of an app host's passkeys may come from (ov-2022,
/// ov-2026's C-3): the host's own page, and each Android build the host
/// delegates to. An iPhone app's says the page's origin (ov-2053). An Android
/// app's says `android:apk-key-hash:` and its signing certificate's SHA-256,
/// and counts only for a certificate in `proto/android-apps.json`: the list
/// the host serves as `assetlinks.json` (assetlinks.ts) and a runner checks a
/// login by (crates/protocol `android_apps`). It is empty until the owner
/// lists a release certificate, and then only the page's origin is taken.

import apps from '../../../../proto/android-apps.json'

export interface AppList {
  hosts: Record<string, { package: string; sha256_cert_fingerprints: string[] }[]>
}

const PRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/

/// The origin Credential Manager writes for an app signed with the
/// certificate whose SHA-256 `keytool` prints as `print`.
function androidOrigin(print: string): string {
  const digest = String.fromCharCode(...print.split(':').map(pair => parseInt(pair, 16)))
  return `android:apk-key-hash:${btoa(digest).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')}` // platform copy: a WebAuthn origin, never shown
}

/// Every origin `rpId`'s passkey may sign from. A malformed entry anywhere in
/// the list is a list nobody checked, and admits the page alone, as the
/// runner's `passkey_origins` does.
export function passkeyOrigins(rpId: string, list: AppList = apps): string[] {
  const page = `https://${rpId}`
  const all = Object.values(list.hosts ?? {}).flat()
  if (all.some(app => !PACKAGE.test(app.package) || !app.sha256_cert_fingerprints?.length || !app.sha256_cert_fingerprints.every(print => PRINT.test(print)))) return [page]
  const mine = Object.hasOwn(list.hosts ?? {}, rpId) ? list.hosts[rpId]! : []
  return [page, ...mine.flatMap(app => app.sha256_cert_fingerprints.map(androidOrigin))]
}
