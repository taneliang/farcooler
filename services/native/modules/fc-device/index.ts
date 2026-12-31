/// The device's own keys and passkeys (ov-1945): one interface we own, with a
/// native implementation per platform. Windows would implement the same three
/// functions (reports/ov-1945, "Windows").

import { requireOptionalNativeModule } from 'expo-modules-core'

export interface SessionKey {
  /// The public key, SPKI DER as base64.
  publicKey: string
  /// Where the private key lives: strongbox, tee, hardware (Android won't say which),
  /// secure-enclave, or in a test build or the Simulator software.
  securityLevel: string
  /// Whether the platform calls it hardware-backed.
  hardware: boolean
  /// The key attestation chain's length and its root's subject (Android).
  chain?: number
  root?: string
  /// Made now, or found from an earlier launch.
  made: boolean
}

/// What a move of the chat was like (ios/Frames.swift, android's Frames.kt, ov-2271).
export interface FramesCounted {
  frames: number
  missed: number
  longestMs: number
  hz: number
  /// iPhone's, for the longest frames: how long, and where the main thread was meanwhile (ios/MainStacks.h, ov-2287).
  busy?: string[]
}

interface Native {
  /// On iOS, whether this is the Simulator. Android doesn't say.
  readonly simulator?: boolean
  /// Finds the key or makes it. Throws ERR_NO_SECURE_KEY where only software could
  /// hold it, except in a test build (Android) and on the Simulator.
  /// `account`: whose, for the challenge an Android key is certified with (ov-2167).
  sessionKey(alias: string, account?: string): SessionKey
  /// An ECDSA P-256 SHA-256 signature over raw bytes, base64 in, base64 DER
  /// out: what an SSH login signs (ov-1965). Throws while the device is locked.
  signBytes(alias: string, data: string): string
  /// Deletes the session key; whether there was one.
  forgetSessionKey(alias: string): boolean
  /// What shows a runner that the key named `alias` is in this phone's secure hardware, and which phone this is to
  /// `account`'s runners (ov-2167), as `{platform, proof: [base64], phone: base64}` in JSON. It takes a name, never a
  /// key or bytes to vouch for. An iPhone asks Apple, so it needs the network; Android has it from when it made the key.
  provePhoneKey?(alias: string, account: string): Promise<string>
  /// On an iPhone, the keys its notification extension opens notices with
  /// (ios/NoticeKeys.swift). Android has none yet.
  makeNoticeKey?(fingerprint: string, runner: string): string
  forgetNoticeKey?(fingerprint: string): void
  forgetNoticeKeys?(): void
  /// On an iPhone, the crashes MetricKit told the app of (ios/Crashes.swift), as a JSON list of signatures, oldest
  /// first, kept until the first `count` are forgotten. `onCrash` says there is another. Android has none yet.
  crashes?(): string
  forgetCrashes?(count: number): void
  /// iOS's: the key commands there are now, as JSON of glacier-core's `AppKey`s (ios/Keys.swift, ov-2262). `onKey` says
  /// which was pressed. And whether this is a Mac.
  setKeys?(json: string): void
  readonly onMac?: boolean
  /// `onNetwork` says the phone has a network again after having none (ov-2116).
  addListener?(event: 'onCrash' | 'onNetwork' | 'onKey', heard: (said: { id: string }) => void): { remove(): void }
  /// On Android, whether Back would leave the app: then it is left to the system, which shows what is behind the app
  /// under the finger (predictive back, ov-2091). iOS has no Back.
  backLeaves?(leaves: boolean): void
  /// On a Mac, the window's name (ov-2280): the title bar no longer draws one.
  nameWindow?(name: string): void
  /// The system's own haptics for an answer that was pressed, and for one the runner refused (src/glacier.ts, ov-2095).
  /// The person's settings for them hold. Nothing on a device with none.
  feel?(what: 'answered' | 'refused'): void
  /// WebAuthn through the platform (Credential Manager, ASAuthorization): the
  /// request and the response are the WebAuthn JSON forms.
  passkeyCreate(requestJson: string): Promise<string>
  passkeyGet(requestJson: string): Promise<string>
}

/// Where the platform has no module (the app's tree on react-native-web, which
/// scripts/nav-walk.mjs walks), each call refuses; the app still starts.
const missing = (): never => { throw new Error('FcDevice: this platform has no device module') }
export const FcDevice: Native = requireOptionalNativeModule<Native>('FcDevice')
  ?? { sessionKey: missing, signBytes: missing, forgetSessionKey: missing, passkeyCreate: async () => missing(), passkeyGet: async () => missing() }
