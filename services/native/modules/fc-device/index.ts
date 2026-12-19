/// The device's own keys and passkeys (ov-1945): one interface we own, with a
/// native implementation per platform. Windows would implement the same three
/// functions (reports/ov-1945, "Windows").

import { requireOptionalNativeModule } from 'expo-modules-core'

export interface SessionKey {
  /// The public key, SPKI DER as base64.
  publicKey: string
  /// Where the private key lives: strongbox, tee, secure-enclave or software.
  securityLevel: string
  /// Whether the platform calls it hardware-backed.
  hardware: boolean
  /// The key attestation chain's length and its root's subject (Android).
  chain?: number
  root?: string
  /// Made now, or found from an earlier launch.
  made: boolean
}

interface Native {
  sessionKey(alias: string): SessionKey
  /// An ECDSA P-256 SHA-256 signature over the UTF-8 of `data`, as base64 DER.
  sign(alias: string, data: string): string
  /// The same over raw bytes, base64 in: what an SSH login signs (ov-1965).
  signBytes(alias: string, data: string): string
  /// Deletes the session key; whether there was one.
  forgetSessionKey(alias: string): boolean
  /// WebAuthn through the platform (Credential Manager, ASAuthorization): the
  /// request and the response are the WebAuthn JSON forms.
  passkeyCreate(requestJson: string): Promise<string>
  passkeyGet(requestJson: string): Promise<string>
}

/// Where the platform has no module (the app's tree on react-native-web, which
/// scripts/pane-shots.mjs draws), each call refuses; the app still starts.
const missing = (): never => { throw new Error('FcDevice: this platform has no device module') }
export const FcDevice: Native = requireOptionalNativeModule<Native>('FcDevice')
  ?? { sessionKey: missing, sign: missing, signBytes: missing, forgetSessionKey: missing, passkeyCreate: async () => missing(), passkeyGet: async () => missing() }
