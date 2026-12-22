// The test passkey provider's WebAuthn answers (ov-2043, test/passkey-provider),
// checked with no device: its Authenticator.java, run by the host's own Java,
// makes a passkey and signs in, and the stand-in runner takes both as it takes
// Play services'. Skipped where there is no Java 11 or later.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { androidOrigin, makeRunner, passkeyOrigins } from '../local/server.mjs'
import { assertionOf, madePasskey, passkeyLine } from '../src/signin/webauthn.ts'

const java = process.env.JAVA_HOME ? `${process.env.JAVA_HOME}/bin/java` : 'java'
const source = fileURLToPath(new URL('./passkey-provider/src/main/java/dev/farcooler/testprovider/Authenticator.java', import.meta.url))
const missing = spawnSync(java, ['--version']).status !== 0 && 'no Java here'
const RP = 'app.canary.farcooler.com'
const CERT = Array(32).fill('AB').join(':')

test('the stand-in runner takes the test provider\'s passkey and its verified sign-in', { skip: missing }, () => {
  const runner = makeRunner(RP, { origins: passkeyOrigins(RP, { hosts: {} }, [CERT]) })
  const [create, get] = [runner.registerOptions(), runner.loginOptions()]
  const run = spawnSync(java, [source, RP, androidOrigin(CERT), 'dev.farcooler.spike.test', create.challenge, get.challenge], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const [made, signed] = run.stdout.trim().split('\n')
  const { id, spki } = madePasskey(made)
  runner.register({ line: passkeyLine(spki, RP, 'farcooler-app'), response: JSON.parse(made) })
  assert.deepEqual(assertionOf(signed).id, id)
  assert.deepEqual(runner.login(JSON.parse(signed)), { ok: true, origin: androidOrigin(CERT), verified: true })
  // The attested key in the authenticator data is the one in `publicKey`.
  const auth = Buffer.from(JSON.parse(made).response.authenticatorData, 'base64url')
  assert.equal(auth.length, 148)
  assert.deepEqual(auth.subarray(-67, -35), Buffer.from(spki).subarray(27, 59))
  assert.deepEqual(auth.subarray(-32), Buffer.from(spki).subarray(59))
  assert.ok(Buffer.from(JSON.parse(made).response.attestationObject, 'base64url').subarray(-148).equals(auth))
})
