// A P-256 passkey in software, signing exactly what an authenticator signs
// (authenticator data ‖ SHA-256(clientDataJSON), DER). For pins.test.ts and
// for-app.test.ts.

import type { Signed } from '../src/client/device'
import { b64url } from '../src/client/vault'

export const sha = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
export const utf8 = (text: string) => new TextEncoder().encode(text)

/// IEEE P1363 r ‖ s as DER, as an authenticator gives it.
function der(raw: Uint8Array): Uint8Array {
  const int = (v: Uint8Array) => {
    let i = 0
    while (i < v.length - 1 && v[i] === 0 && !(v[i + 1] & 0x80)) i++
    const trimmed = v.subarray(i)
    const body = trimmed[0] & 0x80 ? Uint8Array.of(0, ...trimmed) : trimmed
    return Uint8Array.of(0x02, body.length, ...body)
  }
  const r = int(raw.subarray(0, 32))
  const s = int(raw.subarray(32))
  return Uint8Array.of(0x30, r.length + s.length, ...r, ...s)
}

export interface SoftPasskey {
  id: Uint8Array
  spki: Uint8Array
  /// An assertion over `challenge`, as `navigator.credentials.get` answers.
  sign: (challenge: Uint8Array, over?: { rp?: string; origin?: string; flags?: number; type?: string; crossOrigin?: boolean }) => Promise<Signed>
}

export async function softPasskey(ownRp: string, fill = 7): Promise<SoftPasskey> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const spki = new Uint8Array((await crypto.subtle.exportKey('spki', pair.publicKey)) as ArrayBuffer)
  return {
    id: new Uint8Array(16).fill(fill),
    spki,
    async sign(challenge, over = {}) {
      const rp = over.rp ?? ownRp
      const auth = new Uint8Array(37)
      auth.set(await sha(utf8(rp)))
      // User present (and, as a synced passkey shows, backup eligible and backed up).
      auth[32] = over.flags ?? 0x01 | 0x08 | 0x10
      auth[36] = 2
      const client = utf8(JSON.stringify({ type: over.type ?? 'webauthn.get', challenge: b64url(challenge), origin: over.origin ?? `https://${rp}`, crossOrigin: over.crossOrigin ?? false }))
      const message = new Uint8Array(37 + 32)
      message.set(auth)
      message.set(await sha(client), 37)
      const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, message))
      return { authenticatorData: auth.buffer, clientDataJSON: client.buffer, signature: der(raw).buffer as ArrayBuffer }
    },
  }
}
