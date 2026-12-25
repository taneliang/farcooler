/// This phone's sign-in (ov-1965, ov-2053): the passkey through Credential
/// Manager or Apple's own sheet, and a session key in the Keystore or the
/// Secure Enclave, as the two signers fc-web's sign-in asks for. A
/// browser hands fc-web `navigator.credentials.get` and a WebCrypto key; the
/// app hands it these, so the runner's enrollment, its login and its session
/// keys are the web's, unchanged (crates/daemon `enrollment::session_keys`).
///
/// - **The passkey** is made for the app host (the RP ID every passkey of this
///   channel has), which Play services allows only because the host's
///   `assetlinks.json` names this build's certificate. Its assertions say
///   `android:apk-key-hash:…`, which the runner takes for that certificate
///   alone (proto/android-apps.json). iOS allows one because the host's
///   `apple-app-site-association` names this app (services/web
///   apple-association.ts), and its assertions say `https://<app host>`, as
///   the host's page does.
/// - **The session key** is made in the Keystore (StrongBox, else the TEE)
///   or the Secure Enclave, never leaves it, and signs each reconnect until it
///   is revoked, once the runner has proof of where it is (ov-2167), or for the
///   seven days a runner gives it without, with no prompt, while the phone is
///   unlocked. The passkey's verified signature enrolls it, as a browser's. A
///   phone that has only software to keep it in keeps none, and the passkey
///   signs in each time.
///
/// No React Native imports: the Node tests run this over a fake module.

import { type Assertion, assertionOf, createRequest, fromB64, getRequest, madePasskey, passkeyLine, pointOf, rawSignature, sessionLine, toB64 } from './webauthn'

/// What this needs of modules/fc-device.
export interface DeviceModule {
  /// `account`: whose key it will be, which an Android phone puts in the key's own certificate as it makes it (ov-2167).
  sessionKey(alias: string, account?: string): { publicKey: string; securityLevel: string; hardware: boolean }
  signBytes(alias: string, data: string): string
  forgetSessionKey(alias: string): boolean
  /// What shows a runner that `alias`'s key is in this phone's hardware, and which phone this is to `account`'s runners
  /// (ov-2167): JSON for fc-web's `keepSessionKey`, passed on unread. It takes a name and never a key. An iPhone asks Apple.
  provePhoneKey?(alias: string, account: string): Promise<string>
  /// A key for the notices a runner seals beside the session key `fingerprint`: its public point, base64url. An iPhone's alone.
  makeNoticeKey?(fingerprint: string, runner: string): string
  forgetNoticeKey?(fingerprint: string): void
  forgetNoticeKeys?(): void
  passkeyCreate(requestJson: string): Promise<string>
  passkeyGet(requestJson: string): Promise<string>
}

/// ASAuthorizationError's numbers: canceled, this device already has one (iOS
/// 18), and this device isn't set up for passkeys (iOS 26). An app its host
/// doesn't list gets 1004, failed.
const APPLE: Record<string, string> = { 1001: 'declined', 1006: 'exists', 1010: 'no_provider' }

/// Credential Manager's refusal, as the word fc-web and the screens read:
/// `declined` (the person closed the sheet), `exists` (this phone already has
/// one), `no_provider` (no Play services or no Google account: below Android
/// 14 the only passkey provider; from 14, no provider turned on), else
/// `failed`. Read from the exception's `type` string: a release build's class
/// names are R8's (ov-2043). An iPhone's is read from Apple's error number
/// alone (Passkeys.swift): its words are in the person's language. The
/// platform's own words stay on the error's `cause`.
export function refusal(error: unknown): Error {
  const text = String((error as Error)?.message ?? error)
  const apple = /ASAuthorizationError (\d+)/.exec(text)
  if (apple) return new Error(APPLE[apple[1]!] ?? 'failed', { cause: error })
  if (/Cancellation|TYPE_USER_CANCELED/.test(text)) return new Error('declined', { cause: error })
  if (/INVALID_STATE|InvalidState|already/i.test(text)) return new Error('exists', { cause: error })
  if (/no provider|NoCredential|ProviderConfiguration|TYPE_NO_CREDENTIAL|TYPE_NO_CREATE_OPTIONS|PROVIDER_CONFIGURATION/i.test(text)) return new Error('no_provider', { cause: error })
  return new Error('failed', { cause: error })
}

/// A new passkey for `rpId`, and the line its enrollment offers as Key A.
/// `challenge` is the runner's: no attestation is asked, so it proves only
/// that this answer is fresh.
export async function makePasskey(device: DeviceModule, o: { rpId: string; userId: Uint8Array; name: string; challenge: Uint8Array; exclude?: Uint8Array[] }) {
  let json: string
  try {
    json = await device.passkeyCreate(createRequest(o))
  } catch (e) {
    throw refusal(e)
  }
  const made = madePasskey(json)
  return { ...made, json, line: passkeyLine(made.spki, o.rpId, 'farcooler-app') }
}

/// fc-web's `assert(challenge, verify)` over this phone's passkey `id`.
export function passkeyAssert(device: DeviceModule, rpId: string, id: Uint8Array) {
  return async (challenge: Uint8Array, verify = false): Promise<Assertion> => {
    let json: string
    try {
      json = await device.passkeyGet(getRequest({ rpId, challenge, allow: [id], verify }))
    } catch (e) {
      throw refusal(e)
    }
    return assertionOf(json)
  }
}

/// The session key named `alias`: its line, where it lives, and
/// fc-web's `sign(data)`, r then s. Throws `no_secure_key` on a phone that
/// could keep it only in software (ov-2026, N-6).
export function sessionKey(device: DeviceModule, alias: string, account?: string) {
  let key: ReturnType<DeviceModule['sessionKey']>
  try {
    key = account === undefined ? device.sessionKey(alias) : device.sessionKey(alias, account)
  } catch (e) {
    if ((e as { code?: unknown }).code === 'ERR_NO_SECURE_KEY') throw new Error('no_secure_key', { cause: e })
    throw e
  }
  const point = pointOf(fromB64(key.publicKey))
  return {
    line: sessionLine(point),
    point,
    securityLevel: key.securityLevel,
    hardware: key.hardware,
    sign: async (data: Uint8Array): Promise<ArrayBuffer> => rawSignature(fromB64(device.signBytes(alias, toB64(data)))).buffer as ArrayBuffer,
  }
}
