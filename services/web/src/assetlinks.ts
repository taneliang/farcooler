/// `/.well-known/assetlinks.json` (ov-1965): the app host's one delegation of
/// its passkeys. Play services lets an Android app use a passkey for this
/// host's RP ID only when this file names the app and its signing
/// certificate, with `delegate_permission/common.get_login_creds`.
///
/// The list is `proto/android-apps.json`, which a runner reads too
/// (crates/protocol `android_apps`): it takes an assertion from
/// `android:apk-key-hash:` only for a certificate listed there. Only the
/// owner's release certificates. With none for this host the file isn't
/// served, as before (and `/.well-known/webauthn`, which would hand the
/// passkey to other web origins, never is: crates/web `passkey.rs`).
///
/// No `handle_all_urls`: the app opens no links of this host, so this hands
/// it the passkey and nothing else.

import apps from '../../../proto/android-apps.json'

export interface AndroidApp {
  package: string
  sha256_cert_fingerprints: string[]
}

const PRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/

/// The statements for `host` out of `list`, or null when it names no app.
/// A malformed entry is a list nobody checked, and serves nothing, as the
/// runner refuses the whole list too.
export function assetLinks(host: string, list: { hosts: Record<string, AndroidApp[]> } = apps): object[] | null {
  const all = Object.values(list.hosts ?? {}).flat()
  if (all.some(app => !PACKAGE.test(app.package) || !app.sha256_cert_fingerprints?.length || !app.sha256_cert_fingerprints.every(p => PRINT.test(p)))) return null
  const mine = list.hosts?.[host] ?? []
  if (!mine.length) return null
  return mine.map(app => ({
    relation: ['delegate_permission/common.get_login_creds'],
    target: { namespace: 'android_app', package_name: app.package, sha256_cert_fingerprints: app.sha256_cert_fingerprints },
  }))
}
