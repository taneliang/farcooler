// A runner somewhere else (ov-2022): the two signers as the hidden page asks
// for them, the pins and session keys this phone holds, and the dial, over a
// fake device module (phone.mjs) and a stand-in for the page. Each of
// ov-2026's conditions C-2 to C-6 has a test here, named by it; C-7's is
// dom-lock.test.mjs's. The page itself, WebRTC and a real sshd are
// scripts/remote-walk.mjs.

import assert from 'node:assert/strict'
import { createPublicKey, randomBytes, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { checkRecord, pinKey, preparePins, verifyAssertion } from '@farcooler/web-client/pins'
import { passkeyOrigins } from '@farcooler/web-client/passkey-origins'
import { userHandle } from '@farcooler/web-client/user-handle'

import { Phone } from '../src/account/phone.ts'
import { bridgeSigners, isLogin } from '../src/signin/bridge-signers.ts'
import { makePasskey, passkeyAssert, sessionKey } from '../src/signin/device.ts'
import { fingerprintOf, loginName } from '../src/signin/fingerprint.ts'
import { installPinCrypto, pinCrypto } from '../src/signin/web-crypto.ts'
import { fromB64, pointOf, toB64, toB64url } from '../src/signin/webauthn.ts'
import { bridgedPages } from '../src/runner/pages.ts'
import { remoteRunner, remoteSource } from '../src/runner/remote.ts'
import { sshLogin } from '../src/test-setup/alone.ts'
import { CERT, iphone, phone as android } from './phone.mjs'
import { until } from './until.mjs'

/// What the runner takes beside a message, which its login answers (ov-2112).
const LIMITS = { images: true, files: true, each: 16, total: 50 }

const RP = 'app.canary.farcooler.com'
const ACCOUNT = { id: 'u1', email: 'o@example.com' }
const USER = 'me'
const HOST_KEY = `SHA256:${'h'.repeat(43)}`
const random = n => new Uint8Array(randomBytes(n))
/// proto/android-apps.json with the stand-in phone's certificate listed.
const LISTED = { hosts: { [RP]: [{ package: 'dev.farcooler.spike', sha256_cert_fingerprints: [CERT] }] } }

const ascii = text => Uint8Array.from(text, c => c.charCodeAt(0))
const strings = (...parts) => parts.flatMap(p => [p.length >>> 24, (p.length >>> 16) & 255, (p.length >>> 8) & 255, p.length & 255, ...p])
/// What an SSH client signs to log in with the key of `line`.
const loginFor = (line, user = USER, session = random(32)) => {
  const [kind, blob] = line.split(' ')
  return Uint8Array.from([...strings(session), 50, ...strings(ascii(user), ascii('ssh-connection'), ascii('publickey')), 1, ...strings(ascii(kind), fromB64(blob))])
}

/// A phone of either kind with a passkey the owner made, and what it was asked.
async function owned(platform) {
  const device = platform === 'android' ? android() : iphone()
  const asked = []
  const { passkeyGet, signBytes } = device
  device.passkeyGet = json => { asked.push(['passkey', JSON.parse(json)]); return passkeyGet(json) }
  device.signBytes = (alias, data) => { asked.push(['session', alias]); return signBytes(alias, data) }
  const passkey = await makePasskey(device, { rpId: RP, userId: await userHandle(ACCOUNT.id), name: 'owner', challenge: random(32) })
  /// The statement a browser had this passkey sign for `hostKey`, as the relay keeps it.
  const vouch = async (hostKey, at, runner = {}, retired) => {
    const prepared = await preparePins({ account: ACCOUNT.id, passkey, runners: [{ id: 'r1', label: 'studio', user: USER, host_key: hostKey, token: '', why: '', ...runner }], pinnedAt: { [pinKey(runner.id ?? 'r1', hostKey)]: at }, retired }, RP, at)
    const signed = await passkeyAssert({ ...device, passkeyGet }, RP, passkey.id)(prepared.challenge)
    return { id: `s${at}`, credential: toB64url(passkey.id), statement: prepared.text, authenticatorData: toB64url(signed.authenticatorData), clientDataJSON: toB64url(signed.clientDataJSON), signature: toB64url(signed.signature) }
  }
  return { device, asked, passkey, vouch, origins: platform === 'android' ? passkeyOrigins(RP, LISTED) : undefined }
}

const PLATFORMS = ['ios', 'android']

// ---- The two signers over the bridge ----------------------------------------

for (const platform of PLATFORMS) {
  test(`${platform}: C-5, each signer signs an SSH login for its own key and user, once, and nothing else`, async () => {
    const { device, asked, passkey } = await owned(platform)
    const key = sessionKey(device, 'fc-a')
    const signers = bridgeSigners(device)
    const open = () => signers.open({ rpId: RP, user: USER, passkey: { id: passkey.id, line: passkey.line }, session: { alias: 'fc-a', line: key.line }, ask: true }).id
    const good = { sessionSign: loginFor(key.line), passkeySign: loginFor(passkey.line) }
    // As the fixtures' login, which the runner's own Rust reads.
    const session = random(32)
    assert.deepEqual(loginFor(passkey.line, USER, session), sshLogin(session, USER, pointOf(passkey.spki), RP))

    const other = sessionKey(device, 'fc-b')
    for (const [name, data] of Object.entries(good)) {
      const line = name === 'sessionSign' ? key.line : passkey.line
      const bad = {
        'another user': loginFor(line, 'root'),
        'another key': loginFor(other.line),
        'the other signer\'s key': loginFor(name === 'sessionSign' ? passkey.line : key.line),
        'bytes after it': Uint8Array.from([...data, 0]),
        'cut short': data.slice(0, -1),
        'a short session id': loginFor(line, USER, random(8)),
        'a session id that runs past the end': Uint8Array.from([0xff, 0xff, 0xff, 0xff, ...data.slice(4)]),
        'another message': Uint8Array.from(data, (b, i) => (i === 36 ? 51 : b)),
        'no signature flag': Uint8Array.from(data, (b, i) => (i === 36 + 1 + 4 + USER.length + 4 + 14 + 4 + 9 ? 0 : b)),
        'a hash, as a pin statement\'s or a device change\'s': random(32),
        'nothing': new Uint8Array(),
      }
      asked.length = 0
      for (const [what, bytes] of Object.entries(bad)) assert.deepEqual(await signers[name](open(), toB64(bytes)), { error: 'refused' }, `${name}: ${what}`)
      for (const data of [null, 7, '!!']) assert.deepEqual(await signers[name](open(), data), { error: 'refused' })
      assert.deepEqual(await signers[name](999, toB64(data)), { error: 'refused' }, 'no such login')
      assert.deepEqual(asked, [], 'no key and no sheet was touched for any of them')

      const id = open()
      const signed = await signers[name](id, toB64(data))
      assert.equal(signed.error, undefined)
      if (name === 'sessionSign') {
        const jwk = createPublicKey({ key: Buffer.from(device.sessionKey('fc-a').publicKey, 'base64'), format: 'der', type: 'spki' })
        assert.ok(verify('sha256', data, { key: jwk, dsaEncoding: 'ieee-p1363' }, Buffer.from(signed.signature, 'base64')))
      } else {
        assert.equal(asked[0][1].userVerification, 'required')
        const assertion = Object.fromEntries(Object.entries(signed).map(([k, v]) => [k, fromB64(v)]))
        assert.ok(await verifyAssertion(passkey.spki, RP, data, assertion, platform === 'android' ? passkeyOrigins(RP, LISTED) : undefined))
      }
      assert.deepEqual(await signers[name](id, toB64(data)), { error: 'refused' }, 'a login needs one')
    }
    // A closed login signs nothing.
    const held = signers.open({ rpId: RP, user: USER, passkey, ask: true })
    held.close()
    assert.deepEqual(await signers.passkeySign(held.id, toB64(good.passkeySign)), { error: 'refused' })
  })
}

test('ov-2148: the login names the key it will enroll, and the page can have no other named', async () => {
  const { remote, page, enrolled, keyKept, phone, device, admits, asked } = await setup()
  await remote.dial(true)
  await keyKept(1)
  assert.equal(page.of('linkLogin')[0].enrolls, enrolled[0].line, 'the very key')
  // The session key signs in: the key made in case it didn't is gone, and by itself a dial makes none.
  await remote.dial(true)
  assert.equal(enrolled.length, 1)
  assert.deepEqual([...device.keys.keys()], [phone.session('r1').alias])
  await remote.dial(false)
  assert.equal(page.of('linkLogin').at(-1).enrolls, undefined)
  // A page that asks for its own key to be named, or none, gets no signature and no sheet.
  admits.session = null
  asked.length = 0
  const { call } = page
  for (const wrong of [sessionKey(android(), 'fc-theirs').line, undefined]) {
    page.call = (name, arg) => call(name, name === 'linkLogin' ? JSON.stringify({ ...JSON.parse(arg), enrolls: wrong }) : arg)
    await assert.rejects(remote.dial(true), /handshake_failed/)
  }
  assert.deepEqual(asked, [])
  assert.equal(enrolled.length, 1)
})

test('ov-2148: a login that a later one overtook leaves the later one\'s key alone', async () => {
  const gates = []
  const s = await setup({ login: (remote, args, signIn) => new Promise((go, stop) => gates.push({ go: () => signIn(remote, args).then(go, stop), stop })) })
  const { device, phone, enrolled, deps, keyKept, admits } = s
  const holds = () => device.keys.size === 1 && sessionKey(device, phone.session('r1').alias).line === phone.session('r1').line
  // The first fails, or signs in, while the second's prompt is up.
  for (const [n, end] of [[1, 'stop'], [2, 'go']]) {
    phone.forgetSession('r1')
    admits.session = null
    gates.length = 0
    const first = s.remote.dial(true)
    await until('the first login', () => gates.length === 1)
    deps.remote = remoteRunner('r1', deps)
    const second = deps.remote.dial(true)
    await until('the second login', () => gates.length === 2)
    gates[0][end](new Error('no_answer'))
    if (end === 'stop') await assert.rejects(first, /no_answer/)
    else await first.catch(() => {})
    gates[1].go()
    await second
    await keyKept(n)
    assert.ok(holds(), `the kept key is the enrolled one (${end})`)
    assert.equal(enrolled.length, n, 'the first enrolled none')
    deps.remote = s.remote
  }
})

test('the passkey waits for a press, and its refusals keep their words', async () => {
  const { device, asked, passkey } = await owned('ios')
  const signers = bridgeSigners(device)
  const data = toB64(loginFor(passkey.line))
  const quiet = signers.open({ rpId: RP, user: USER, passkey, ask: false })
  assert.deepEqual(await signers.passkeySign(quiet.id, data), { error: 'passkey_needed' })
  assert.deepEqual(asked, [])
  device.passkeyGet = async () => { throw new Error('ASAuthorizationError 1001: canceled') }
  const closed = signers.open({ rpId: RP, user: USER, passkey, ask: true })
  assert.deepEqual(await signers.passkeySign(closed.id, data), { error: 'declined' })
  assert.equal(closed.signed.refused, 'declined')
})

test('a user name past ASCII is compared as UTF-8', () => {
  const line = `ecdsa-sha2-nistp256 ${toB64(random(20))}`
  const [kind, blob] = line.split(' ')
  const user = new TextEncoder().encode('zoë')
  const data = Uint8Array.from([...strings(random(32)), 50, ...strings(user, ascii('ssh-connection'), ascii('publickey')), 1, ...strings(ascii(kind), fromB64(blob))])
  assert.ok(isLogin(data, 'zoë', line))
  assert.ok(!isLogin(data, 'zoe', line))
})

// ---- The phone, and a stand-in for the page ------------------------------------

/// The dial under way has ended, however it did: the source says so before anything else can start one.
const dialed = source => until('the dial\'s end', () => source.status.state !== 'dialing')

/// The app's native half for one runner. `page` plays the hidden component: `login(remote, args)` is its `linkLogin`.
async function setup({ platform = 'ios', pins, listing = {}, login, takesSessionKeys = true, takesNoticeKeys = true } = {}) {
  const own = await owned(platform)
  const store = new Map()
  const kept = { get: key => store.get(key) || null, set: (key, value) => void store.set(key, value), remove: key => void store.delete(key) }
  const relayed = []
  const relayPins = pins ? await pins(own) : [await own.vouch(HOST_KEY, 1000)]
  const TOKEN = 'the-relay-token'
  const call = async (route, body) => {
    relayed.push({ route, body, authorization: TOKEN })
    if (route === 'web/pins') return { status: 200, body: { pins: relayPins } }
    if (route === 'directory/me') return { status: 200, body: { teams: [{ id: 't', role: 'admin' }], devices: [{ id: 'd1', state: 'trusted', keyAFingerprint: fingerprintOf(own.passkey.line) }] } }
    if (route === 'directory/teams/runners') return { status: 200, body: { runners: [{ id: 'dir-1', name: 'studio', access: [{ user: ACCOUNT.id }], ...listing }] } }
    return { status: 200, body: { route } }
  }
  const clock = { now: Date.now() }
  const newPhone = (account = ACCOUNT) => new Phone({ kept, device: own.device, call, random, now: () => clock.now, rpId: RP, origins: own.origins }, account)
  const phone = newPhone()
  await phone.usePasskey()
  own.asked.length = 0

  /// Every message this side sent the page.
  const told = []
  let link = 0
  const enrolled = []
  /// The runner's side of a login: which keys its file holds.
  const admits = { session: null, passkey: true }
  const signIn = async (remote, args) => {
    // Every key of a connection signs the one name, as sshd holds it to.
    const user = args.enrolls ? loginName(args.user, args.enrolls) : args.user
    if (args.sessionLine) {
      // sshd asks for a signature only for a key it has.
      if (admits.session === args.sessionLine) {
        const signed = await remote.sessionSign(args.login, toB64(loginFor(args.sessionLine, user)))
        told.push(JSON.stringify(signed))
        if (signed.signature) return
      }
    }
    const signed = await remote.passkeySign(args.login, toB64(loginFor(args.keyA, user)))
    told.push(JSON.stringify(signed))
    if (signed.error) throw new Error(signed.error === 'declined' ? 'passkey_declined' : 'handshake_failed')
    if (!admits.passkey) throw new Error('key_rejected')
  }
  const page = {
    calls: [],
    async call(name, arg) {
      told.push(arg)
      const args = JSON.parse(arg)
      page.calls.push([name, args])
      if (name === 'tunnelOpen') { page.signaled = await deps.remote.relay('rtc/open', JSON.stringify(args) && args); return JSON.stringify({ conn: ++link }) }
      if (name === 'linkLogin') {
        await (login ?? signIn)(deps.remote, args, signIn)
        return JSON.stringify({ link: ++link, workspaces: [{ id: 'w1' }], limits: LIMITS, takesSessionKeys, takesNoticeKeys })
      }
      if (name === 'linkEnroll') {
        admits.session = args.line
        enrolled.push(args)
        return JSON.stringify({ fingerprint: fingerprintOf(args.line), expiresAt: clock.now + 7 * 86_400_000 })
      }
      return 'null'
    },
    of: name => page.calls.filter(([call]) => call === name).map(([, args]) => args),
  }
  const memory = new Map()
  const deps = { core: page, phone, device: own.device, call, rpId: RP, label: 'Test phone', memory: { get: k => memory.get(k) ?? null, set: (k, v) => memory.set(k, v), remove: k => memory.delete(k) } }
  deps.remote = remoteRunner('r1', deps)
  /// The `n`th session key, enrolled and kept: that goes on after the dial that signed in has answered.
  const keyKept = n => until(`session key ${n}`, () => enrolled.length === n && phone.session('r1')?.line === enrolled[n - 1].line)
  return { ...own, phone, newPhone, page, deps, remote: deps.remote, relayed, relayPins, told, admits, enrolled, clock, store, keyKept, TOKEN }
}

for (const platform of PLATFORMS) {
  test(`${platform}: one touch gives the pins, one signs in and enrolls the session key, and then none`, async () => {
    const { remote, page, asked, enrolled, phone, keyKept, passkey } = await setup({ platform })
    assert.deepEqual(phone.runners, [{ id: 'r1', label: 'studio', user: USER, host_key: HOST_KEY }])
    assert.equal(phone.passkey.line.split(' ')[1], passkey.line.split(' ')[1])
    assert.deepEqual(await remote.dial(true), { link: 2, workspaces: [{ id: 'w1' }], limits: LIMITS })
    await keyKept(1)
    assert.deepEqual(asked.map(([kind]) => kind), ['passkey'])
    assert.equal(enrolled.length, 1)
    assert.equal(enrolled[0].hostKey, HOST_KEY)
    assert.equal(phone.session('r1').line, enrolled[0].line)
    asked.length = 0
    // A dial has asked for its next key by the time it answers, so there is nothing to wait for after these.
    await remote.dial(false)
    await remote.dial(false)
    assert.deepEqual(asked.map(([kind]) => kind), ['session', 'session'], 'reconnects sign with the session key alone')
    assert.equal(enrolled.length, 1)
    assert.deepEqual(page.of('linkLogin').map(l => l.sessionLine !== undefined), [false, true, true])
  })
}

test('C-2: every login is handed the pin this phone holds, whatever the directory says, and a runner without one is never dialed', async () => {
  const { remote, page, relayed, phone, device, deps, store } = await setup({ listing: { host_key: 'SHA256:relays', hostKey: 'SHA256:relays', hostKeys: ['SHA256:relays'] } })
  await remote.dial(true)
  await remote.dial(false)
  assert.deepEqual(page.of('linkLogin').map(l => l.hostKey), [HOST_KEY, HOST_KEY])
  assert.ok(!store.get('fc.phone').includes('relays'))
  // One with an empty pin, and one the passkey never vouched for.
  const held = JSON.parse(store.get('fc.phone'))
  held.runners.push({ id: 'r2', label: 'bare', user: USER, host_key: '', token: '', why: '' })
  store.set('fc.phone', JSON.stringify(held))
  const again = new Phone({ ...phone.deps }, ACCOUNT)
  relayed.length = 0
  page.calls.length = 0
  for (const id of ['r2', 'r3']) await assert.rejects(remoteRunner(id, { ...deps, phone: again }).dial(true), /no_pin/)
  assert.deepEqual([relayed, page.calls], [[], []], 'nothing was sent anywhere')
  assert.ok(device)
})

test('C-2: a pin the passkey didn\'t sign is refused, and an older one can\'t come back', async () => {
  const forged = async ({ vouch }) => { const s = await vouch(HOST_KEY, 1000); return [{ ...s, statement: s.statement.replace(HOST_KEY, `SHA256:${'x'.repeat(43)}`) }] }
  await assert.rejects(setup({ pins: forged }), /unverified/)
  const { vouch, relayPins, phone, newPhone, store, asked } = await setup()
  const NEW = `SHA256:${'n'.repeat(43)}`
  relayPins.unshift(await vouch(NEW, 2000), await vouch(HOST_KEY, 1500, { id: 'r2', label: 'build-box' }))
  await phone.refresh()
  assert.deepEqual(phone.runners.map(r => [r.id, r.host_key]), [['r1', NEW], ['r2', HOST_KEY]])
  assert.equal(asked.length, 0, 'read again with no touch')
  // The relay goes back to the statement from before the key was changed: on this phone, and after signing out and in.
  relayPins.splice(0, relayPins.length, await vouch(HOST_KEY, 1000))
  await phone.refresh()
  assert.equal(phone.runner('r1').host_key, NEW)
  phone.forget()
  const after = newPhone()
  await after.usePasskey()
  assert.equal(after.runner('r1'), null, 'left out, not trusted')
  assert.ok(store.get('fc.pin-floor').includes(NEW))
})

test('ov-2156: a retired host key stays retired on a phone that never held it, and leaves one that did', async () => {
  const NEW = `SHA256:${'n'.repeat(43)}`
  // Signed by the browser that changed r1's key: r2 alone is pinned in it, and r1's old key is named.
  const rotation = vouch => vouch(NEW, 2000, { id: 'r2', label: 'build-box' }, { [HOST_KEY]: 2000 })
  const fresh = await setup({ pins: async ({ vouch }) => [await rotation(vouch), await vouch(HOST_KEY, 1000)] })
  assert.deepEqual(fresh.phone.runners.map(r => r.id), ['r2'])
  const { vouch, relayPins, phone, newPhone } = await setup()
  relayPins.unshift(await rotation(vouch))
  await phone.refresh()
  assert.deepEqual(phone.runners.map(r => r.id), ['r2'])
  // The relay withholds the rotation: the phone remembers it, through starting again too.
  relayPins.splice(0, relayPins.length, await vouch(HOST_KEY, 1000))
  await phone.refresh()
  await newPhone().refresh()
  assert.deepEqual(newPhone().runners.map(r => r.id), ['r2'])
  // Find Runners Again, and Sign Out then Use Your Passkey, with only the old statement served.
  for (const signOut of [false, true]) {
    const again = newPhone()
    if (signOut) again.forget()
    await again.usePasskey()
    assert.equal(again.runner('r1'), null)
    assert.equal(newPhone().runner('r1'), null)
  }
  // And it is still known: a restore from the old statement is refused once more.
  await newPhone().usePasskey()
  assert.equal(newPhone().runner('r1'), null)
  // A pin made since is the runner's own, and is taken.
  relayPins.unshift(await vouch(HOST_KEY, 3000))
  await newPhone().usePasskey()
  assert.equal(newPhone().runner('r1').host_key, HOST_KEY)
})

test('another account\'s passkey, no saved statement and an unreachable relay each have their word', async () => {
  await assert.rejects(setup({ pins: async () => [] }), /not_found/)
  const { phone } = await setup()
  const other = new Phone(phone.deps, { id: 'u2', email: '' })
  await assert.rejects(other.usePasskey(), /other_account|unverified/)
  const down = new Phone({ ...phone.deps, call: async () => ({ status: 0, body: null }) }, ACCOUNT)
  await assert.rejects(down.usePasskey(), /unreachable/)
})

test('C-3: an Android app\'s signature counts only for a certificate in proto/android-apps.json', async () => {
  const { device, passkey, vouch } = await owned('android')
  const list = JSON.parse(readFileSync(new URL('../../../proto/android-apps.json', import.meta.url), 'utf8'))
  assert.deepEqual(passkeyOrigins(RP), passkeyOrigins(RP, list), 'the list read is the repo\'s own')
  const challenge = random(32)
  const signed = await passkeyAssert(device, RP, passkey.id)(challenge)
  const other = CERT.replace(/^../, 'FF')
  const one = (print, host = RP) => ({ hosts: { [host]: [{ package: 'dev.farcooler.spike', sha256_cert_fingerprints: [print] }] } })
  const takes = origins => verifyAssertion(passkey.spki, RP, challenge, signed, origins)
  assert.equal(await takes(passkeyOrigins(RP, LISTED)), true)
  assert.equal(await takes(undefined), false, 'the shipped list doesn\'t name the test\'s certificate')
  assert.equal(await takes(passkeyOrigins(RP, one(other))), false, 'another certificate')
  assert.equal(await takes(passkeyOrigins(RP, one(CERT, 'app.farcooler.com'))), false, 'listed for the other host')
  for (const bad of [one(CERT.toLowerCase()), one(''), { hosts: { ...LISTED.hosts, other: [{ package: 'x', sha256_cert_fingerprints: [CERT] }] } }]) {
    assert.deepEqual(passkeyOrigins(RP, bad), [`https://${RP}`], 'a malformed list admits the page alone')
  }
  // A pin statement signed in the Android app goes by the same list.
  const record = await vouch(HOST_KEY, 1)
  const expect = { account: ACCOUNT.id, credential: toB64url(passkey.id), spki: passkey.spki, rpId: RP }
  assert.equal(await checkRecord(record, expect), null)
  assert.ok(await checkRecord(record, { ...expect, origins: passkeyOrigins(RP, LISTED) }))
  await assert.rejects(new Phone({ kept: { get: () => null, set() {}, remove() {} }, device, call: async () => ({ status: 200, body: { pins: [record] } }), random, now: Date.now, rpId: RP }, ACCOUNT).usePasskey(), /unverified/)
})

test('C-4: the page signals for the runner being dialed and no more, and is never told the token', async () => {
  const { remote, page, relayed, told, TOKEN, keyKept } = await setup()
  const mine = { runner: 'dir-1', device: 'd1' }
  assert.equal((await remote.relay('rtc/open', mine)).status, 403, 'before a dial')
  await remote.dial(true)
  await keyKept(1)
  assert.equal(page.signaled.status, 200)
  relayed.length = 0
  for (const route of ['rtc/open', 'rtc/send', 'rtc/poll']) assert.deepEqual(await remote.relay(route, mine), { status: 200, body: { route } })
  assert.equal((await remote.relay('rtc/poll', { runner: 'dir-1', session: 's' })).status, 200)
  assert.equal(relayed.length, 4)
  const refused = [
    ['directory/me', mine], ['web/pins', mine], ['web/pins/save', mine], ['auth/refresh', mine], ['auth/logout', mine], ['rtc/runner', mine], ['rtc/open/../../directory/me', mine],
    ['rtc/open', { ...mine, runner: 'dir-2' }], ['rtc/open', { ...mine, device: 'd2' }], ['rtc/send', { runner: 'dir-1' }], ['rtc/poll', {}], ['rtc/open', null],
  ]
  for (const [route, body] of refused) assert.deepEqual(await remote.relay(route, body), { status: 403, body: null }, `${route} ${JSON.stringify(body)}`)
  assert.equal(relayed.length, 4, 'none of those reached the relay')
  assert.ok(told.length > 3 && !told.some(text => text?.includes(TOKEN)))
})

test('C-4: only the native side names the relay\'s tokens; no DOM component\'s source reaches them', () => {
  const core = readFileSync(new URL('../src/dom/GlacierCore.tsx', import.meta.url), 'utf8')
  assert.ok(!/account\/|authorization|Bearer|\bfetch\(/.test(core.replace(/^\s*\/\/.*$/gm, '')))
  const provider = readFileSync(new URL('../src/core/CoreProvider.tsx', import.meta.url), 'utf8')
  assert.ok(!/account\//.test(provider))
})

test('C-6: one key per runner; the runner\'s refusal deletes it, and by itself the phone then waits', async () => {
  const { remote, phone, admits, device, asked, enrolled, keyKept, relayed } = await setup()
  await remote.dial(true)
  await keyKept(1)
  const first = phone.session('r1')
  assert.notEqual(phone.aliasOf('r1'), phone.aliasOf('r2'))
  assert.notEqual(phone.aliasOf('r1'), new Phone({ ...phone.deps, kept: { get: () => null, set() {}, remove() {} } }, { id: 'u2', email: '' }).aliasOf('r1'))
  assert.ok(device.keys.has(first.alias))
  // Revoked at the runner: sshd passes over the key without asking for its signature.
  admits.session = null
  asked.length = 0
  await assert.rejects(remote.dial(false), /passkey_needed/)
  assert.deepEqual(asked, [], 'no sheet by itself')
  assert.equal(phone.session('r1'), null)
  assert.ok(!device.keys.has(first.alias), 'the key itself is gone')
  // With no key at all, nothing is even dialed: only the directory is asked whether the runner is still the account's.
  relayed.length = 0
  await assert.rejects(remote.dial(false), /passkey_needed/)
  assert.deepEqual(relayed.map(each => each.route), ['directory/me', 'directory/teams/runners'])
  // One verified touch: the next key takes its place.
  await remote.dial(true)
  await keyKept(2)
  assert.deepEqual(asked.map(([kind, o]) => [kind, o.userVerification]), [['passkey', 'required']])
  assert.equal(enrolled.length, 2)
  assert.notEqual(phone.session('r1').line, first.line)
})

test('C-6: an ended key is deleted and costs one touch, and the runner is told which it replaces', async () => {
  const { remote, phone, clock, device, admits, asked, keyKept, enrolled } = await setup()
  await remote.dial(true)
  await keyKept(1)
  const { alias, fingerprint } = phone.session('r1')
  clock.now += 8 * 86_400_000
  asked.length = 0
  await assert.rejects(remote.dial(false), /passkey_needed/)
  assert.ok(!device.keys.has(alias))
  await remote.dial(true)
  await keyKept(2)
  assert.equal(asked.length, 1)
  assert.notEqual(phone.session('r1').fingerprint, fingerprint)
  // Refused at the runner while the person is there: the passkey signs in at once, and the refused key's place is named.
  const second = phone.session('r1').fingerprint
  admits.session = null
  await remote.dial(true)
  await keyKept(3)
  assert.equal(enrolled[2].replaces, second)
})

test('C-6: signing out deletes every session key, and one being enrolled as it happens', async () => {
  const { remote, phone, device, store, keyKept, page, newPhone } = await setup()
  await remote.dial(true)
  await keyKept(1)
  assert.equal(device.keys.size, 1)
  phone.forget()
  assert.equal(device.keys.size, 0)
  assert.deepEqual([phone.runners, phone.passkey, phone.session('r1')], [[], null, null])
  assert.ok(!store.get('fc.phone') && !store.get('fc.sessions') && !store.get('fc.runner'))
  await assert.rejects(remote.dial(true), /no_pin/)
  // Again, signing out while the runner is still enrolling.
  const late = newPhone()
  await late.usePasskey()
  let release
  let enrolling
  const { call } = page
  const held = async (name, arg) => { await new Promise(done => { release = done }); return call(name, arg) }
  const deps = { core: { call: (name, arg) => name === 'linkEnroll' ? (enrolling = held(name, arg)) : call(name, arg) }, phone: late, device, rpId: RP, label: 'x', memory: { get: () => null, set() {}, remove() {} }, call: phone.deps.call }
  const second = remoteRunner('r1', deps)
  // The page's half asks whichever is dialing.
  const pageDeps = remote
  Object.assign(pageDeps, { relay: second.relay, passkeySign: second.passkeySign, sessionSign: second.sessionSign })
  await second.dial(true)
  await until('the enrollment', () => release)
  assert.equal(device.keys.size, 1)
  assert.equal(device.notices.size, 1)
  late.forget()
  release()
  // The runner's answer, then everything the app does with it, none of which waits for anything.
  await enrolling
  await new Promise(done => setImmediate(done))
  assert.equal(device.keys.size, 0)
  assert.equal(device.notices.size, 0)
  assert.ok(!store.get('fc.sessions'))
})

test('an iPhone enrolls a notice key beside each session key, and it goes when that key does (ov-2075)', async () => {
  const { remote, phone, admits, device, keyKept, enrolled, clock, newPhone } = await setup()
  let changes = 0
  phone.onChange(() => { changes += 1 })
  await remote.dial(true)
  await keyKept(1)
  const first = phone.session('r1').fingerprint
  assert.deepEqual(phone.noticeKeys, [first])
  assert.ok(changes > 0, 'the relay is told of the new key')
  // The point the runner seals to is this key's, uncompressed, and it is kept under the runner this phone knows.
  const held = device.notices.get(first)
  assert.equal(held.runner, 'r1')
  assert.equal(enrolled[0].notifyKey, createPublicKey(held.privateKey).export({ format: 'der', type: 'spki' }).subarray(26).toString('base64url'))
  // Refused at the runner: both go, and the next pair takes their place.
  admits.session = null
  await remote.dial(true)
  await keyKept(2)
  const second = phone.session('r1').fingerprint
  assert.notEqual(second, first)
  assert.deepEqual([[...device.notices.keys()], phone.noticeKeys], [[second], [second]])
  // Ended.
  clock.now += 8 * 86_400_000
  assert.deepEqual(phone.noticeKeys, [])
  assert.equal(phone.session('r1'), null)
  assert.equal(device.notices.size, 0)
  // Another account here keeps none of the last one's.
  await remote.dial(true)
  await keyKept(3)
  assert.equal(device.notices.size, 1)
  newPhone({ id: 'u2', email: '' })
  assert.equal(device.notices.size, 0)
})

test('a key that ended goes as the app starts, though its runner is never dialed again (ov-2075)', async () => {
  const { remote, device, keyKept, clock, newPhone } = await setup()
  await remote.dial(true)
  await keyKept(1)
  newPhone()
  assert.deepEqual([device.keys.size, device.notices.size], [1, 1])
  clock.now += 8 * 86_400_000
  newPhone()
  assert.deepEqual([device.keys.size, device.notices.size], [0, 0])
})

test('a phone that can make no notice key still signs in, and one the runner didn\'t enroll is deleted', async () => {
  const none = await setup()
  none.device.makeNoticeKey = () => { throw new Error('No notice key') }
  await none.remote.dial(true)
  await none.keyKept(1)
  assert.equal(none.enrolled[0].notifyKey, '')
  assert.deepEqual(none.phone.noticeKeys, [])
  const refused = await setup()
  const { call } = refused.page
  let asked
  refused.page.call = async (name, arg) => {
    if (name !== 'linkEnroll') return await call(name, arg)
    asked = refused.device.notices.size
    throw new Error('refused')
  }
  await refused.remote.dial(true)
  await until('the refusal', () => asked === 1 && refused.device.notices.size === 0)
  assert.equal(refused.phone.session('r1'), null)
})

test('another account signing in here deletes the last one\'s keys', async () => {
  const { remote, device, keyKept, newPhone } = await setup()
  await remote.dial(true)
  await keyKept(1)
  assert.equal(device.keys.size, 1)
  newPhone()
  assert.equal(device.keys.size, 1, 'the same account keeps them')
  newPhone({ id: 'u2', email: '' })
  assert.equal(device.keys.size, 0)
})

test('a locked phone\'s key is kept and tried again; a key the store lost is not offered', async () => {
  const { remote, phone, device, keyKept } = await setup()
  await remote.dial(true)
  await keyKept(1)
  const { signBytes, sessionKey: read } = device
  device.signBytes = () => { throw new Error('locked') }
  await assert.rejects(remote.dial(false), /key_locked/)
  device.sessionKey = () => { throw new Error('locked') }
  await assert.rejects(remote.dial(false), /key_locked/)
  Object.assign(device, { signBytes, sessionKey: read })
  assert.ok(phone.session('r1'), 'still this phone\'s')
  await remote.dial(false)
  // The app put back from a backup: the notes are here and the key isn't.
  device.keys.clear()
  await assert.rejects(remote.dial(false), /passkey_needed/)
  assert.equal(phone.session('r1'), null)
})

test('android: a reconnect with the screen locked waits, with no prompt, and goes through once it is unlocked', async () => {
  const { deps, remote, phone, device, asked, keyKept, page } = await setup({ platform: 'android' })
  await remote.dial(true)
  await keyKept(1)
  const { line } = phone.session('r1')
  asked.length = 0
  device.keystore.locked = true
  const due = []
  const host = { at: null, remote: null, wires: { closeAll() {} }, events: new Set() }
  const source = remoteSource('r1', false, { ...deps, host, after: (run, ms) => { due.push({ run, ms }); return () => {} } })
  deps.remote = host.remote
  for (let i = 0; i < 3; i++) {
    await dialed(source)
    assert.deepEqual([source.status.state, source.status.why, due.length], ['lost', 'key_locked', 1])
    due.shift().run()
  }
  await dialed(source)
  assert.ok(!asked.some(([kind]) => kind === 'passkey'), 'no sheet over a locked screen')
  assert.equal(phone.session('r1').line, line, 'the key is kept')
  device.keystore.locked = false
  due.shift().run()
  await dialed(source)
  assert.equal(source.status.state, 'live')
  assert.equal(page.of('linkEnroll').length, 1, 'on the same key')
  source.dispose()
  // Unlocked in a way the key doesn't count (a face, before Android 15): a press gets in with the passkey.
  device.keystore.locked = true
  deps.remote = remote
  await remote.dial(true)
  assert.equal(asked.filter(([kind]) => kind === 'passkey').length, 1)
})

test('android: a phone with only a software key enrolls none, says so, and signs in with the passkey each time', async () => {
  const { deps, remote, phone, newPhone, device, asked, enrolled, page, store, keyKept } = await setup({ platform: 'android' })
  const logged = []
  deps.log = (what, detail) => logged.push([what, detail])
  device.keystore.software = true
  for (let i = 1; i <= 2; i++) {
    await remote.dial(true)
    await until('the refused key', () => logged.filter(([what]) => what === 'runner: session key').length === i)
    assert.deepEqual(asked.map(([kind, o]) => [kind, o.userVerification]), Array(i).fill(['passkey', 'required']))
    await assert.rejects(remote.dial(false), /no_secure_key/)
  }
  assert.deepEqual([enrolled.length, page.of('linkEnroll').length, device.keys.size, phone.session('r1')], [0, 0, 0, null])
  assert.equal(newPhone().keyless, true, 'the next start says why too')
  // It stops for the person, and doesn't dial again by itself.
  const host = { at: null, remote: null, wires: { closeAll() {} }, events: new Set() }
  const source = remoteSource('r1', false, { ...deps, host, after: () => assert.fail('dialed again') })
  await dialed(source)
  assert.deepEqual(source.status, { state: 'stopped', why: 'no_secure_key' })
  source.dispose()
  deps.remote = remote
  // Once the phone has the hardware, it is a phone like any other.
  device.keystore.software = false
  await remote.dial(true)
  await keyKept(1)
  assert.equal(phone.keyless, false)
  // A key enrolled before this rule: refused at the next reconnect, not taken for a locked phone.
  device.keystore.software = true
  await assert.rejects(remote.dial(false), /no_secure_key/)
  assert.deepEqual([phone.session('r1'), device.keys.size], [null, 0])
  phone.forget()
  assert.ok(!store.get('fc.keyless'))
})

test('a key whose logins the runner keeps ending is left out, so the passkey gets in', async () => {
  let ends = false
  const { remote, page, keyKept } = await setup({ login: async (remote, args, signIn) => { await signIn(remote, args); if (ends) throw new Error('closed') } })
  await remote.dial(true)
  await keyKept(1)
  ends = true
  for (let i = 0; i < 2; i++) await assert.rejects(remote.dial(false), /closed/)
  await assert.rejects(remote.dial(false), /passkey_needed/)
  ends = false
  await remote.dial(true)
  assert.equal(page.of('linkLogin').at(-1).sessionLine, undefined)
})

test('the workspace is remembered for each runner, for one account, until it signs out (ov-2113)', async () => {
  const { phone, newPhone, store } = await setup()
  phone.keepSpace('r1', 'w2')
  phone.keepSpace('r2', 'w7')
  assert.deepEqual(['r1', 'r2', 'r3', 'toString'].map(id => newPhone().space(id)), ['w2', 'w7', null, null])
  assert.equal(newPhone({ id: 'u2', email: '' }).space('r1'), null)
  store.set('fc.spaces', 'not json')
  assert.equal(phone.space('r1'), null)
  phone.keepSpace('r1', 'w2')
  phone.forget()
  assert.ok(!store.get('fc.spaces'))
  const locked = newPhone()
  locked.deps.kept.set = () => { throw new Error('locked') }
  locked.keepSpace('r1', 'w3')
  assert.equal(locked.space('r1'), null)
})

test('a chosen workspace is the phone\'s for that runner, through the app starting again (ov-2113)', async () => {
  const { deps, keyKept, phone, page, newPhone } = await setup()
  const { call } = page
  page.call = async (name, arg) => { const out = await call(name, arg); return name === 'linkLogin' ? JSON.stringify({ ...JSON.parse(out), workspaces: [{ id: 'w1' }, { id: 'w2' }] }) : out }
  const start = async (from, ask) => {
    const host = { at: null, remote: null, wires: { closeAll() {} }, events: new Set() }
    const source = remoteSource('r1', ask, { ...deps, phone: from, host, after: () => () => {} })
    deps.remote = host.remote
    await dialed(source)
    return source
  }
  const source = await start(phone, true)
  assert.deepEqual([source.workspace, source.workspaces.map(w => w.id)], ['w1', ['w1', 'w2']])
  await keyKept(1)
  source.show('w2')
  assert.equal(source.workspace, 'w2')
  source.dispose()
  const again = await start(newPhone(), false)
  assert.deepEqual([again.status.state, again.workspace], ['live', 'w2'])
  again.dispose()
})

test('the source stops for the person instead of dialing again, and a press tries once with the passkey', async () => {
  const { deps, keyKept, asked, admits, page } = await setup()
  const due = []
  const host = { at: null, remote: null, wires: { closeAll() {} }, events: new Set() }
  const after = (run, ms) => { due.push({ run, ms }); return () => {} }
  const source = remoteSource('r1', false, { ...deps, host, after })
  deps.remote = host.remote
  await dialed(source)
  assert.deepEqual(source.status, { state: 'stopped', why: 'passkey_needed' })
  assert.equal(due.length, 0)
  assert.equal(source.workspace, null)
  // A ticket's embedded pages ask the session this side holds, through each loss (ov-2072).
  const pages = bridgedPages({ call: async (name, arg) => JSON.stringify({ out: [name, JSON.parse(arg)] }), events: new Set(), link: () => source.link, onLink: source.onStatus, closed: 'Gone.' })
  const asks = () => pages.ask('pageTerminals', { terminal: 'a' })
  assert.deepEqual(await asks(), { said: 'Gone.' })
  source.again()
  await dialed(source)
  assert.equal(source.status.state, 'live')
  assert.equal(source.address, 'studio')
  assert.equal(asked.length, 1)
  await keyKept(1)
  // Lost: dialed again by itself, on the session key.
  const link = page.calls.filter(([name]) => name === 'linkEnroll').at(-1)[1].link
  assert.deepEqual(await asks(), { out: ['pageTerminals', { terminal: 'a', link }] })
  for (const hear of host.events) hear(link, '{"kind":"lost"}')
  assert.equal(source.status.state, 'lost')
  assert.equal(source.workspace, 'w1', 'the Board and the pane stay on the runner\'s workspace')
  assert.deepEqual(await asks(), { said: 'Gone.' })
  due.shift().run()
  await dialed(source)
  assert.equal(source.status.state, 'live')
  assert.deepEqual(asked.map(([kind]) => kind), ['passkey', 'session'])
  assert.notEqual(source.link, link)
  assert.deepEqual(await asks(), { out: ['pageTerminals', { terminal: 'a', link: source.link }] })
  admits.session = null
  source.dispose()
  assert.equal(host.remote, null)
})

test('a first connection that fails before the passkey is asked keeps its reason on screen, and only a press tries again', async () => {
  for (const why of ['runner_offline', 'no_path', 'no_relay', 'busy', 'no_answer', 'signaling']) {
    const { deps, keyKept, asked, page, phone } = await setup()
    const due = []
    const host = { at: null, remote: null, wires: { closeAll() {} }, events: new Set() }
    let fails = true
    const core = { call: async (name, arg) => { if (fails && name === 'tunnelOpen') throw new Error(why); return page.call(name, arg) } }
    const source = remoteSource('r1', true, { ...deps, core, host, after: (run, ms) => { due.push({ run, ms }); return () => {} } })
    deps.remote = host.remote
    await dialed(source)
    assert.deepEqual(source.status, { state: 'stopped', why })
    // Whatever was left to run by itself, a second later or more: nothing may change the reason or prompt.
    while (due.length) due.shift().run()
    await dialed(source)
    assert.deepEqual(source.status, { state: 'stopped', why })
    assert.deepEqual(asked, [])
    source.again()
    await dialed(source)
    assert.deepEqual(source.status, { state: 'stopped', why }, 'pressed while it still fails')
    fails = false
    source.again()
    await dialed(source)
    assert.equal(source.status.state, 'live')
    assert.deepEqual(asked.map(([kind]) => kind), ['passkey'])
    // With a session key it is dialed again by itself, still saying why, and never prompts.
    await keyKept(1)
    fails = true
    const link = page.of('linkEnroll').at(-1).link
    for (const hear of host.events) hear(link, '{"kind":"lost"}')
    due.shift().run()
    await dialed(source)
    assert.deepEqual([source.status.state, source.status.why, due.length], ['lost', why, 1])
    fails = false
    due.shift().run()
    await dialed(source)
    assert.equal(source.status.state, 'live')
    assert.deepEqual(asked.map(([kind]) => kind), ['passkey', 'session'])
    source.dispose()
  }
})

// ---- The crypto Hermes lacks ----------------------------------------------------

test('the app\'s WebCrypto answers as a real one for what the pin checks ask, and refuses the rest', async () => {
  const mine = pinCrypto(random)
  const data = random(100)
  assert.deepEqual(new Uint8Array(await mine.subtle.digest('SHA-256', data)), new Uint8Array(await crypto.subtle.digest('SHA-256', data)))
  assert.deepEqual(new Uint8Array(await mine.subtle.digest('SHA-256', data.subarray(3, 9))), new Uint8Array(await crypto.subtle.digest('SHA-256', data.subarray(3, 9))))
  const alg = { name: 'ECDSA', namedCurve: 'P-256' }
  const by = { name: 'ECDSA', hash: 'SHA-256' }
  const pair = await crypto.subtle.generateKey(alg, true, ['sign', 'verify'])
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))
  const key = await mine.subtle.importKey('spki', spki, alg, false, ['verify'])
  // Enough that both halves of the s range come up: a passkey signs with either.
  for (let i = 0; i < 12; i++) {
    const signature = new Uint8Array(await crypto.subtle.sign(by, pair.privateKey, data))
    assert.equal(await mine.subtle.verify(by, key, signature, data), true)
    assert.equal(await mine.subtle.verify(by, key, signature, data.slice(1)), false)
    signature[i] ^= 1
    assert.equal(await mine.subtle.verify(by, key, signature, data), false)
  }
  assert.equal(await mine.subtle.verify(by, key, new Uint8Array(64), data), false)
  const off = spki.slice()
  off[90] ^= 1
  await assert.rejects(mine.subtle.importKey('spki', off, alg, false, ['verify']))
  await assert.rejects(mine.subtle.digest('SHA-1', data))
  await assert.rejects(mine.subtle.importKey('raw', spki, alg, false, ['verify']))
  assert.throws(() => pinCrypto(() => new Uint8Array(1)).getRandomValues(new Uint8Array(32)), /randomness/)
  // Installed only where there is none.
  const bare = {}
  installPinCrypto(random, bare)
  assert.equal(typeof bare.crypto.subtle.verify, 'function')
  const real = { crypto: { subtle: {} } }
  installPinCrypto(random, real)
  assert.deepEqual(real, { crypto: { subtle: {} } })
})

test('a fingerprint is ssh-keygen\'s', async () => {
  const { passkey } = await owned('ios')
  assert.match(fingerprintOf(passkey.line), /^SHA256:[A-Za-z0-9+/]{43}$/)
  assert.equal(fingerprintOf('nonsense'), '')
})

test('ov-2207: a runner the account no longer lists is told of, and one that is only away is not', async () => {
  for (const [listing, directoryDown, gone] of [[{ name: 'another' }, false, 1], [{}, false, 0], [{ name: 'another' }, true, 0]]) {
    let refused = 0
    const { deps } = await setup({ listing, login: () => Promise.reject(new Error('no_answer')) })
    deps.refused = () => refused++
    if (directoryDown) {
      const { call } = deps
      deps.call = async (route, body) => route.startsWith('directory/') ? { status: 500, body: null } : call(route, body)
    }
    await assert.rejects(remoteRunner('r1', deps).dial(true))
    assert.equal(refused, gone, JSON.stringify([listing, directoryDown]))
  }
})

test('ov-2207: with no session key to dial with, a removed runner is still told of, and nothing is signaled', async () => {
  for (const ended of [false, true]) {
    for (const [listing, directoryDown, gone] of [[{ name: 'another' }, false, 1], [{}, false, 0], [{ name: 'another' }, true, 0]]) {
      const { deps, phone, clock, asked, page, relayed, keyKept } = await setup({ listing })
      if (ended) {
        await deps.remote.dial(true)
        await keyKept(1)
        clock.now += 8 * 86_400_000
      }
      assert.equal(phone.session('r1'), null)
      let refused = 0
      deps.refused = () => refused++
      if (directoryDown) {
        const { call } = deps
        deps.call = async (route, body) => route.startsWith('directory/') ? { status: 500, body: null } : call(route, body)
      }
      asked.length = 0
      relayed.length = 0
      page.calls.length = 0
      await assert.rejects(remoteRunner('r1', deps).dial(false), /passkey_needed/)
      const said = JSON.stringify([ended, listing, directoryDown])
      assert.equal(refused, gone, said)
      assert.deepEqual([asked, page.calls, relayed.filter(each => each.route.startsWith('rtc/'))], [[], [], []], said)
    }
  }
})
