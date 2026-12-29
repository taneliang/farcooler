// Who can reach the runner, and ending that from the phone (ov-2206): the one
// statement its passkey signs for a removal, the list over a stand-in for the
// page, and the words. crates/client writes the statement's fixture, and
// crates/daemon the notice's hash.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { asksEnd, saysEnd, saysEnded, saysMine, saysNotEnded, saysRow } from '../src/account/device-words.ts'
import { devicesOf, isKey, keyId } from '../src/runner/devices.ts'
import { bridgeSigners } from '../src/signin/bridge-signers.ts'
import { makePasskey } from '../src/signin/device.ts'
import { clientIdOf, fingerprintOf } from '../src/signin/fingerprint.ts'
import { isRemoval } from '../src/signin/removal.ts'
import { fromB64, toB64 } from '../src/signin/webauthn.ts'
import { verifyAssertion } from '@farcooler/web-client/pins'
import { HOST_KEY, RP, settled, setup } from './renewing.mjs'
import { iphone } from './phone.mjs'

const fixture = JSON.parse(readFileSync(new URL('../../../test/fixtures/removal-statement.json', import.meta.url), 'utf8'))
const bytes = hex => Uint8Array.from(Buffer.from(hex, 'hex'))
const { hostKey, own, device, statement } = fixture
const removal = { hostKey, own, device }

test('a removal\'s statement is known by every byte but the runner\'s number, and no other request passes for one', () => {
  const good = bytes(statement)
  assert.ok(isRemoval(good, removal))
  assert.ok(isRemoval(bytes(fixture.long.statement), { ...removal, device: fixture.long.device }))
  assert.ok(isRemoval(Uint8Array.from(good, (b, i) => i >= good.length - 32 ? b ^ 255 : b), removal), 'whatever number the runner gave')
  for (const [what, hex] of Object.entries(fixture.others)) assert.equal(isRemoval(bytes(hex), removal), false, what)
  for (let i = 0; i < good.length - 32; i++) assert.equal(isRemoval(Uint8Array.from(good, (b, at) => at === i ? b ^ 1 : b), removal), false, `byte ${i}`)
  for (const wrong of [{ hostKey: `SHA256:${'i'.repeat(43)}` }, { own: device }, { device: 'farcooler-000000000000' }, { device: '' }, { hostKey: '' }, { own: '' }]) assert.equal(isRemoval(good, { ...removal, ...wrong }), false, JSON.stringify(wrong))
  for (const cut of [good.slice(0, -1), Uint8Array.from([...good, 0]), new Uint8Array(), good.slice(-32)]) assert.equal(isRemoval(cut, removal), false)
})

test('this phone never signs for taking its own passkey off', () => {
  assert.equal(isRemoval(bytes(statement), { hostKey, own: device, device }), false)
})

test('the passkey signs for the removal asked about, once, with the person verified, and touches nothing for another', async () => {
  const phone = iphone()
  const asked = []
  const { passkeyGet } = phone
  phone.passkeyGet = json => { asked.push(JSON.parse(json)); return passkeyGet(json) }
  const passkey = await makePasskey(phone, { rpId: RP, userId: new Uint8Array(32), name: 'owner', challenge: new Uint8Array(32) })
  const signers = bridgeSigners(phone)
  const open = () => signers.openRemoval({ ...removal, rpId: RP, credential: passkey.id })
  const mine = open()
  for (const data of [...Object.values(fixture.others).map(hex => toB64(bytes(hex))), toB64(new Uint8Array(32)), '!!', null, 7]) assert.deepEqual(await signers.removalSign(mine.id, data), { error: 'refused' })
  assert.deepEqual(await signers.removalSign(mine.id + 1, toB64(bytes(statement))), { error: 'refused' }, 'no such removal')
  assert.deepEqual(await signers.passkeySign(mine.id, toB64(bytes(statement))), { error: 'refused' }, 'a removal is no login')
  assert.equal(asked.length, 0)

  const signed = await signers.removalSign(mine.id, toB64(bytes(statement)))
  assert.equal(asked[0].userVerification, 'required')
  const challenge = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(statement)))
  assert.ok(await verifyAssertion(passkey.spki, RP, challenge, Object.fromEntries(Object.entries(signed).map(([k, v]) => [k, fromB64(v)]))))
  assert.deepEqual(await signers.removalSign(mine.id, toB64(bytes(statement))), { error: 'refused' }, 'once')
  const closed = open()
  closed.close()
  assert.deepEqual(await signers.removalSign(closed.id, toB64(bytes(statement))), { error: 'refused' })
  assert.equal(asked.length, 1)

  phone.passkeyGet = async () => { throw new Error('ASAuthorizationError 1001: ') }
  const declined = open()
  assert.deepEqual(await signers.removalSign(declined.id, toB64(bytes(statement))), { error: 'declined' })
  assert.equal(declined.refused, 'declined')
})

