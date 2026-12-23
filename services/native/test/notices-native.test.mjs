// The app's own wiring to expo-notifications (ov-2075, src/notices/native.ts),
// over a stand-in for iOS that does what expo's PushTokenModule.swift does:
// each answer to `getDevicePushTokenAsync` is announced to every token listener
// too, the same token or not.

import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const phone = globalThis.__fcPhone = { token: 'AB'.repeat(32), asked: 0, sent: [], status: 200, tokens: new Set(), fronts: new Set() }
phone.announce = () => { for (const heard of [...phone.tokens]) heard({ type: 'ios', data: phone.token }) }

const STANDS = {
  'react-native': `
    export const Platform = { OS: 'ios' }
    export const AppState = { addEventListener: (_, heard) => { phone.fronts.add(heard); return { remove: () => phone.fronts.delete(heard) } } }`,
  'expo-application': `export const getIosPushNotificationServiceEnvironmentAsync = async () => null`,
  'expo-notifications': `
    export const setNotificationHandler = () => {}
    export const getPermissionsAsync = async () => ({ granted: true, status: 'granted', canAskAgain: true })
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
    const holder = { account: { id: 'u1' }, noticeKeys: ['SHA256:a'], onChange: () => () => {} }
    export const phoneNow = () => holder
    export const relay = {
      onAccount: () => () => {},
      async call(route, body) { phone.sent.push(body.token); return { status: phone.status, body: null } },
    }`,
}
registerHooks({
  resolve: (specifier, context, next) => Object.hasOwn(STANDS, specifier) && context.parentURL?.endsWith('/src/notices/native.ts')
    ? { url: `data:text/javascript,${encodeURIComponent(`const phone = globalThis.__fcPhone\n${STANDS[specifier]}`)}`, format: 'module', shortCircuit: true }
    : next(specifier, context),
})
const { keepTold, standing } = await import('../src/notices/native.ts')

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
