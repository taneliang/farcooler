// The app's own wiring to expo-notifications (ov-2075, src/notices/native.ts),
// over a stand-in for iOS that does what expo's PushTokenModule.swift does:
// each answer to `getDevicePushTokenAsync` is announced to every token listener
// too, the same token or not.

import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const phone = globalThis.__fcPhone = { token: 'AB'.repeat(32), asked: 0, sent: [], status: 200, tokens: new Set(), fronts: new Set(), keys: new Set(), held: [], pending: [], showing: [], badges: [], tap: null }
phone.announce = () => { for (const heard of [...phone.tokens]) heard({ type: 'ios', data: phone.token }) }

const STANDS = {
  'react-native': `
    export const Platform = { OS: 'ios' }
    export const AppState = { addEventListener: (_, heard) => { phone.fronts.add(heard); return { remove: () => phone.fronts.delete(heard) } } }`,
  'expo-application': `export const getIosPushNotificationServiceEnvironmentAsync = async () => null`,
  'expo-notifications': `
    export const setNotificationHandler = handler => { phone.handler = handler }
    export const setBadgeCountAsync = async count => { phone.badges.push(count); return true }
    export const getPermissionsAsync = async () => ({ granted: true, status: 'granted', canAskAgain: true })
    export const SchedulableTriggerInputTypes = { DATE: 'date' }
    export const DEFAULT_ACTION_IDENTIFIER = 'default'
    export const getAllScheduledNotificationsAsync = async () => phone.pending
    export const getPresentedNotificationsAsync = async () => phone.showing.map(request => ({ request }))
    export const scheduleNotificationAsync = async request => { phone.pending.push(request); return request.identifier }
    export const cancelScheduledNotificationAsync = async id => { phone.pending = phone.pending.filter(r => r.identifier !== id) }
    export const dismissNotificationAsync = async id => { phone.showing = phone.showing.filter(r => r.identifier !== id) }
    export const getLastNotificationResponse = () => null
    export const clearLastNotificationResponse = () => {}
    export const addNotificationResponseReceivedListener = heard => { phone.tap = heard; return { remove: () => { phone.tap = null } } }
    export const unregisterForNotificationsAsync = async () => {}
    export const addPushTokenListener = heard => { phone.tokens.add(heard); return { remove: () => phone.tokens.delete(heard) } }
    export async function getDevicePushTokenAsync() {
      phone.asked += 1
      // A loop ends here, so that it fails the test and doesn't hang it.
      if (phone.asked < 20) setImmediate(phone.announce)
      return { type: 'ios', data: phone.token }
    }`,
  '../../modules/fc-device': `export const FcDevice = { simulator: false }`,
  '../account/native': `
    const holder = { account: { id: 'u1' }, noticeKeys: ['SHA256:a'], get held() { return phone.held }, onChange: heard => { phone.keys.add(heard); return () => phone.keys.delete(heard) } }
    export const phoneNow = () => holder
    export const relay = {
      onAccount: () => () => {},
      installSecret: () => 'the-secret',
      async call(route, body) { phone.sent.push(body.token); return { status: phone.status, body: null } },
    }`,
}
registerHooks({
  resolve: (specifier, context, next) => Object.hasOwn(STANDS, specifier) && context.parentURL?.endsWith('/src/notices/native.ts')
    ? { url: `data:text/javascript,${encodeURIComponent(`const phone = globalThis.__fcPhone\n${STANDS[specifier]}`)}`, format: 'module', shortCircuit: true }
    : next(specifier, context),
})
const { keepTold, leaveNotices, notices, onTap, standing } = await import('../src/notices/native.ts')

/// Long enough for a loop to go round many times.
const settled = async () => { for (let i = 0; i < 50; i += 1) await new Promise(setImmediate) }
const front = () => { for (const heard of [...phone.fronts]) heard('active') }

test('Apple is asked for the token once at each launch and return to the front, though iOS announces every answer', async () => {
  const stop = keepTold()
  await settled()
  assert.deepEqual([standing(), phone.asked, phone.sent], ['on', 1, ['ab'.repeat(32)]])
  front()
  await settled()
  assert.deepEqual([phone.asked, phone.sent.length], [2, 1])

  // Apple changes the token while the app runs: the relay is told, and Apple isn't asked.
  phone.token = 'CD'.repeat(32)
  phone.announce()
  await settled()
  assert.deepEqual([standing(), phone.asked, phone.sent], ['on', 2, ['ab'.repeat(32), 'cd'.repeat(32)]])

  // A relay that refuses is told once for each try, not again for the announcement.
  Object.assign(phone, { token: 'EF'.repeat(32), status: 503 })
  front()
  await settled()
  assert.deepEqual([standing(), phone.asked, phone.sent.length], ['unavailable', 3, 3])

  stop()
  assert.deepEqual([phone.tokens.size, phone.fronts.size], [0, 0])
})

test('iOS is handed a notification for the day before a key ends, a renewed key moves it, and a tap opens the app\'s first screen (ov-2115)', async () => {
  const DAY = 86_400_000
  const key = (fingerprint, expiresAt) => ({ runner: { id: 'r1', label: 'studio' }, key: { fingerprint, expiresAt, notices: true } })
  const ends = Date.now() + 7 * DAY
  phone.held = [key('SHA256:a', ends)]
  const stop = keepTold()
  await settled()
  assert.deepEqual(phone.pending.map(r => [r.identifier, r.trigger]), [['fc.key-ends:SHA256:a', { type: 'date', date: ends - DAY }]])
  assert.match(phone.pending[0].content.title, /studio ends tomorrow/)
  // Shown, then renewed.
  phone.showing = [...phone.pending, { identifier: 'needs_you:1' }]
  phone.pending = []
  phone.held = [key('SHA256:b', ends + 6 * DAY)]
  for (const heard of phone.keys) heard()
  await settled()
  assert.deepEqual([phone.pending.map(r => r.identifier), phone.showing.map(r => r.identifier)], [['fc.key-ends:SHA256:b'], ['needs_you:1']])
  const taps = []
  const deaf = onTap(tap => taps.push(tap))
  const tap = (identifier, content = { data: null }) => phone.tap({ actionIdentifier: 'default', notification: { date: 1, request: { identifier, content } } })
  tap('fc.key-ends:SHA256:b')
  tap('other')
  assert.deepEqual(taps, [{ runner: null, goes: { link: { workspace: null, thing: { kind: 'list', place: 'home' } } } }])
  deaf()
  stop()
  assert.equal(phone.keys.size, 0)
})

test('a read of Needs you puts its count on the icon, and signing out takes it off', async () => {
  // One that arrives while the app is open sets the icon too.
  assert.equal((await phone.handler.handleNotification()).shouldSetBadge, true)
  notices.begin('r1')([{ id: 'a', counted: true }, { id: 'b', counted: false }, { id: 'c' }])
  notices.begin('r1')([])
  leaveNotices()
  await settled()
  assert.deepEqual(phone.badges, [2, 0, 0])
})
