// Renewing the phone's key before its seven days end (ov-2115): when the app
// offers, the notification iOS holds for the day before, and what a renewal
// asks of the passkey, the runner and the relay. The clock, iOS's notification
// center, the relay and the runner are stand-ins. Whether a session key may
// enroll another is the runner's rule (crates/daemon
// `enrollment::session_keys`), held here too, and scripts/remote-walk.mjs
// renews against a real one.

import assert from 'node:assert/strict'
import { createPrivateKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { offerOf, offers, REMINDER, remindersOf, wordless } from '../src/account/renewal.ts'
import { saysNotRenewed, saysOffer, saysReminder, saysRenew, saysWordless } from '../src/account/words.ts'
import { isReminder, Reminders } from '../src/notices/reminders.ts'
import { connectRunner } from '../src/runner/link.ts'
import { sessionKey } from '../src/signin/device.ts'
import { fingerprintOf } from '../src/signin/fingerprint.ts'
import { pushWorker } from '../../web/src/web-push-worker.ts'
import { iphone, phone as android } from './phone.mjs'
import { HOUR, DAY, START, ACCOUNT, LIMITS, settled, centerOn, setup } from './renewing.mjs'
import { until } from './until.mjs'

// ---- When the app offers, and what it says -------------------------------------

test('a key is offered in its last two days and no sooner, the nearest its end first', () => {
  const held = [['r2', 'attic', 3 * DAY], ['r1', 'studio', 2 * DAY + 1]].map(([id, label, at]) => ({ runner: { id, label }, key: { fingerprint: id, expiresAt: START + at, notices: true } }))
  const at = ms => offers(held, START + ms).map(o => o.runner.label)
  assert.deepEqual(at(0), [])
  assert.deepEqual(at(1), ['studio'])
  assert.deepEqual(at(DAY), ['studio', 'attic'])
  assert.deepEqual(at(2 * DAY), ['studio', 'attic'])
  // Once it has ended, Connect is the way back.
  assert.deepEqual(at(2 * DAY + 1), ['attic'])
  assert.deepEqual(at(3 * DAY), [])
})

test('the offer and the notification say what will be missing', () => {
  const missed = /won’t say what needs you, and you won’t hear of landings, a red main or resumed work/
  assert.match(saysOffer('studio', DAY, true), missed)
  assert.match(saysOffer('studio', DAY, true), /^This phone’s key for studio ends in 24 hours\. /)
  // A phone that reads no notices, as Android, loses none of them.
  assert.doesNotMatch(saysOffer('studio', DAY, false), /landings/)
  assert.deepEqual([2 * DAY, 90 * 60_000, HOUR, HOUR - 1].map(ms => / ends (.*?)\./.exec(saysOffer('s', ms, true))[1]), ['in 2 days', 'in 2 hours', 'in an hour', 'in less than an hour'])
  const { title, body } = saysReminder('studio')
  assert.equal(title, 'This phone’s key for studio ends tomorrow')
  assert.match(body, missed)
  assert.match(saysNotRenewed('passkey_declined'), /closed the prompt/)
  assert.equal(saysNotRenewed('runner_offline'), 'The key wasn’t renewed. The runner is offline.')
  assert.doesNotMatch(saysNotRenewed('some_word'), /some_word/)
})

// ---- The notification ------------------------------------------------------------

test('one notification comes a day before the end with the app closed, and none is made twice', async () => {
  const { center, phone, start, reminders, newPhone } = await setup()
  const source = await start()
  const { fingerprint } = phone.session('r1')
  assert.deepEqual([...center.pending.values()].map(r => [r.id, r.at]), [[REMINDER + fingerprint, START + 6 * DAY]])
  await reminders.sync()
  assert.equal(center.pending.size, 1)
  source.dispose()
  // Nothing of the app's runs from here on.
  center.pass(6 * DAY - 1)
  assert.equal(center.showing.size, 0)
  center.pass(1)
  assert.equal(center.showing.size, 1)
  assert.equal(center.pending.size, 0)
  // Opened the next hour: it stays while it is true, isn't made again, and goes once the key has ended.
  center.pass(HOUR)
  const opened = newPhone()
  const again = new Reminders(center, () => opened.held)
  await again.sync()
  assert.deepEqual([center.showing.size, center.pending.size], [1, 0])
  center.pass(DAY)
  await again.sync()
  assert.equal(center.showing.size, 0)
})

test('the app touches only its own notifications, and one that iOS refuses is tried again', async () => {
  const clock = { now: START }
  const center = centerOn(clock)
  center.showing.set('needs_you:1', {})
  center.pending.set('other', { at: START + DAY })
  let held = [{ runner: { label: 'studio' }, key: { fingerprint: 'SHA256:a', expiresAt: START + 7 * DAY, notices: true } }]
  const { schedule } = center
  center.schedule = async () => { throw new Error('denied') }
  const reminders = new Reminders(center, () => held)
  await reminders.sync()
  center.schedule = schedule
  await reminders.sync()
  assert.ok(center.pending.has(`${REMINDER}SHA256:a`))
  held = []
  await reminders.sync()
  assert.deepEqual([[...center.pending.keys()], [...center.showing.keys()]], [['other'], ['needs_you:1']])
  assert.deepEqual([isReminder(`${REMINDER}x`), isReminder('needs_you:1')], [true, false])
  // A key with no notices sealed to it has nothing in them to miss.
  assert.deepEqual(remindersOf([{ runner: { label: 'x' }, key: { fingerprint: 'b', expiresAt: START } }]), [])
})

test('a key refused by the runner, or a sign-out, takes its notification with it', async () => {
  for (const end of ['forgetSession', 'forget']) {
    const { center, phone, start } = await setup()
    await start()
    assert.equal(center.pending.size, 1)
    phone[end]('r1')
    await settled()
    assert.equal(center.pending.size, 0, end)
  }
})

// ---- Renewing ----------------------------------------------------------------------

test('one prompt renews the key for seven more days, on a connection of the passkey\'s, and the notification moves with it', async () => {
  const { center, clock, phone, device, start, plan, events, links, line } = await setup()
  const source = await start()
  const first = phone.session('r1')
  // Later, connected by the key itself, with the notification showing.
  source.dispose()
  center.pass(6 * DAY + HOUR)
  const later = await start()
  assert.deepEqual([...links.values()], ['session'])
  assert.equal(center.showing.size, 1)
  assert.equal(offers(phone.held, clock.now).length, 1)
  Object.assign(plan, { prompts: 0 })
  events.length = 0

  const states = []
  later.onStatus(() => states.push(later.status.state))
  // Pressed twice: one renewal.
  await Promise.all([later.renew(), later.renew()])
  await settled()
  assert.equal(plan.prompts, 1)
  const second = phone.session('r1')
  assert.notEqual(second.fingerprint, first.fingerprint)
  assert.equal(second.expiresAt, clock.now + 7 * DAY)
  assert.equal(line.key, second.line)
  assert.deepEqual([...device.keys.keys()], [second.alias], 'the old key is gone from the phone')
  assert.deepEqual(offers(phone.held, clock.now), [])
  assert.equal(center.showing.size, 0)
  assert.deepEqual([...center.pending.values()].map(r => [r.id, r.at]), [[REMINDER + second.fingerprint, clock.now + 6 * DAY]])
  // The screens moved to the new connection, and never saw the old one lost.
  assert.deepEqual(states, ['live'])
  assert.deepEqual([...links.values()], ['passkey'])
  assert.ok(links.has(later.link))
  assert.deepEqual(later.transport.limits(), LIMITS, 'and still take files')
  // The next connection is the new key's, and so is the next renewal: the two names take turns.
  for (const link of [...links.keys()]) links.delete(link)
  later.dispose()
  const third = await start()
  assert.deepEqual([...links.values()], ['session'])
  await third.renew()
  assert.equal(phone.session('r1').alias, first.alias)
  assert.equal(device.keys.size, 1)
})

test('there is no moment, from before the renewal to after the old key\'s end, when a notice wouldn\'t open', async () => {
  const { center, phone, device, start, plan, events, opens, relay, clock, newPhone } = await setup()
  const source = await start()
  center.pass(5 * DAY + HOUR)
  const old = phone.session('r1')
  assert.ok(opens())
  events.length = 0
  plan.enroll = async ({ line }) => {
    assert.ok(opens(), 'while the runner is asked')
    assert.ok(relay.keys.includes(fingerprintOf(line)), 'the relay has the new key before the runner does')
    assert.ok(relay.keys.includes(old.fingerprint))
  }
  await source.renew()
  assert.ok(opens(), 'as soon as it is done')
  await settled()
  const now = phone.session('r1')
  assert.ok(opens())
  // One sealed to the old key may still be on its way: the relay passes it on, and the phone opens it.
  assert.deepEqual(relay.keys, [now.fingerprint, old.fingerprint])
  assert.deepEqual([...device.notices.keys()].sort(), [now.fingerprint, old.fingerprint].sort())
  // Past the old key's own end, which takes its notice key.
  center.pass(old.expiresAt - clock.now)
  assert.ok(opens())
  assert.deepEqual(phone.noticeKeys, [now.fingerprint])
  const next = newPhone()
  assert.deepEqual([...device.notices.keys()], [now.fingerprint])
  assert.equal(next.session('r1').before, undefined)
  center.pass(now.expiresAt - clock.now - 1)
  assert.ok(opens())
  center.pass(1)
  assert.ok(!opens(), 'not renewed again: the relay\'s fixed words, as before')
  assert.deepEqual([phone.noticeKeys, phone.session('r1')], [[], null])
})

test('a renewal that fails leaves the old key, its notices and its notification as they were, and says why', async () => {
  const cases = {
    passkey_declined: s => { s.plan.sheet = async () => { throw new Error('ASAuthorizationError 1001: ') } },
    runner_offline: s => { s.plan.offline = true },
    refused: s => { s.plan.enroll = async () => { throw new Error('refused') } },
  }
  for (const [why, break_] of Object.entries(cases)) {
    const s = await setup()
    const source = await s.start()
    s.center.pass(5 * DAY + HOUR)
    const old = s.phone.session('r1')
    break_(s)
    await assert.rejects(source.renew(), new RegExp(why))
    await settled()
    assert.deepEqual(s.phone.session('r1'), old, why)
    assert.deepEqual([[...s.device.keys.keys()], [...s.device.notices.keys()], s.relay.keys], [[old.alias], [old.fingerprint], [old.fingerprint]], why)
    assert.deepEqual([...s.center.pending.keys()], [REMINDER + old.fingerprint], why)
    assert.equal(source.status.state, 'live', why)
    assert.ok(s.opens(), why)
    assert.equal(offers(s.phone.held, s.clock.now).length, 1, 'still on offer')
    // And the next press works.
    Object.assign(s.plan, { sheet: async () => {}, enroll: async () => {}, offline: false })
    await source.renew()
    assert.notEqual(s.phone.session('r1').fingerprint, old.fingerprint)
  }
  const s = await setup({ takesSessionKeys: false })
  const source = await s.start()
  await assert.rejects(source.renew(), /runner_too_old/)
})

test('a relay that is down or never answers holds no renewal up', async () => {
  const s = await setup()
  const source = await s.start()
  s.relay.down = true
  await source.renew()
  s.relay.down = false
  s.relay.hangs = true
  s.told = new Set(s.due)
  const old = s.phone.session('r1').fingerprint
  const renewing = source.renew()
  const wait = () => s.due.findLast(d => d.ms === 5000 && !s.told.has(d))
  await until('the wait for the relay', wait)
  wait().run()
  await renewing
  assert.notEqual(s.phone.session('r1').fingerprint, old)
})

test('a key that ends while the prompt is open is renewed all the same', async () => {
  const s = await setup()
  const source = await s.start()
  s.center.pass(7 * DAY - 1000)
  s.plan.sheet = async () => s.center.pass(2000)
  s.plan.enroll = async ({ line }) => assert.ok(s.relay.keys.includes(fingerprintOf(line)))
  await source.renew()
  await settled()
  assert.deepEqual([...s.device.keys.keys()], [s.phone.session('r1').alias], 'the new key, and only it')
  assert.ok(s.opens())
  source.dispose()
  s.plan.prompts = 0
  await s.start()
  assert.equal(s.plan.prompts, 0, 'the next connection is the new key\'s')
})

test('signing out during a renewal leaves no key, no notice key and no notification', async () => {
  const s = await setup()
  const source = await s.start()
  s.plan.enroll = async () => s.phone.forget()
  await assert.rejects(source.renew(), /signed_out/)
  await settled()
  assert.deepEqual([s.device.keys.size, s.device.notices.size, s.center.pending.size, s.store.get('fc.sessions') || null], [0, 0, 0, null])
})

test('a key left by a renewal the phone was stopped in the middle of is never used, and goes', async () => {
  const s = await setup()
  await s.start()
  const { alias } = s.phone.session('r1')
  s.device.sessionKey(`${alias}-next`)
  const left = s.device.keys.get(`${alias}-next`)
  assert.equal(s.phone.nextAlias('r1'), `${alias}-next`)
  assert.ok(!s.device.keys.has(`${alias}-next`))
  s.device.keys.set(`${alias}-next`, left)
  s.phone.forget()
  assert.equal(s.device.keys.size, 0)
})

test('another runner\'s key is renewed as the app connects to it, once', async () => {
  const s = await setup()
  const first = await s.start({}, 'r2')
  const old = s.phone.session('r2')
  first.dispose()
  s.center.pass(5 * DAY + HOUR)
  s.plan.prompts = 0
  const source = await s.start({ renews: true }, 'r2')
  await until('the new key', () => s.phone.session('r2').fingerprint !== old.fingerprint)
  assert.deepEqual([s.plan.prompts, source.status.state], [1, 'live'])
  // Lost later: the key, not the passkey.
  s.lose(source.link)
  s.due.find(d => d.ms === 1000).run()
  await until('the redial', () => source.status.state === 'live')
  assert.equal(s.plan.prompts, 1)
})

test('Android renews too, with no notices to keep', async () => {
  const s = await setup({ device: android() })
  const source = await s.start()
  s.center.pass(6 * DAY)
  const old = s.phone.session('r1')
  assert.equal(offers(s.phone.held, s.clock.now).length, 1)
  await source.renew()
  assert.notEqual(s.phone.session('r1').line, old.line)
  assert.deepEqual([s.center.pending.size, s.device.keys.size, s.phone.noticeKeys], [0, 1, []])
})

test('a connection swapped in overtakes a dial under way, which changes nothing when it ends', async () => {
  for (const late of ['answers', 'fails']) {
    let answer
    let fail
    const closed = []
    const connected = []
    const due = []
    const connection = connectRunner({
      core: { call: async (name, arg) => { if (name === 'linkClose') closed.push(JSON.parse(arg).link); return 'null' } },
      connect: link => connected.push(link), after: run => { due.push(run); return () => {} },
      dial: () => new Promise((done, no) => { answer = done; fail = no }),
    })
    await connection.swap(async () => ({ link: 7, workspaces: [{ id: 'w1' }] }))
    if (late === 'answers') answer({ link: 3, workspaces: [] })
    else fail(new Error('lost'))
    await settled()
    assert.deepEqual([connection.link, connection.status.state, connected.length, due.length], [7, 'live', 1, 0])
    assert.deepEqual(closed, late === 'answers' ? [3] : [])
    // One that fails leaves the one there is.
    await assert.rejects(connection.swap(async () => { throw new Error('no') }), /no/)
    assert.deepEqual([connection.link, connection.status.state], [7, 'live'])
    connection.dispose()
    await assert.rejects(connection.swap(async () => ({ link: 9, workspaces: [] })), /closed/)
    assert.ok(closed.includes(9))
  }
})

// ---- A key from before the app read notices (ov-2160) ------------------------------

/// A summary the runner's own Rust sealed, and the key it sealed it to (crates/daemon `push::notice_seal`).
const SEALED = JSON.parse(readFileSync(new URL('../../../test/fixtures/notice-seal.json', import.meta.url), 'utf8'))
const FIXED = { title: 'Needs you', body: 'Something needs your attention.' }

/// An iPhone whose next notice keys are the fixture's, so what the runner sealed there opens here.
function fixtureIphone() {
  const device = iphone()
  const point = Buffer.from(SEALED.point, 'base64url')
  const jwk = { kty: 'EC', crv: 'P-256', d: SEALED.d, x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }
  device.makeNoticeKey = (fingerprint, runner) => {
    device.notices.set(fingerprint, { privateKey: createPrivateKey({ key: jwk, format: 'jwk' }), jwk, runner })
    return device.pointOf(fingerprint)
  }
  return device
}

/// The notification this phone shows for a wake now. The runner seals to the notice key it was given, the relay passes on the
/// one sealed to a key it was told of (services/relay src/app-push.ts), and the phone opens it. The words are the web worker's
/// own code: notice-swift.test.mjs holds the extension's Swift to the same words for this same fixture.
async function notification({ line, relay, device }) {
  const sealed = line.notice ? [{ k: fingerprintOf(line.key), c: SEALED.sealed }] : []
  if (line.notice) assert.equal(line.notice, SEALED.point)
  const passed = sealed.filter(({ k }) => relay.keys.includes(k))
  const keys = new Map()
  for (const [fingerprint, { jwk, runner }] of device.notices) {
    keys.set(fingerprint, { runner, point: SEALED.point, key: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']) })
  }
  const { opened, needsGroup } = new Function('self', `${pushWorker}; return { opened, needsGroup }`)({ addEventListener() {} })
  const summary = await opened({ sealed: passed }, keys)
  const { title, body } = summary ? needsGroup([summary]) : FIXED
  return { title, body }
}

/// A phone as build 7756 left it: a live key on r1, which the runner takes, and a record that says nothing of notices.
async function from7756(o = {}) {
  const s = await setup({ device: fixtureIphone(), ...o })
  const alias = s.phone.aliasOf('r1')
  const { line } = sessionKey(s.device, alias)
  const expiresAt = START + 5 * DAY
  Object.assign(s.line, { key: line, expiresAt })
  s.store.set('fc.sessions', JSON.stringify({ account: ACCOUNT.id, keys: { r1: { alias, line, fingerprint: fingerprintOf(line), expiresAt } } }))
  await s.registration.tell()
  return s
}

test('a key from before notices, as build 7756 kept it, is offered at the next connection, and one touch later a notification names its item', async () => {
  const s = await from7756()
  const source = await s.start()
  assert.deepEqual([source.status.state, s.plan.prompts], ['live', 0], 'connecting asks for nothing')
  assert.deepEqual([s.registration.standing, s.relay.keys], ['on', []])
  assert.deepEqual(await notification(s), FIXED, 'the fault: the relay\'s fixed words')

  // What the screens and Account show then.
  const offer = offerOf(s.phone, s.clock.now, true)
  assert.deepEqual([offer.runner.id, offer.ends, offer.lacks], ['r1', false, 'old'])
  assert.equal(offerOf(s.phone, s.clock.now, true, false), null, 'Account lists it itself')
  assert.deepEqual(wordless(s.phone, s.clock.now).map(w => [w.runner.id, w.why]), [['r1', 'old'], ['r2', 'none']])

  await source.renew()
  await settled()
  assert.equal(s.plan.prompts, 1)
  const { title, body } = await notification(s)
  assert.equal(title, '3 things need you')
  assert.match(body, /^ov-1899 needs your decision: 7-day session keys\n/)
  assert.equal(offerOf(s.phone, s.clock.now, true), null)
  assert.deepEqual(wordless(s.phone, s.clock.now).map(w => w.runner.id), ['r2'])
  // And after the app starts again.
  assert.equal(offerOf(s.newPhone(), s.clock.now, true), null)
})

test('closing the prompt leaves the old key working and the offer up', async () => {
  const s = await from7756()
  const source = await s.start()
  const old = s.phone.session('r1')
  s.plan.sheet = async () => { throw new Error('ASAuthorizationError 1001: ') }
  await assert.rejects(source.renew(), /passkey_declined/)
  assert.deepEqual([s.phone.session('r1'), source.status.state], [old, 'live'])
  assert.equal(offerOf(s.phone, s.clock.now, true).lacks, 'old')
})

test('the offer waits for notifications to be on, and a key about to end is offered with both reasons', async () => {
  const s = await from7756()
  assert.equal(offerOf(s.phone, s.clock.now, false), null)
  const at = START + 4 * DAY
  for (const older of [true, false]) {
    const both = offerOf(s.phone, at, true, older)
    assert.deepEqual([both.ends, both.left, both.lacks], [true, DAY, 'old'])
    assert.equal(offerOf(s.phone, at, false, older).lacks, null)
  }
  assert.deepEqual(wordless(s.phone, at).map(w => [w.why, w.ends]), [['old', DAY], ['none', null]])
  assert.equal(wordless(s.phone, START)[0].ends, null)
  s.clock.now = START + 5 * DAY
  assert.equal(offerOf(s.phone, s.clock.now, true), null)
  assert.equal(wordless(s.phone, s.clock.now)[0].why, 'none')
  // Android opens no notices, so it has none to offer.
  const other = await from7756({ device: android() })
  assert.deepEqual([offerOf(other.phone, START, true), wordless(other.phone, START)], [null, []])
})

test('a runner that takes no notice keys gets none and isn\'t offered again, and Account goes on saying so until it does', async () => {
  const s = await from7756()
  s.plan.takesNoticeKeys = false
  s.plan.enroll = async ({ notifyKey }) => assert.equal(notifyKey, '')
  const source = await s.start()
  await source.renew()
  await settled()
  assert.deepEqual([s.phone.session('r1').notices, s.device.notices.size, s.relay.keys], [false, 0, []])
  assert.equal(offerOf(s.phone, s.clock.now, true), null)
  assert.equal(wordless(s.phone, s.clock.now)[0].why, 'without')
  // Updated since: Account's button is the same renewal.
  Object.assign(s.plan, { takesNoticeKeys: true, enroll: async () => {} })
  await source.renew()
  await settled()
  assert.equal((await notification(s)).title, '3 things need you')
})

test('Account says why for each runner', () => {
  const start = /^Notifications from studio can’t say what they’re about: /
  for (const why of ['old', 'without', 'none']) assert.match(saysWordless('studio', why), start)
  assert.match(saysWordless('studio', 'old'), /key for it is from before the app could show that\. .*passkey renews/)
  assert.match(saysWordless('studio', 'without'), /Update the runner/)
  assert.match(saysWordless('studio', 'none'), /no current key/)
  // One about to end as well: both reasons, in one offer.
  for (const why of ['old', 'without']) {
    assert.equal(saysWordless('studio', why, DAY), `This phone’s key for studio ends in 24 hours. After that, connecting needs your passkey. ${saysWordless('studio', why)}`)
  }
  // With no key there is nothing to renew.
  assert.deepEqual([saysRenew(false, false), saysRenew(true, false)], ['Renew', 'Make a Key'])
  assert.equal(saysNotRenewed('passkey_declined', true), 'You closed the prompt, so no key was made.')
  assert.equal(saysNotRenewed('runner_offline', true), 'No key was made. The runner is offline.')
})
