/// What this phone's passkey may sign besides a login (ov-2206): taking one
/// device off one runner, the one the person was asked about.
///
/// The runner takes `client.revoke` from a passkey only over a statement that
/// names itself, the device asking, the SHA-256 of the exact request and a
/// number it gave out once (crates/protocol `step_up_statement`, crates/client
/// `step_up`). The hidden page builds that request, and a page that went wrong
/// could build another: letting a device in is signed the same way. So this
/// side writes the statement it expects, from its own pin, its own key and the
/// device on the question, and only the runner's number is taken from the page.
///
/// crates/client's test and this one's hold both to test/fixtures/removal-statement.json.

import { sha256 } from '@noble/hashes/sha2.js'

export interface Removal {
  /// The runner's pinned host key.
  hostKey: string
  /// This phone, as the runner knows it: its passkey's id (fingerprint.ts `clientIdOf`).
  own: string
  /// The device to take off.
  device: string
}

/// The runner's number: 32 bytes, the last of the statement.
const NONCE = 32

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)
const varint = (n: number): number[] => n < 128 ? [n] : [(n & 127) | 128, ...varint(n >>> 7)]
/// A protobuf field holding bytes, a string or a message.
const field = (tag: number, bytes: ArrayLike<number>): number[] => [...varint((tag << 3) | 2), ...varint(bytes.length), ...Array.from(bytes)]

/// The request, as crates/client signs it: `method`, `required_capabilities` and `client_revoke { client_id }` of proto/farcooler.proto's `Request`.
const request = (device: string): Uint8Array => Uint8Array.from([...field(2, utf8('client.revoke')), ...field(7, utf8('step_up')), ...field(67, field(1, utf8(device)))])

const part = (bytes: Uint8Array): number[] => [bytes.length >>> 24, (bytes.length >>> 16) & 255, (bytes.length >>> 8) & 255, bytes.length & 255, ...bytes]

/// Whether `statement` is that removal's, and nothing else's: compared whole, but for the runner's number.
export function isRemoval(statement: Uint8Array, { hostKey, own, device }: Removal): boolean {
  if (!hostKey || !own || !device || own === device) return false
  const nonce = statement.slice(-NONCE)
  const want = [...utf8('farcooler-step-up-v1'), ...part(utf8(hostKey)), ...part(utf8(own)), ...part(sha256(request(device))), ...part(nonce)]
  return nonce.length === NONCE && statement.length === want.length && want.every((byte, i) => statement[i] === byte)
}
