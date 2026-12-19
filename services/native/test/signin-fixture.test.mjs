// What the app's sign-in code makes, handed to the runner's own Rust
// (ov-1965). signin.test.mjs checks the app against the stand-in
// (local/server.mjs), a JS copy of the runner's rules; this pins the app's
// real output in test/fixtures/android-signin.json, and the runner's code
// reads that file:
//
// - crates/web `tests/an_android_sign_in_reads_as_the_browsers.rs`: fc-web's
//   passkey line, its `signature_blob` from the app's assertion, the session
//   key's line, and its `signature_blob` from the app's r‖s, verified;
// - crates/daemon `enrollment/session_keys_tests.rs`: `login_proof` over the
//   app's assertion, then `client.enroll_session` with that login proof
//   (ov-1968) writing the app's session key, which then verifies the app's
//   reconnect signature.
//
// The fixture records what the device module answered (Credential Manager's
// JSON, the Keystore's DER) beside what the app's code made of it. This test
// replays the answers through the app's code and needs the same output, so
// a change to src/signin fails here until the fixture is made again, and the
// Rust reads the new one:
//
//   FC_WRITE_FIXTURE=1 npm test -- test/signin-fixture.test.mjs
//
// For both app hosts, since a runner's tests are built for one channel.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'

import { CERT, phone } from './phone.mjs'
import { makePasskey, passkeyAssert, sessionKey } from '../src/signin/device.ts'
import { pointOf, toB64 } from '../src/signin/webauthn.ts'

const FIXTURE = new URL('fixtures/android-signin.json', import.meta.url)
const HOSTS = ['app.canary.farcooler.com', 'app.farcooler.com']
const USER = 'me'
const ALIAS = 'fc-session'

/// SSH's string: a u32 length, then the bytes.
function sshString(bytes) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(bytes.length)
  return Buffer.concat([length, bytes])
}

/// What an SSH client signs to log in as `user` with the passkey `point` for
/// `rpId` (RFC 4252 section 7, PROTOCOL.u2f): what the app's assert is asked
/// to sign when fc-web logs in, and what the runner's `login_proof` reads.
function sshLogin(sessionId, user, point, rpId) {
  const kind = Buffer.from('sk-ecdsa-sha2-nistp256@openssh.com')
  const key = Buffer.concat([sshString(kind), sshString(Buffer.from('nistp256')), sshString(Buffer.from(point)), sshString(Buffer.from(rpId))])
  return Buffer.concat([
    sshString(sessionId), Buffer.from([50]), sshString(Buffer.from(user)), sshString(Buffer.from('ssh-connection')),
    sshString(Buffer.from('publickey')), Buffer.from([1]), sshString(kind), sshString(key),
  ])
}

/// A device module that records each call and its answer, over `inner`.
function recording(inner) {
  const calls = []
  const wrap = (name, async) => (...args) => {
    const done = answer => (calls.push({ call: name, args, answer }), answer)
    return async ? inner[name](...args).then(done) : done(inner[name](...args))
  }
  return { calls, device: { passkeyCreate: wrap('passkeyCreate', true), passkeyGet: wrap('passkeyGet', true), sessionKey: wrap('sessionKey'), signBytes: wrap('signBytes'), forgetSessionKey: wrap('forgetSessionKey') } }
}

/// A device module answering `calls` in order, each asked exactly as recorded.
function replaying(calls) {
  let at = 0
  const next = (name, args) => {
    const want = calls[at++]
    assert.ok(want, `the app asked the device more than the fixture holds: ${name}`)
    assert.deepEqual({ call: name, args }, { call: want.call, args: want.args }, `call ${at}: the app asked the device something else`)
    return want.answer
  }
  const device = {}
  for (const name of ['passkeyCreate', 'passkeyGet']) device[name] = async (...args) => next(name, args)
  for (const name of ['sessionKey', 'signBytes', 'forgetSessionKey']) device[name] = (...args) => next(name, args)
  return { device, done: () => assert.equal(at, calls.length, 'the app asked the device less than the fixture holds') }
}

const b64 = bytes => Buffer.from(bytes).toString('base64')

/// The app's sign-in over `device`, as the runner meets it: the passkey made
/// for `rpId`, one verified assertion over an SSH login for it (ov-1968's
/// login proof), the Keystore session key's line, and its signature over a
/// reconnect's data. `inputs` are the runner's side: challenges and the SSH
/// session id.
async function made(device, rpId, inputs) {
  const passkey = await makePasskey(device, { rpId, userId: Buffer.from(inputs.user_id, 'base64'), name: 'owner', challenge: Buffer.from(inputs.register_challenge, 'base64') })
  const point = pointOf(passkey.spki)
  const login = sshLogin(Buffer.from(inputs.session_id, 'base64'), USER, point, rpId)
  const assertion = await passkeyAssert(device, rpId, passkey.id)(login, true)
  const key = sessionKey(device, ALIAS)
  const signature = new Uint8Array(await key.sign(Buffer.from(inputs.reconnect, 'base64')))
  return {
    passkey_line: passkey.line,
    passkey_spki: b64(passkey.spki),
    login: b64(login),
    authenticator_data: b64(assertion.authenticatorData),
    client_data_json: b64(assertion.clientDataJSON),
    signature: b64(assertion.signature),
    session_line: key.line,
    session_point: b64(key.point),
    reconnect_signature: b64(signature),
  }
}

test('the app makes, from the device\'s recorded answers, what the runner\'s Rust reads (test/fixtures/android-signin.json)', async () => {
  if (process.env.FC_WRITE_FIXTURE) {
    const hosts = {}
    for (const host of HOSTS) {
      const inputs = { user_id: b64(randomBytes(16)), register_challenge: b64(randomBytes(32)), session_id: b64(randomBytes(32)), reconnect: b64(randomBytes(32)) }
      const { calls, device } = recording(phone())
      hosts[host] = { inputs, device: calls, app: await made(device, host, inputs) }
    }
    const about = 'What the app\'s sign-in code (services/native/src/signin) made over a device module answering as Play services and the Keystore do (ov-1965): `device` is what the module answered, `app` what the app made of it. services/native/test/signin-fixture.test.mjs replays it; crates/web and crates/daemon check `app` with the runner\'s own code. Remake: FC_WRITE_FIXTURE=1 npm test -- test/signin-fixture.test.mjs'
    writeFileSync(FIXTURE, `${JSON.stringify({ about, user: USER, package: 'dev.farcooler.spike', cert: CERT, hosts }, null, 2)}\n`)
  }
  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  assert.deepEqual(Object.keys(fixture.hosts), HOSTS)
  assert.equal(fixture.cert, CERT)
  for (const host of HOSTS) {
    const { inputs, device, app } = fixture.hosts[host]
    const replay = replaying(device)
    assert.deepEqual(await made(replay.device, host, inputs), app, `${host}: the app's sign-in makes something else now; remake the fixture`)
    replay.done()
  }
})

test("the fixture's SSH login is the runner's shape, which only the session id varies", () => {
  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  for (const host of HOSTS) {
    const { inputs, app } = fixture.hosts[host]
    const point = Buffer.from(app.session_point, 'base64')
    assert.equal(point.length, 65)
    const login = Buffer.from(app.login, 'base64')
    assert.deepEqual(login, sshLogin(Buffer.from(inputs.session_id, 'base64'), USER, pointOf(Buffer.from(app.passkey_spki, 'base64')), host))
    assert.equal(toB64(login.subarray(4, 36)), inputs.session_id)
  }
})
