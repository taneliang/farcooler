// Coming back to the app, and the network returning, dial at once and start
// the delays over (ov-2116): link.ts over a fake dial, clock and app, and
// wiring/presence.ts over stand-ins for React Native and the device module.

import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

import { connectRunner } from '../src/runner/link.ts'

const settle = () => new Promise(done => setImmediate(done))

/// A connection whose dials fail while `net.fails`, its timers run by hand, on an app that is `app.away` or in front.
async function connected({ away = false, fails = true } = {}) {
  const net = { fails, dials: 0, held: null }
  const app = { away, heard: new Set(), back() { for (const listener of [...this.heard]) listener() } }
  const timers = new Set()
  const connection = connectRunner({
    core: { call: async () => 'null' }, connect() {},
    after: (run, ms) => {
      const timer = { run, ms }
      timers.add(timer)
      return () => timers.delete(timer)
    },
    presence: { away: () => app.away, onBack(listener) { app.heard.add(listener); return () => app.heard.delete(listener) } },
    stops: why => why === 'passkey_needed',
    async dial() {
      net.dials += 1
      if (net.held) await new Promise(done => net.held.push(done))
      if (net.fails) throw new Error(net.fails === true ? 'signaling' : net.fails)
      return { link: net.dials, workspaces: [{ id: 'w1' }] }
    },
  })
  await settle()
  /// The wait under way, in ms; none is null.
  const waits = () => { assert.ok(timers.size <= 1, 'one wait at most'); return timers.size ? [...timers][0].ms : null }
  const elapse = async () => {
    const [timer] = timers
    timers.delete(timer)
    timer.run()
    await settle()
  }
  const back = async () => { app.back(); await settle() }
  return { net, app, connection, waits, elapse, back }
}

test('coming back dials without waiting, and the delays start again from 1 s', async () => {
  const { net, waits, elapse, back, connection } = await connected()
  for (const ms of [1000, 2000, 4000, 8000, 16_000, 30_000]) {
    assert.equal(waits(), ms)
    await elapse()
  }
  const before = net.dials
  await back()
  assert.equal(net.dials, before + 1, 'dialed with no timer run')
  assert.equal(waits(), 1000)
  await elapse()
  assert.equal(waits(), 2000)
  net.fails = false
  await back()
  assert.equal(connection.status.state, 'live')
  assert.equal(waits(), null)
})

test('nothing is dialed in the background, by a timer, a loss or the network; coming back dials once', async () => {
  const { net, app, waits, elapse, back, connection } = await connected()
  await elapse()
  app.away = true
  await elapse()
  assert.equal(net.dials, 2)
  // The network returns while still away.
  await back()
  assert.equal(net.dials, 2)
  assert.equal(waits(), null)
  app.away = false
  net.fails = false
  await back()
  assert.equal(net.dials, 3)
  assert.equal(connection.status.state, 'live')

  app.away = true
  connection.hear(3, '{"kind":"lost"}')
  await elapse()
  assert.equal(net.dials, 3)
  app.away = false
  await back()
  assert.equal(net.dials, 4)
})

test('a connection begun in the background waits for the app', async () => {
  const { net, app, back, connection } = await connected({ away: true, fails: false })
  assert.equal(net.dials, 0)
  app.away = false
  await back()
  assert.equal(net.dials, 1)
  assert.equal(connection.status.state, 'live')
})

test('a runner that waits for the passkey is not dialed', async () => {
  const { net, waits, back, connection } = await connected({ fails: 'passkey_needed' })
  assert.equal(connection.status.state, 'stopped')
  await back()
  assert.equal(net.dials, 1)
  assert.equal(waits(), null)
  assert.equal(connection.status.state, 'stopped')
})

test('a live connection is left as it is', async () => {
  const { net, waits, back, connection } = await connected({ fails: false })
  await back()
  assert.equal(net.dials, 1)
  connection.hear(1, '{"kind":"lost"}')
  assert.equal(waits(), 1000)
})

test('a dial under way isn\'t doubled; if it fails, the next follows at once', async () => {
  const { net, waits, elapse, back } = await connected()
  await elapse()
  net.held = []
  await elapse()
  await back()
  await back()
  assert.equal(net.dials, 3)
  net.held.shift()()
  await settle()
  assert.equal(net.dials, 4, 'at once')
  assert.equal(waits(), null)
  net.held.shift()()
  await settle()
  assert.equal(waits(), 1000)
})

test('a disposed connection no longer listens', async () => {
  const { app, connection } = await connected()
  connection.dispose()
  assert.equal(app.heard.size, 0)
})

const phone = globalThis.__fcReconnect = { state: 'active', app: new Set(), network: new Set() }
const STANDS = {
  'react-native': `
    export const AppState = {
      get currentState() { return phone.state },
      addEventListener: (_, heard) => { phone.app.add(heard); return { remove: () => phone.app.delete(heard) } },
    }`,
  '../../modules/fc-device': `export const FcDevice = { addListener: (event, heard) => {
    if (event !== 'onNetwork') throw new Error(event)
    phone.network.add(heard)
    return { remove: () => phone.network.delete(heard) }
  } }`,
}
registerHooks({
  resolve: (specifier, context, next) => Object.hasOwn(STANDS, specifier) && context.parentURL?.endsWith('/src/wiring/presence.ts')
    ? { url: `data:text/javascript,${encodeURIComponent(`const phone = globalThis.__fcReconnect\n${STANDS[specifier]}`)}`, format: 'module', shortCircuit: true }
    : next(specifier, context),
})

test('on the phone, back is from the background, not from a passkey sheet; and the network\'s return', async () => {
  const { presence } = await import('../src/wiring/presence.ts')
  let heard = 0
  const stop = presence.onBack(() => { heard += 1 })
  const move = state => { phone.state = state; for (const each of [...phone.app]) each(state) }
  move('inactive')
  move('active')
  assert.equal(heard, 0)
  move('background')
  assert.equal(presence.away(), true)
  move('inactive')
  assert.equal(presence.away(), false)
  move('active')
  assert.equal(heard, 1)
  for (const each of [...phone.network]) each()
  assert.equal(heard, 2)
  stop()
  assert.deepEqual([phone.app.size, phone.network.size], [0, 0])
})
