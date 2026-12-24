/// Device sign-in with no computer beside the phone (ov-2053): the passkey
/// made, one verified assertion over an SSH login for it, and the session key's
/// signature over a reconnect, all over made-up data. No runner enrolls either
/// key, so what comes out signs in to nothing.
///
/// What it answers has the shape of one host in test/fixtures/ios-signin.json,
/// so an iPhone's real answers, sent from its share sheet, can take that
/// file's place and be read by the runner's own Rust. The fixture's own test
/// runs this too.
///
/// No React Native imports: the Node tests run it over a fake module.

import { type DeviceModule, makePasskey, passkeyAssert, sessionKey } from '../signin/device'
import { loginName } from '../signin/fingerprint'
import { fromB64, originOf, pointOf, toB64, toB64url } from '../signin/webauthn'

/// The SSH user a web client logs in as. Its login names the session key too (ov-2148).
export const USER = 'me'

/// The runner's side: challenges and the SSH session id, as base64.
export interface Inputs { user_id: string; register_challenge: string; session_id: string; reconnect: string }

const ascii = (text: string): Uint8Array => Uint8Array.from(text, c => c.charCodeAt(0))

/// SSH's strings: a u32 length, then the bytes, each.
function strings(...parts: Uint8Array[]): number[] {
  return parts.flatMap(p => [p.length >>> 24, (p.length >>> 16) & 255, (p.length >>> 8) & 255, p.length & 255, ...p])
}

/// What an SSH client signs to log in as `user` with the passkey `point` for
/// `rpId` (RFC 4252 section 7, PROTOCOL.u2f): what the app's assert is asked
/// to sign when fc-web logs in, and what the runner's `login_proof` reads.
export function sshLogin(sessionId: Uint8Array, user: string, point: Uint8Array, rpId: string): Uint8Array {
  const kind = ascii('sk-ecdsa-sha2-nistp256@openssh.com')
  const key = Uint8Array.from(strings(kind, ascii('nistp256'), point, ascii(rpId)))
  return Uint8Array.from([...strings(sessionId), 50, ...strings(ascii(user), ascii('ssh-connection'), ascii('publickey')), 1, ...strings(kind, key)])
}

/// The app's sign-in over `device`, as the runner meets it (src/signin).
export async function made(device: DeviceModule, rpId: string, alias: string, inputs: Inputs) {
  const passkey = await makePasskey(device, { rpId, userId: fromB64(inputs.user_id), name: 'owner', challenge: fromB64(inputs.register_challenge) })
  const key = sessionKey(device, alias)
  const login = sshLogin(fromB64(inputs.session_id), loginName(USER, key.line), pointOf(passkey.spki), rpId)
  const assertion = await passkeyAssert(device, rpId, passkey.id)(login, true)
  const signature = new Uint8Array(await key.sign(fromB64(inputs.reconnect)))
  return {
    passkey_line: passkey.line,
    passkey_spki: toB64(passkey.spki),
    login: toB64(login),
    authenticator_data: toB64(assertion.authenticatorData),
    client_data_json: toB64(assertion.clientDataJSON),
    signature: toB64(assertion.signature),
    session_line: key.line,
    session_point: toB64(key.point),
    reconnect_signature: toB64(signature),
  }
}

/// A device module that records each call and its answer, over `inner`.
export function recording(inner: DeviceModule) {
  const calls: { call: string; args: unknown[]; answer: unknown }[] = []
  const kept = <T>(call: string, args: unknown[], answer: T): T => (calls.push({ call, args, answer }), answer)
  const device: DeviceModule = {
    passkeyCreate: async json => kept('passkeyCreate', [json], await inner.passkeyCreate(json)),
    passkeyGet: async json => kept('passkeyGet', [json], await inner.passkeyGet(json)),
    sessionKey: alias => kept('sessionKey', [alias], inner.sessionKey(alias)),
    signBytes: (alias, data) => kept('signBytes', [alias, data], inner.signBytes(alias, data)),
    forgetSessionKey: alias => kept('forgetSessionKey', [alias], inner.forgetSessionKey(alias)),
  }
  return { calls, device }
}

/// What sshd and the runner read before any signature, which only a real phone
/// can show: client data in sshd's order, and the person verified. Answers the
/// origin. The signatures themselves are the Rust's to check.
export function readable(app: Awaited<ReturnType<typeof made>>): string {
  const data = fromB64(app.client_data_json)
  const origin = originOf(data)
  const start = `{"type":"webauthn.get","challenge":"${toB64url(fromB64(app.login))}","origin":"${origin}"`
  if (!String.fromCharCode(...data).startsWith(start)) throw new Error(`the client data does not start as sshd reads it: ${String.fromCharCode(...data)}`)
  if (!(fromB64(app.authenticator_data)[32]! & 0x04)) throw new Error('the passkey did not verify the person')
  return origin
}

/// The whole check for `rpId`, and what to send back.
export async function alone(device: DeviceModule, rpId: string, alias: string) {
  // Made-up data no one trusts, so not from a secure source: Hermes has none.
  const random = (n: number): string => toB64(Uint8Array.from({ length: n }, () => Math.floor(Math.random() * 256)))
  // One user id, so a second run replaces the first run's passkey.
  const inputs: Inputs = { user_id: toB64(ascii('fc-test-passkey')), register_challenge: random(32), session_id: random(32), reconnect: random(32) }
  const { calls, device: recorded } = recording(device)
  const app = await made(recorded, rpId, alias, inputs)
  return { origin: readable(app), sent: { inputs, device: calls, app } }
}
