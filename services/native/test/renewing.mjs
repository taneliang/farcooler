// A phone's key for one runner, over stand-ins for the clock, iOS's
// notification center, the relay, the page and the runner: what
// renewal.test.mjs and phone-key.test.mjs share.

import assert from 'node:assert/strict'

import { Phone } from '../src/account/phone.ts'
import { PushRegistration } from '../src/notices/register.ts'
import { Reminders } from '../src/notices/reminders.ts'
import { remoteSource } from '../src/runner/remote.ts'
import { makePasskey } from '../src/signin/device.ts'
import { fingerprintOf, loginName } from '../src/signin/fingerprint.ts'
import { fromB64, toB64 } from '../src/signin/webauthn.ts'
import { iphone } from './phone.mjs'
import { until } from './until.mjs'

export const HOUR = 3_600_000
export const DAY = 24 * HOUR
export const START = Date.UTC(2026, 11, 23, 9)
export const ACCOUNT = { id: 'u1', email: '' }
export const HOST_KEY = `SHA256:${'h'.repeat(43)}`
/// What the runner takes beside a message.
export const LIMITS = { images: true, files: true, each: 16, total: 50 }
export const RP = 'app.canary.farcooler.com'
const string = bytes => [0, 0, bytes.length >> 8, bytes.length & 255, ...bytes]
/// What an SSH client signs to log in as `me` with the key of `line` (bridge-signers.ts `isLogin`), base64.
export const loginFor = (line, enrolls) => {
  const [kind, blob] = line.split(' ')
  return toB64(Uint8Array.from([...string(Buffer.alloc(32, 1)), 50, ...[enrolls ? loginName('me', enrolls) : 'me', 'ssh-connection', 'publickey'].flatMap(t => string(Buffer.from(t))), 1, ...string(Buffer.from(kind)), ...string(fromB64(blob))]))
}
export const settled = async () => { for (let i = 0; i < 20; i += 1) await new Promise(setImmediate) }

/// iOS's notification center on the test's clock: what is due by now shows, whatever the app is doing.
export function centerOn(clock) {
  const pending = new Map()
  const showing = new Map()
  return {
    pending, showing,
    pass(ms) {
      clock.now += ms
      for (const [id, r] of pending) if (r.at <= clock.now) { pending.delete(id); showing.set(id, r) }
    },
    scheduled: async () => [...pending.keys()],
    shown: async () => [...showing.keys()],
    async schedule(r) { assert.ok(r.at > clock.now, 'iOS refuses a time that has passed'); pending.set(r.id, r) },
    cancel: async id => void pending.delete(id),
    dismiss: async id => void showing.delete(id),
    now: () => clock.now,
  }
}

