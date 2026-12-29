/// An OpenSSH key line's `SHA256:` fingerprint, as `ssh-keygen -lf` and
/// crates/web's `fingerprint` say it. Empty for a line with no key in it.

import { sha256 } from '@noble/hashes/sha2.js'

import { fromB64, toB64 } from './webauthn'

/// The name an SSH login gives when it also enrolls the session key of `line`
/// (ov-2148): crates/protocol `login_name`, its hash in base64url since some
/// sshds cut a name at a `/`. The passkey signs the name, so it signs for that
/// key and no other.
export const loginName = (user: string, line: string): string => `${user}:${fingerprintOf(line).replaceAll('+', '-').replaceAll('/', '_')}`

/// The id a runner knows the device of `line` by: crates/ceremony `client_id`. Empty for a line with no key in it.
export function clientIdOf(line: string): string {
  const print = fingerprintOf(line)
  return print && `farcooler-${[...fromB64(print.slice('SHA256:'.length)).slice(0, 6)].map(b => b.toString(16).padStart(2, '0')).join('')}`
}

export function fingerprintOf(line: string): string {
  try {
    const blob = fromB64(line.trim().split(/\s+/)[1] ?? '')
    return blob.length ? `SHA256:${toB64(sha256(blob)).replace(/=+$/, '')}` : ''
  } catch {
    return ''
  }
}
