/// An OpenSSH key line's `SHA256:` fingerprint, as `ssh-keygen -lf` and
/// crates/web's `fingerprint` say it. Empty for a line with no key in it.

import { sha256 } from '@noble/hashes/sha2.js'

import { fromB64, toB64 } from './webauthn'

export function fingerprintOf(line: string): string {
  try {
    const blob = fromB64(line.trim().split(/\s+/)[1] ?? '')
    return blob.length ? `SHA256:${toB64(sha256(blob)).replace(/=+$/, '')}` : ''
  } catch {
    return ''
  }
}
