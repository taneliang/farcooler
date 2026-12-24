// What the app's sign-in code makes, handed to the runner's own Rust
// (ov-1965). signin.test.mjs checks the app against the stand-in
// (local/server.mjs), a JS copy of the runner's rules; this pins the app's
// real output in test/fixtures/android-signin.json and ios-signin.json
// (ov-2053), and the runner's code reads those files:
//
// - crates/web `tests/an_apps_sign_in_reads_as_the_browsers.rs`: fc-web's
//   passkey line, its `signature_blob` from the app's assertion, the session
//   key's line, and its `signature_blob` from the app's r‖s, verified;
// - crates/daemon `enrollment/session_keys_tests.rs`: `login_proof` over the
//   app's assertion, then `client.enroll_session` with that login proof
//   (ov-1968) writing the app's session key, which then verifies the app's
//   reconnect signature.
//
// The fixture records what the device module answered (Credential Manager's
// or iOS's JSON, the key's DER) beside what the app's code made of it. This test
// replays the answers through the app's code and needs the same output, so
// a change to src/signin fails here until the fixture is made again, and the
// Rust reads the new one:
//
//   FC_WRITE_FIXTURE=ios npm test -- test/signin-fixture.test.mjs   (or android)
//
// For both app hosts, since a runner's tests are built for one channel.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'

import { CERT, iphone, phone } from './phone.mjs'
import { pointOf, toB64 } from '../src/signin/webauthn.ts'
import { loginName } from '../src/signin/fingerprint.ts'
import { made, recording, sshLogin, USER } from '../src/test-setup/alone.ts'

const FIXTURES = [
  { platform: 'android', url: new URL('fixtures/android-signin.json', import.meta.url), module: phone },
  { platform: 'ios', url: new URL('fixtures/ios-signin.json', import.meta.url), module: iphone },
]
const HOSTS = ['app.canary.farcooler.com', 'app.farcooler.com']
const ALIAS = 'fc-session'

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

const ABOUT = {
  android: 'Play services and the Keystore do (ov-1965)',
  ios: 'iOS and the Secure Enclave do (ov-2053)',
}
for (const { platform, url, module } of FIXTURES) {
  test(`${platform}: the app makes, from the device's recorded answers, what the runner's Rust reads (${url.pathname.split('/').at(-1)})`, async () => {
    if (process.env.FC_WRITE_FIXTURE === platform) {
      const hosts = {}
      for (const host of HOSTS) {
        const inputs = { user_id: b64(randomBytes(16)), register_challenge: b64(randomBytes(32)), session_id: b64(randomBytes(32)), reconnect: b64(randomBytes(32)) }
        const { calls, device } = recording(module())
        hosts[host] = { inputs, device: calls, app: await made(device, host, ALIAS, inputs) }
      }
      const about = `What the app's sign-in code (services/native/src/signin) made over a device module answering as ${ABOUT[platform]}: \`device\` is what the module answered, \`app\` what the app made of it. services/native/test/signin-fixture.test.mjs replays it; crates/web and crates/daemon check \`app\` with the runner's own code. Remake: FC_WRITE_FIXTURE=${platform} npm test -- test/signin-fixture.test.mjs`
      writeFileSync(url, `${JSON.stringify({ about, user: USER, ...(platform === 'android' ? { package: 'dev.farcooler.spike', cert: CERT } : {}), hosts }, null, 2)}\n`)
    }
    const fixture = JSON.parse(readFileSync(url, 'utf8'))
    assert.deepEqual(Object.keys(fixture.hosts), HOSTS)
    assert.equal(fixture.cert, platform === 'android' ? CERT : undefined)
    for (const host of HOSTS) {
      const { inputs, device, app } = fixture.hosts[host]
      const replay = replaying(device)
      assert.deepEqual(await made(replay.device, host, ALIAS, inputs), app, `${host}: the app's sign-in makes something else now; remake the fixture`)
      replay.done()
    }
  })
}

test("the fixture's SSH login is the runner's shape, for the session key it names", () => {
  for (const { url } of FIXTURES) for (const host of HOSTS) {
    const { inputs, app } = JSON.parse(readFileSync(url, 'utf8')).hosts[host]
    const point = Buffer.from(app.session_point, 'base64')
    assert.equal(point.length, 65)
    const login = Buffer.from(app.login, 'base64')
    assert.deepEqual(new Uint8Array(login), sshLogin(Buffer.from(inputs.session_id, 'base64'), loginName(USER, app.session_line), pointOf(Buffer.from(app.passkey_spki, 'base64')), host))
    assert.equal(toB64(login.subarray(4, 36)), inputs.session_id)
  }
})
