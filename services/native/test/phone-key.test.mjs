// A phone's key that lasts until it is revoked (ov-2167): when the app shows a
// runner where the key is, and what goes away once the runner keeps it. The
// proof is the platforms' own, which no test here has: crates/daemon `attest`
// reads real ones.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { LASTS } from '../src/account/phone.ts'
import { offerOf, offers, wordless } from '../src/account/renewal.ts'
import { ACCOUNT, DAY, HOUR, settled, setup } from './renewing.mjs'

const app = resolve(import.meta.dirname, '..')
const lasting = async () => {
  const s = await setup()
  s.plan.takesPhoneKeys = true
  return s
}
const kept = s => s.events.filter(([what]) => what === 'keep').length

test('a new phone is asked once for its passkey, and never again', async () => {
  const s = await lasting()
  const first = await s.start()
  assert.equal(s.plan.prompts, 1)
  const key = s.phone.session('r1')
  assert.equal(key.expiresAt, LASTS)
  assert.deepEqual(s.device.proving.asked, [[key.alias, ACCOUNT.id]], 'a name, and nothing to vouch for')
  assert.equal(s.center.pending.size, 0, 'no reminder of an end there isn\'t')
  first.dispose()
  // A year on, with no renewal: no offer, no prompt, and its notices still open.
  s.center.pass(366 * DAY)
  assert.deepEqual([offers(s.phone.held, s.clock.now), offerOf(s.phone, s.clock.now, true), wordless(s.phone, s.clock.now).filter(w => w.runner.id === 'r1')], [[], null, []])
  assert.ok(s.opens())
  s.links.clear()
  const later = await s.start({}, 'r1')
  assert.deepEqual([[...s.links.values()], s.plan.prompts, kept(s)], [['session'], 1, 1])
  assert.equal(s.newPhone().session('r1').expiresAt, LASTS, 'and the app started again still has it')
  later.dispose()
})

test('a phone already set up moves over at its next connection with no prompt, and its reminder goes', async () => {
  const s = await setup()
  const before = await s.start()
  before.dispose()
  s.center.pass(5 * DAY + HOUR)
  assert.equal(offers(s.phone.held, s.clock.now).length, 1)
  assert.equal(s.center.pending.size, 1)
  // The runner is updated.
  s.plan.takesPhoneKeys = true
  s.links.clear()
  await s.start()
  assert.equal(s.plan.prompts, 1, 'the one from setup')
  assert.equal(s.phone.session('r1').expiresAt, LASTS)
  assert.deepEqual([offers(s.phone.held, s.clock.now), s.center.pending.size, s.center.showing.size], [[], 0, 0])
})

test('a phone that can\'t prove its key, or a runner that won\'t take it, keeps the seven days, and is tried again hours later', async () => {
  for (const fails of [s => { s.device.proving.refuse = 'serverUnavailable' }, s => { s.plan.keep = async () => { throw new Error('phone_unproven') } }]) {
    const s = await lasting()
    fails(s)
    const first = await s.start()
    assert.equal(first.status.state, 'live', 'the connection is none the worse')
    assert.equal(s.phone.session('r1').expiresAt, s.line.expiresAt)
    assert.equal(s.center.pending.size, 1, 'it still ends, so it still says so')
    const again = async ms => {
      s.center.pass(ms)
      s.links.clear()
      const source = await s.start()
      source.dispose()
      return s.device.proving.asked.length
    }
    first.dispose()
    assert.equal(await again(HOUR), 1)
    s.device.proving.refuse = null
    s.plan.keep = async () => {}
    assert.equal(await again(5 * HOUR), 2)
    assert.equal(s.phone.session('r1').expiresAt, LASTS)
    assert.equal(s.plan.prompts, 1)
  }
})

test('a phone or a runner from before this is asked nothing', async () => {
  const old = await setup()
  await old.start()
  assert.deepEqual([old.device.proving.asked, kept(old)], [[], 0])
  const s = await lasting()
  delete s.device.provePhoneKey
  await s.start()
  assert.equal(kept(s), 0)
  assert.ok(s.phone.session('r1').expiresAt < LASTS)
})

test('a key renewed for its notices lasts too, and the old one\'s notices open for a week and no longer', async () => {
  const s = await lasting()
  const source = await s.start()
  const old = s.phone.session('r1')
  await source.renew()
  await settled()
  const now = s.phone.session('r1')
  assert.notEqual(now.fingerprint, old.fingerprint)
  assert.equal(now.expiresAt, LASTS)
  assert.deepEqual(s.phone.noticeKeys, [now.fingerprint, old.fingerprint])
  s.center.pass(8 * DAY)
  assert.deepEqual(s.phone.noticeKeys, [now.fingerprint])
})

test('signing out has the runner in use let go of the key, and waits for no runner that doesn\'t answer', async () => {
  const s = await lasting()
  const source = await s.start()
  const { fingerprint } = s.phone.session('r1')
  await source.leave()
  assert.deepEqual(s.events.at(-1), ['forget', fingerprint])
  s.phone.forget()
  assert.equal(s.device.keys.size, 0)
  await source.leave()
  assert.equal(s.events.filter(([what]) => what === 'forget').length, 1, 'nothing left to let go of')

  const slow = await lasting()
  slow.plan.forget = () => new Promise(() => {})
  const silent = await slow.start()
  const left = silent.leave()
  await settled()
  slow.due.at(-1).run()
  await left
})

/// Apple vouches for the app and the app for the key, so a second way to App
/// Attest, with bytes JavaScript chose, would let a page have any key kept.
test('only PhoneKeys.swift calls App Attest, for a key it is given by name', () => {
  const swift = dir => readdirSync(join(app, dir), { recursive: true }).map(String).filter(f => /\.(swift|m|mm|h)$/.test(f)).map(f => join(dir, f))
  const found = ['modules', 'plugins', 'scripts', 'test'].flatMap(dir => { try { return swift(dir) } catch { return [] } })
    .filter(file => /DCAppAttest|attestKey\(|generateAssertion/.test(readFileSync(join(app, file), 'utf8')))
  assert.deepEqual(found, ['modules/fc-device/ios/PhoneKeys.swift'])
  const { dependencies, devDependencies } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
  assert.deepEqual(Object.keys({ ...dependencies, ...devDependencies }).filter(name => /attest|integrity|devicecheck/i.test(name)), [])
  const module = readFileSync(join(app, 'modules/fc-device/ios/FcDeviceModule.swift'), 'utf8')
  assert.deepEqual(module.match(/.*(provePhoneKey|PhoneKeys\.prove).*/g).map(l => l.trim()), [
    'AsyncFunction("provePhoneKey") { (alias: String, account: String) async throws -> String in',
    'return try await PhoneKeys.prove(key, named: alias, account: account)',
  ])
  // The three halves hash and ask for the same thing.
  const domain = 'farcooler-phone-key-v1'
  for (const file of ['modules/fc-device/ios/PhoneKeys.swift', 'modules/fc-device/android/src/main/java/dev/farcooler/device/PhoneKeys.kt', '../../crates/daemon/src/attest.rs']) {
    assert.ok(readFileSync(join(app, file), 'utf8').includes(`"${domain}\\`), file)
  }
})