/// An iPhone (or `device`) signed in to an account with two runners, connected to r1 through a stand-in page, with a runner that
/// holds the rules that matter here: seven days by its clock, a new key only on a connection the passkey made, and the old one's connections closed as it goes.
export async function setup({ device = iphone(), takesSessionKeys = true } = {}) {
  const clock = { now: START }
  const center = centerOn(clock)
  const store = new Map()
  const kept = { get: key => store.get(key) || null, set: (key, value) => void store.set(key, value), remove: key => void store.delete(key) }
  const passkey = await makePasskey(device, { rpId: RP, userId: new Uint8Array(32), name: 'owner', challenge: new Uint8Array(32) })
  const runner = (id, label) => ({ id, label, user: 'me', host_key: HOST_KEY, token: '', why: '' })
  store.set('fc.phone', JSON.stringify({ account: ACCOUNT.id, passkey: { id: toB64(passkey.id), spki: toB64(passkey.spki) }, runners: [runner('r1', 'studio'), runner('r2', 'attic')], pinnedAt: {} }))
  const { passkeyGet } = device
  device.passkeyGet = async json => { plan.prompts += 1; await plan.sheet(); return await passkeyGet(json) }

  const events = []
  /// The relay's row for this phone, and what the runner has: its one key for the phone, and its live connections.
  const relay = { keys: [], down: false }
  const line = { key: null, expiresAt: 0, notice: '' }
  const links = new Map()
  const call = async (route, body) => {
    if (route === 'account/apns/add') {
      if (relay.down) return { status: 0, body: null }
      if (relay.hangs) return await new Promise(() => {})
      relay.keys = body.keys
      events.push(['relay', body.keys])
      return { status: 200, body: null }
    }
    const me = phone.passkey
    if (route === 'directory/me') return { status: 200, body: { teams: [{ id: 't', role: 'admin' }], devices: [{ id: 'd1', state: 'trusted', keyAFingerprint: fingerprintOf(me.line) }] } }
    if (route === 'directory/teams/runners') return { status: 200, body: { runners: [{ id: 'dir-1', name: 'studio', access: [{ user: ACCOUNT.id }] }, { id: 'dir-2', name: 'attic', access: [{ user: ACCOUNT.id }] }] } }
    return { status: 200, body: null }
  }
  const newPhone = () => new Phone({ kept, device, call, random: n => new Uint8Array(n), now: () => clock.now, rpId: RP }, ACCOUNT)
  const phone = newPhone()
  const registration = new PushRegistration({
    permission: async () => 'granted', token: async () => 'ab'.repeat(32), simulator: false, profile: async () => null, unregister: async () => {}, call, secret: () => 'the-secret', now: () => clock.now,
  }, () => phone)
  const reminders = new Reminders(center, () => phone.held)
  // As notices/native.ts `keepTold` has them.
  phone.onChange(() => { void registration.tell(); void reminders.sync() })

  /// What the stand-in runner does next: `sheet` is the person at the passkey's prompt, `enroll` runs before it answers.
  const plan = { sheet: async () => {}, enroll: async () => {}, prompts: 0, takesNoticeKeys: true, takesPhoneKeys: false, keep: async () => {} }
  let next = 0
  const host = { at: null, remote: null, wires: { closeAll() {} }, events: new Set() }
  const lose = link => { links.delete(link); for (const hear of host.events) hear(link, '{"kind":"lost"}') }
  const page = {
    async call(name, arg) {
      const args = JSON.parse(arg)
      if (name === 'tunnelOpen') { if (plan.offline) throw new Error('runner_offline'); return JSON.stringify({ conn: ++next }) }
      if (name === 'linkClose') { events.push(['close', args.link]); links.delete(args.link) }
      if (name === 'linkLogin') {
        const live = args.sessionLine && args.sessionLine === line.key && line.expiresAt > clock.now
        const { error } = live ? await host.remote.sessionSign(args.login, loginFor(args.sessionLine, args.enrolls)) : await host.remote.passkeySign(args.login, loginFor(args.keyA, args.enrolls))
        if (error) throw new Error(error === 'declined' ? 'passkey_declined' : error)
        const link = ++next
        links.set(link, live ? 'session' : 'passkey')
        events.push(['login', links.get(link)])
        return JSON.stringify({ link, workspaces: [{ id: 'w1' }], limits: LIMITS, takesSessionKeys, takesNoticeKeys: plan.takesNoticeKeys, takesPhoneKeys: plan.takesPhoneKeys })
      }
      if (name === 'linkEnroll') {
        assert.equal(links.get(args.link), 'passkey', 'the runner refuses a key asked for on a session key\'s connection')
        await plan.enroll(args)
        const replaced = args.replaces && args.replaces === fingerprintOf(line.key ?? '')
        Object.assign(line, { key: args.line, expiresAt: clock.now + 7 * DAY, notice: args.notifyKey })
        events.push(['enroll', fingerprintOf(args.line)])
        if (replaced) for (const [link, by] of [...links]) if (by === 'session') lose(link)
        return JSON.stringify({ fingerprint: fingerprintOf(args.line), expiresAt: line.expiresAt })
      }
      if (name === 'linkKeep') {
        events.push(['keep', args.fingerprint])
        await plan.keep(args)
        assert.ok(links.has(args.link) && args.fingerprint === fingerprintOf(line.key), 'the key the runner has')
        line.expiresAt = Infinity
        return JSON.stringify({ fingerprint: args.fingerprint, heldBy: 'ios' })
      }
      if (name === 'linkForget') { events.push(['forget', args.fingerprint]); await plan.forget?.(); line.key = null }
      return 'null'
    },
  }
  const due = []
  const deps = {
    core: page, phone, device, call, rpId: RP, label: 'iPhone app', memory: { get: () => null, set() {}, remove() {} }, host,
    after: (run, ms) => { const at = { run, ms }; due.push(at); return () => { const i = due.indexOf(at); if (i >= 0) due.splice(i, 1) } },
    told: () => registration.tell(),
  }
  const start = async (more = {}, id = 'r1') => {
    const source = remoteSource(id, true, { ...deps, ...more })
    await until('the dial\'s end', () => source.status.state !== 'dialing')
    await settled()
    return source
  }
  /// Whether a notice the runner seals now, news too, reaches the phone and opens there: its key is live, the relay has it, and the phone does.
  const opens = () => line.expiresAt > clock.now && relay.keys.includes(fingerprintOf(line.key)) && device.notices.has(fingerprintOf(line.key)) && line.notice !== ''
  return { core: page, host, clock, center, phone, newPhone, device, store, relay, line, links, plan, events, start, opens, due, reminders, registration, lose }
}