const key = (fingerprint, more = {}) => ({ clientId: 'farcooler-aa', fingerprint, label: 'Chrome on Mac', device: 'Chrome on Mac', expiresAt: 9e12, createdAt: 1, lastUsedAt: 5, heldBy: '', phone: '', ...more })
const DEVICES = [{ clientId: 'farcooler-aa', label: 'Chrome on Mac', here: true, passkey: true, lastUsedAt: 7 }, { clientId: 'farcooler-bb', label: 'MacBook', here: false, passkey: false, lastUsedAt: 0 }]
const KEYS = [key('SHA256:b'), key('SHA256:p1', { label: 'iPhone app', heldBy: 'ios', phone: 'x', lastUsedAt: 3 }), key('SHA256:p2', { label: 'iPhone app', heldBy: 'ios', phone: 'x', lastUsedAt: 8 }), key('SHA256:q', { label: 'Android app', heldBy: 'android', phone: 'y' })]

/// The list over a page that answers `keys` and `devices`; `fails` by call.
function listing({ devices = DEVICES, keys = KEYS, mine = 'SHA256:q', link = 4, fails = {} } = {}) {
  const calls = []
  const removed = []
  const at = { link }
  const core = {
    async call(name, arg) {
      const args = JSON.parse(arg)
      calls.push([name, args])
      if (fails[name]) throw fails[name]
      if (name === 'linkDevices') return JSON.stringify({ devices, keys })
      if (name === 'sessionKeyNames') return JSON.stringify(args.keys.map(k => `${k.label}!`))
      return 'null'
    },
  }
  return { at, calls, removed, devices: devicesOf({ core, link: () => at.link, keyA: () => 'the line', mine: () => mine, remove: async (...args) => void removed.push(args), now: () => 0 }) }
}

test('phones, then browsers, then devices: each with its kind and last use, and this phone\'s own marked', async () => {
  const { devices, calls } = listing()
  const rows = await devices.list()
  assert.deepEqual(calls[0], ['linkDevices', { link: 4, keyA: 'the line' }])
  assert.deepEqual(rows.map(({ kind, name, mine, lastUsedAt, endsAt, keys }) => [kind, name, mine, lastUsedAt, endsAt, keys]), [
    ['iphone', 'iPhone app!', false, 8, null, ['SHA256:p1', 'SHA256:p2']],
    ['android', 'Android app!', true, 5, null, ['SHA256:q']],
    ['browser', 'Chrome on Mac!', false, 5, 9e12, ['SHA256:b']],
    ['passkey', 'Chrome on Mac', true, 7, null, []],
    ['computer', 'MacBook', false, 0, null, []],
  ])
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
  // The core names this phone's as any other's: "this browser" isn't what it is.
  assert.ok(calls.filter(([name]) => name === 'sessionKeyNames').every(([, { keys }]) => keys.every(k => k.here === false)))
  assert.deepEqual(await listing({ devices: [], keys: [] }).devices.list(), [])
})

test('a phone\'s every key is revoked, a device removed, and its own are never ended', async () => {
  const { devices, calls, removed } = listing()
  const [phone, mine, , passkey, computer] = await devices.list()
  calls.length = 0
  await devices.end(phone)
  assert.deepEqual(calls, ['SHA256:p1', 'SHA256:p2'].map(fingerprint => ['linkRevoke', { link: 4, clientId: 'farcooler-aa', fingerprint }]))
  await devices.end(computer)
  assert.deepEqual(removed, [[4, 'farcooler-bb']])
  for (const own of [mine, passkey]) await assert.rejects(devices.end(own), /refused/)
  assert.deepEqual([calls.length, removed.length], [2, 1])
})

test('ending one says it is done only when the runner has, or has it gone already', async () => {
  const refused = more => Object.assign(new Error('refused'), more)
  const [phone] = await listing().devices.list()
  await assert.rejects(listing({ fails: { linkRevoke: refused({ code: 'conflict', what: 'not_yours' }) } }).devices.end(phone), { what: 'not_yours' })
  await assert.rejects(listing({ fails: { linkRevoke: new Error('closed') } }).devices.end(phone), /closed/)
  await listing({ fails: { linkRevoke: refused({ code: 'not-found' }) } }).devices.end(phone)
  for (const what of ['list', 'end']) await assert.rejects(listing({ link: null }).devices[what](phone), /closed/)
})

