/// What the page knows of the signed-in account in this tab. Kept beside
/// app.ts so that file stays inside the line budget.

import type { SessionKeys } from './session-key'
import type { Device } from './device'
import type { PinRecord } from './pins'
import type { RunnerDialer } from './runner-dial'
import type { Sharing } from './shared/page'
import type { RunnerConn } from './tunnel'
import type { Vault } from './vault'

export interface Session {
  device: Device
  /// The passkey's OpenSSH line, once there is a passkey.
  keyLine: string
  email: string
  /// The passkey's user handle for this account (`userHandle`).
  user: Uint8Array
  /// Opens the data channel to a granted runner (runner-dial.ts).
  dialer: RunnerDialer
  /// What this tab shares with the account's others (shared/, ov-1898).
  /// Absent on a page `farcooler web` serves.
  sharing?: Sharing
  /// The sealed copy's key, once an assertion in this tab gave the passkey's
  /// PRF output (vault.ts), and whether that output came verified. In memory
  /// only: the passkey gives it again.
  vault?: { key: CryptoKey; uv: boolean }
  copyWork?: Promise<void>
  /// This browser's key for each runner, which signs in with no touch.
  keys: SessionKeys
  signingOut?: boolean
  /// Opened at /app: save the runners for the phone app before anything else (for-app.ts, ov-2022).
  forApp?: boolean
  /// The account's sealed copies, when this browser has no passkey of its own
  /// yet: their credential ids are the passkeys Make Passkey mustn't replace.
  vaults: Vault[]
  /// The account's pin statements (pins.ts, ov-1597), likewise: another way
  /// back for a passkey this browser holds, and more ids not to replace.
  pins: PinRecord[]
  /// How many web passkeys the account has registered as devices, revoked
  /// ones aside. A new passkey may replace one of these without this page
  /// knowing its id, so the screen says so first (ov-1596).
  passkeyDevices: number
  /// This computer's own core, served by `farcooler web` (local.ts, ov-1471):
  /// how to open one more channel to it. Absent on the hosted page.
  local?: { open(): Promise<RunnerConn> }
}
