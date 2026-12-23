// What a device check reports, against what scripts/signin-walk.sh accepts of
// it (ov-2053): the app's own code on one side, the walk's own on the other.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { verdict } from '../scripts/signin-verdict.mjs'
import { refusal } from '../src/signin/device.ts'
import { resultOf, shown } from '../src/test-setup/result.ts'

const path = name => fileURLToPath(new URL(`../${name}`, import.meta.url))
const key = { ok: true, text: 'made now in software, attestation chain 3; the runner checked its signature' }
const origin = 'android:apk-key-hash:abc'
const refused = text => resultOf(async () => { throw refusal(new Error(text)) })
// As the log holds an entry: note.ts posts it as JSON.
const logged = result => JSON.parse(JSON.stringify({ what: 'device: passkey', platform: 'android', ...result }))
const NONE = 'android.credentials.CreateCredentialException.TYPE_NO_CREATE_OPTIONS: No create options available.'

test('with no Play services the app reports the bare word the walk accepts, its reason beside it', async () => {
  const result = await refused(NONE)
  assert.deepEqual(result, { ok: false, text: 'no_provider', detail: NONE })
  assert.equal(shown(result), `no_provider (${NONE})`)
  assert.equal(verdict({ key, passkey: logged(result), signsIn: false, origin }), null)
})

test('the walk refuses another refusal, a sign-in it did not expect, and a key not checked', async () => {
  const none = logged(await refused(NONE))
  assert.match(verdict({ key, passkey: logged(await refused('no idea')), signsIn: false, origin }), /got failed/)
  const signedIn = { ok: true, text: `signed in from ${origin}; session key software enrolled, 2 reconnects with no prompt` }
  assert.match(verdict({ key, passkey: signedIn, signsIn: false, origin }), /expected no_provider/)
  assert.equal(verdict({ key, passkey: signedIn, signsIn: true, origin }), null)
  assert.match(verdict({ key, passkey: none, signsIn: true, origin }), /no passkey sign-in/)
  assert.match(verdict({ key: { ...key, ok: false }, passkey: none, signsIn: false, origin }), /session key/)
})

test('a check that throws a plain error, or no Error at all, still says why', async () => {
  assert.deepEqual(await resultOf(async () => 'done'), { ok: true, text: 'done' })
  assert.deepEqual(await resultOf(async () => { throw new Error('notifications not allowed') }), { ok: false, text: 'notifications not allowed' })
  assert.deepEqual(await resultOf(async () => { throw 'odd' }), { ok: false, text: 'odd' })
})

test('the walk and the screen run this code, and it exits as the walk needs', async () => {
  assert.match(readFileSync(path('scripts/signin-walk.sh'), 'utf8'), /^node "\$here\/scripts\/signin-verdict\.mjs" "\$key" "\$passkey" "\$play" /m)
  assert.match(readFileSync(path('src/test-setup/Device.tsx'), 'utf8'), /await resultOf\(CHECKS\[name\]\)/)
  const run = passkey => spawnSync(process.execPath, [path('scripts/signin-verdict.mjs'), JSON.stringify(key), JSON.stringify(passkey), '', origin], { encoding: 'utf8' })
  const good = run(logged(await refused(NONE)))
  assert.deepEqual([good.status, good.stdout], [0, 'walked\n'])
  assert.equal(run(logged(await refused('no idea'))).status, 1)
})