test('a notice\'s key is found by its hash, in a phone\'s keys and among the devices', async () => {
  assert.equal(keyId('farcooler-f5e4d3c2b1a0'), '04c55e493d76719c3682ad5fa2e62bcd', 'as crates/daemon notice_seal_tests.rs has it')
  const rows = await listing().devices.list()
  const on = key => rows.filter(row => isKey(row, keyId(key))).map(row => row.name)
  assert.deepEqual([on('SHA256:p2'), on('farcooler-bb'), on('SHA256:gone')], [['iPhone app!'], ['MacBook'], []])
  // A passkey's own id is its row's, and not its browsers'.
  assert.deepEqual(on('farcooler-aa'), ['Chrome on Mac'])
})

test('the app removes a device over its connection, held to its own pin and passkey', async () => {
  const s = await setup()
  const source = await s.start()
  const { line } = s.phone.passkey
  assert.equal(clientIdOf(line), `farcooler-${Buffer.from(fingerprintOf(line).slice(7), 'base64').subarray(0, 6).toString('hex')}`)
  const page = []
  const { call } = s.core
  let answer = null
  s.core.call = async (name, arg) => {
    if (name !== 'linkRemove') return await call(name, arg)
    const args = JSON.parse(arg)
    page.push(args)
    // A page that asks for another request's signature gets none.
    answer = await s.host.remote.removalSign(args.removal, toB64(bytes(fixture.others['a device let in'])))
    throw new Error('bad_key')
  }
  const prompts = s.plan.prompts
  const row = { id: 'device x', kind: 'computer', name: 'x', mine: false, clientId: device, keys: [] }
  await assert.rejects(source.devices.end(row), /bad_key/)
  assert.deepEqual([answer, s.plan.prompts], [{ error: 'refused' }, prompts])
  assert.deepEqual([page[0].clientId, page[0].keyA, page[0].hostKey], [device, line, HOST_KEY])
  await settled()
  assert.deepEqual(await s.host.remote.removalSign(page[0].removal, toB64(bytes(statement))), { error: 'refused' }, 'closed with its call')
  source.dispose()
})

test('each row says what it is and when it was used, and the question what stops working', () => {
  const now = 100 * 86_400_000
  const row = (kind, more = {}) => ({ id: kind, kind, name: 'Pixel', mine: false, lastUsedAt: now - 3 * 3_600_000, endsAt: null, clientId: 'c', keys: ['k'], ...more })
  const [phone, browser, passkey, computer] = [row('android'), row('browser', { endsAt: now + 6.5 * 86_400_000 }), row('passkey', { keys: [] }), row('computer', { keys: [], lastUsedAt: 0 })]
  assert.deepEqual([phone, browser, passkey, computer].map(each => saysRow(each, now)), [
    'Android device · Last used 3 hours ago', 'Browser · Last used 3 hours ago · Its key ends in 6 days', 'Passkey · Last used 3 hours ago', 'Computer · No use noted yet',
  ])
  assert.match(saysRow({ ...browser, name: 'iPhone app (added today)' }, now), /^App · /)
  assert.deepEqual([phone, computer].map(each => saysEnd(each)), ['Revoke', 'Remove'])
  assert.deepEqual([phone, passkey].map(saysMine), ['This phone', 'The passkey this phone signs in with'])
  assert.equal(asksEnd(phone, 'studio').title, 'Revoke Pixel?')
  assert.match(asksEnd(phone, 'studio').text, /signed out of studio.*needs its passkey/)
  for (const each of [passkey, computer]) assert.match(asksEnd(each, 'studio').text, /can’t open studio any more/)
  assert.equal(saysEnded(phone, 'studio', []), 'Pixel needs its passkey to open studio again.')
  assert.match(saysEnded(phone, 'studio', ['attic']), /may still open attic/)
  assert.doesNotMatch(saysEnded(browser, 'studio', ['attic']), /attic/)
  assert.match(saysNotEnded(new Error('declined'), 'studio'), /nothing changed/)
  // Nothing claims it failed when nobody knows.
  assert.doesNotMatch(saysNotEnded(new Error('closed'), 'studio'), /nothing changed|didn’t/)
})
