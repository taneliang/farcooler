/// The WebCrypto calls the web client's pin checks make (services/web
/// src/client/pins.ts, runner-dial.ts), for Hermes, which has no `crypto`
/// (ov-2022). With them those files run here unchanged, so a pin is checked by
/// the same code in the app and in a browser: SHA-256, and an ES256 signature
/// against a P-256 public key. Nothing here holds a private key; those are the
/// device module's. Anything else is refused.
///
/// `random` is the platform's own (expo-crypto).

import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'

import { pointOf } from './webauthn'

const bytesOf = (data: BufferSource): Uint8Array =>
  ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data)
const nameOf = (algorithm: unknown): string => String((algorithm as { name?: unknown })?.name ?? algorithm)
const unsupported = (): never => { throw new Error('the app has no such WebCrypto call') }

export interface PinCrypto {
  getRandomValues<T extends ArrayBufferView>(into: T): T
  subtle: {
    digest(algorithm: unknown, data: BufferSource): Promise<ArrayBuffer>
    importKey(format: string, key: BufferSource, algorithm: unknown, extractable: boolean, usages: string[]): Promise<{ point: Uint8Array }>
    verify(algorithm: unknown, key: { point: Uint8Array }, signature: BufferSource, data: BufferSource): Promise<boolean>
  }
}

export function pinCrypto(random: (n: number) => Uint8Array): PinCrypto {
  return {
    getRandomValues(into) {
      const bytes = random(into.byteLength)
      // A short answer would leave zeros in a challenge.
      if (bytes.length !== into.byteLength) throw new Error('no randomness')
      new Uint8Array(into.buffer, into.byteOffset, into.byteLength).set(bytes)
      return into
    },
    subtle: {
      async digest(algorithm, data) {
        if (nameOf(algorithm) !== 'SHA-256') unsupported()
        return sha256(bytesOf(data)).slice().buffer as ArrayBuffer
      },
      async importKey(format, key, algorithm, _extractable, usages) {
        if (format !== 'spki' || nameOf(algorithm) !== 'ECDSA' || usages.join() !== 'verify') unsupported()
        const point = pointOf(bytesOf(key))
        p256.Point.fromBytes(point).assertValidity()
        return { point }
      },
      async verify(algorithm, key, signature, data) {
        if (nameOf(algorithm) !== 'ECDSA') unsupported()
        try {
          // `lowS: false`: a passkey's signature may have either s, as WebCrypto takes.
          return p256.verify(bytesOf(signature), bytesOf(data), key.point, { format: 'compact', prehash: true, lowS: false })
        } catch {
          return false
        }
      },
    },
  }
}

/// Gives the engine what it lacks, and changes nothing where there is a real one.
export function installPinCrypto(random: (n: number) => Uint8Array, scope: { crypto?: unknown } = globalThis): void {
  if ((scope.crypto as Crypto | undefined)?.subtle) return
  Object.defineProperty(scope, 'crypto', { value: pinCrypto(random), configurable: true, writable: true })
}
