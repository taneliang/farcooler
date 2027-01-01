// The iPhone app's notifications (ov-2075): what each one means to the app,
// when it comes down, where a tap goes, and what the relay is told. iOS and
// Apple are stand-ins. What the extension writes is notice-swift.test.mjs's.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CANARY } from '../src/account/channel.ts'
import { Relay } from '../src/account/relay.ts'
import { PushRegistration } from '../src/notices/register.ts'
import { goes, handled, needsHeard, needsRead, noticeOf, read, withdraw } from '../src/notices/shown.ts'

const item = (id, more = {}) => ({ id, ...more })
const notice = (kind, items, more = {}) => ({ kind, runner: 'r1', count: items.length, items, ...more })
const DECISION = item('decision:t1', { ticket: 't1', workspace: 'w1' })
const ASK = item('blocked:p1', { terminal: 'p1' })

test('only what the extension writes is a notice', () => {
  const good = notice('needs', [DECISION, ASK])
  assert.deepEqual(noticeOf(structuredClone(good)), good)
  // An item with no id names nothing; the rest still do.
  assert.deepEqual(noticeOf({ ...good, items: [DECISION, { line: 'x' }, null] }).items, [DECISION])
  for (const bad of [null, undefined, 'needs', {}, { ...good, kind: 'other' }, { ...good, kind: 'toString' }, { ...good, runner: '' }, { ...good, runner: 1 }, { ...good, count: '2' }, { ...good, items: {} }, { ...good, items: [] }, { ...good, items: [{}] }]) {
    assert.equal(noticeOf(bad), null, JSON.stringify(bad))
  }
})

test('what needs you is handled once its runner\'s list holds none of its items', () => {
  const both = notice('needs', [DECISION, ASK])
  assert.equal(handled(both, 'r1', new Set([DECISION.id])), false)
  assert.equal(handled(both, 'r1', new Set(['other'])), true)
  assert.equal(handled(both, 'r1', new Set()), true)
  assert.equal(handled(both, 'r2', new Set()), false, 'another runner\'s list says nothing of it')
  assert.equal(handled(notice('landed', [DECISION]), 'r1', new Set()), false, 'news is on no list')
  assert.equal(handled(notice('device_added', [item('device_added')]), 'r1', new Set()), false, 'a new key stays until it is dismissed')
})

test('news is read once what it opens is on show', () => {
  const landed = notice('landed', [item('landed:t1', { ticket: 't1', workspace: 'w1' })])
  const red = notice('main_red', [item('main_red:abc', { workspace: 'w1' })])
  const finished = notice('finished', [item('finished:o1', { terminal: 'o1' })])
  const seen = what => [landed, red, finished, notice('needs', [DECISION]), notice('resumed', [item('x')])].map(n => read(n, what))
  assert.deepEqual(seen({ runner: 'r1', board: 'w1' }), [true, true, false, false, false])
  assert.deepEqual(seen({ runner: 'r1', board: 'w2' }), [false, false, false, false, false])
  assert.deepEqual(seen({ runner: 'r1', terminal: 'o1' }), [false, false, true, false, false])
  assert.deepEqual(seen({ runner: 'r1', terminal: 'o2' }), [false, false, false, false, false])
  assert.deepEqual(seen({ runner: 'r2', board: 'w1' }), [false, false, false, false, false])
})

/// A link to a thing, in the workspace on show unless one is named.
const to = (thing, workspace = null) => ({ link: { workspace, thing } })

test('a tap opens the one item it names, the list for several, and what it can for one that wasn\'t opened', () => {
  assert.deepEqual(goes(notice('needs', [DECISION]), 'needs_you'), to({ kind: 'need', id: DECISION.id, ticket: 't1' }, 'w1'))
  // Of several workspaces, or of more than it names: no list has them all, so it is the list of workspaces (ov-2246).
  assert.deepEqual(goes(notice('needs', [DECISION, ASK]), 'needs_you'), to({ kind: 'workspaces' }))
  assert.deepEqual(goes(notice('needs', [DECISION, item('n9', { workspace: 'w2' })]), 'needs_you'), to({ kind: 'workspaces' }))
  assert.deepEqual(goes(notice('needs', [DECISION, item('n9', { workspace: 'w1' })]), 'needs_you'), to({ kind: 'list', place: 'needs' }, 'w1'))
  // An older runner names none: it is the list on show, as it was.
  assert.deepEqual(goes(notice('needs', [ASK, item('n9')]), 'needs_you'), to({ kind: 'list', place: 'needs' }))
  assert.deepEqual(goes(notice('needs', [DECISION], { count: 9 }), 'needs_you'), to({ kind: 'workspaces' }))
  assert.deepEqual(goes(notice('landed', [DECISION]), 'landed'), to({ kind: 'ticket', id: 't1' }, 'w1'))
  assert.deepEqual(goes(notice('landed', [DECISION, item('landing:2', { ticket: 't2', workspace: 'w1' })]), 'landed'), to({ kind: 'list', place: 'board' }, 'w1'))
  assert.deepEqual(goes(notice('needs', [ASK]), 'needs_you'), to({ kind: 'need', id: ASK.id, ticket: null }))
  assert.deepEqual(goes(notice('main_red', [DECISION]), 'main_red'), to({ kind: 'list', place: 'board' }, 'w1'))
  assert.deepEqual(goes(notice('finished', [ASK]), 'orchestrator_finished'), to({ kind: 'chat' }))
  assert.equal(goes(notice('resumed', [ASK]), 'resumed'), null)
  assert.deepEqual(goes(notice('login', [item('login')]), 'login'), to({ kind: 'list', place: 'needs' }))
  assert.deepEqual(goes(null, 'login'), to({ kind: 'list', place: 'needs' }))
  // A new key opens the devices on it (ov-2206). A runner from before it said which has the kind there instead.
  const KEY = '04c55e493d76719c3682ad5fa2e62bcd'
  for (const kind of ['device_added', 'session_key_added']) {
    assert.deepEqual(goes(noticeOf(notice(kind, [item(KEY)])), kind), { ...to({ kind: 'account' }), key: { key: KEY } })
    for (const other of [kind, KEY.toUpperCase(), `${KEY}0`]) assert.deepEqual(goes(noticeOf(notice(kind, [item(other)])), kind), { ...to({ kind: 'account' }), key: { key: null } })
    assert.deepEqual(goes(null, kind), { ...to({ kind: 'account' }), key: { key: null } })
  }
  assert.equal(goes(noticeOf(notice('approval', [item('approval')])), 'approval'), null)
  assert.deepEqual(goes(null, 'needs_you'), to({ kind: 'list', place: 'needs' }))
  assert.deepEqual(goes(null, 'orchestrator_finished'), to({ kind: 'chat' }))
  for (const thread of ['runner_connected', 'account_device_added', 'needs', null]) assert.equal(goes(null, thread), null)
})

test('a tap goes to the workspace the notification is about, when it is about one (ov-2113)', () => {
  const at = (id, workspace) => item(id, workspace ? { workspace } : {})
  const where = (kind, items, more) => goes(notice(kind, items, more), null).link.workspace
  assert.equal(where('finished', [item('finished:o2', { terminal: 'o2', workspace: 'w2' })]), 'w2')
  assert.equal(where('finished', [ASK]), null, 'an older runner doesn\'t say')
  assert.equal(where('landed', [at('a', 'w2'), at('b', 'w1')]), 'w2', 'the Board is one workspace\'s: the first')
  assert.equal(where('needs', [at('a', 'w2'), at('b', 'w2')]), 'w2')
  assert.equal(where('needs', [at('a', 'w2'), at('b', 'w1')]), null, 'more than one workspace\'s name none')
  assert.equal(where('needs', [at('a', 'w2'), at('b')]), null)
  assert.equal(where('needs', [at('a', 'w2')], { count: 9 }), null, 'the ones it doesn\'t name may be anywhere')
})

/// A phone's notifications, by id.
function trayOf(entries) {
  const up = new Map(Object.entries(entries))
  const badges = []
  return { up, badges, shown: async () => [...up].map(([id, notice]) => ({ id, notice })), dismiss: async id => void up.delete(id), badge: async count => void badges.push(count) }
}
const settled = () => new Promise(done => setImmediate(done))

test('each read of Needs you takes down what it shows is handled, and nothing that came while it was read', async () => {
  const tray = trayOf({ a: notice('needs', [DECISION]), b: notice('needs', [ASK]), c: notice('needs', [DECISION], { runner: 'r2' }), d: notice('landed', [DECISION]) })
  let list = [ASK.id]
  let during = () => {}
  const reads = []
  const link = needsHeard({ subscribe: () => 'kept', read: async topic => { reads.push(topic.kind); await settled(); during(); return { changes: topic.kind === 'needs' ? list && { need: { put: list.map(id => ({ id })) } } : {} } } }, 'r1', needsRead(tray))
  assert.equal(link.subscribe(), 'kept')
  await link.read({ kind: 'board', workspace: 'w1' })
  await settled()
  assert.equal(tray.up.size, 4)
  // `e` is about an item from after the list was made.
  during = () => tray.up.set('e', notice('needs', [item('decision:t9')]))
  await link.read({ kind: 'needs' })
  await settled()
  assert.deepEqual([...tray.up.keys()], ['b', 'c', 'd', 'e'])
  // An empty list is one, and a read with no list isn't.
  during = () => {}
  list = null
  link.read({ kind: 'needs' }).catch(() => {})
  await settled(); await settled()
  assert.ok(tray.up.has('b'))
  list = []
  await link.read({ kind: 'needs' })
  await settled()
  assert.deepEqual([...tray.up.keys()], ['c', 'd'])
  assert.deepEqual(reads, ['board', 'needs', 'needs', 'needs'])
  // The icon had each read's count, and nothing from the read that had no list.
  assert.deepEqual(tray.badges, [1, 0])
})

test('a phone that can\'t list its notifications stops nothing', async () => {
  const tray = { shown: async () => { throw new Error('no') }, dismiss: async () => {}, badge: async () => { throw new Error('no') } }
  assert.equal(await withdraw(tray, () => true), 0)
  const link = needsHeard({ read: async () => ({ changes: { need: { put: [] } } }) }, 'r1', needsRead(tray))
  assert.deepEqual(await link.read({ kind: 'needs' }), { changes: { need: { put: [] } } })
  const lost = needsHeard({ read: async () => { throw new Error('lost') } }, 'r1', needsRead(tray))
  await assert.rejects(lost.read({ kind: 'needs' }), /lost/)
})

// ---- What the relay is told ---------------------------------------------------

const TOKEN = 'AB'.repeat(32)
function registration(over = {}) {
  const state = { allowed: 'granted', holder: { account: { id: 'u1' }, noticeKeys: ['SHA256:a'] }, status: 200, sent: [], asks: 0, unregistered: 0, profile: null, now: 1_000_000_000 }
  const deps = {
    async permission(ask) { if (ask && state.allowed === 'undetermined') { state.asks += 1; state.allowed = state.answer } return state.allowed },
    token: async () => TOKEN,
    simulator: false,
    profile: async () => state.profile,
    unregister: async () => { state.unregistered += 1 },
    async call(route, body) { state.sent.push([route, body]); await state.wait; return { status: state.status, body: null } },
    secret: () => 'the-secret',
    now: () => state.now,
    ...over,
  }
  return { state, deps, push: new PushRegistration(deps, () => state.holder) }
}

test('the relay is told the token, its service and the keys, once until they change', async () => {
  const { state, push } = registration()
  await push.tell()
  assert.equal(push.standing, 'on')
  assert.deepEqual(state.sent, [['account/apns/add', { token: TOKEN.toLowerCase(), environment: 'production', keys: ['SHA256:a'], installSecret: 'the-secret' }]])
  await Promise.all([push.tell(), push.tell()])
  assert.equal(state.sent.length, 1)
  state.holder.noticeKeys = ['SHA256:b']
  await push.tell()
  assert.deepEqual(state.sent[1][1].keys, ['SHA256:b'])
  // The same phone, another account: the relay moves it.
  state.holder = { account: { id: 'u2' }, noticeKeys: ['SHA256:b'] }
  await push.tell()
  assert.equal(state.sent.length, 3)
  state.holder.noticeKeys = Array.from({ length: 20 }, (_, i) => `SHA256:${i}`)
  await push.tell()
  assert.equal(state.sent[3][1].keys.length, 16, 'as many as the relay takes')
})

test('the same thing is told again once the last time is over a day old', async () => {
  const { state, push } = registration()
  const day = 24 * 60 * 60 * 1000
  const start = state.now
  for (const [after, sent] of [[0, 1], [day, 1], [day + 1, 2], [day + 2, 2], [2 * day + 2, 3], [0, 4]]) {
    state.now = start + after
    await push.tell()
    assert.equal(state.sent.length, sent, String(after))
  }
  // One the relay didn't take is tried again, not waited out.
  state.status = 0
  state.now += 2 * day
  await push.tell()
  await push.tell()
  assert.equal(state.sent.length, 6)
})

test('an iPhone whose build has no profile to read, as from TestFlight, registers with Apple\'s production service', async () => {
  const failing = { profile: async () => { throw new Error('unreadable') } }
  for (const [profile, over, environment] of [[null, {}, 'production'], ['production', {}, 'production'], ['development', {}, 'development'], ['other', {}, 'production'], [null, failing, 'production']]) {
    const { state, push } = registration(over)
    Object.assign(state, { profile, allowed: 'undetermined', answer: 'granted' })
    await push.tell()
    assert.equal(push.standing, 'ask', 'Account offers Turn On Notifications')
    await push.tell(true)
    assert.deepEqual([push.standing, state.sent.map(([, body]) => body.environment)], ['on', [environment]], String(profile))
  }
})

test('iOS asks only on a press, and nothing is sent until the person agrees', async () => {
  const { state, push } = registration()
  Object.assign(state, { allowed: 'undetermined', answer: 'denied' })
  await push.tell()
  assert.deepEqual([push.standing, state.asks, state.sent.length], ['ask', 0, 0])
  await push.tell(true)
  assert.deepEqual([push.standing, state.asks, state.sent.length], ['denied', 1, 0])
  state.allowed = 'granted'
  await push.tell()
  assert.deepEqual([push.standing, state.sent.length], ['on', 1])
})

test('a relay with no Apple key, one out of reach, a Simulator and nobody signed in each stand as they are', async () => {
  const { state, push } = registration()
  state.status = 503
  await push.tell()
  assert.equal(push.standing, 'unavailable')
  state.status = 0
  await push.tell()
  assert.equal(push.standing, 'failed')
  state.status = 200
  await push.tell()
  assert.equal(push.standing, 'on', 'tried again, since the relay never took it')
  assert.equal(state.sent.length, 3)
  const simulator = registration({ simulator: true, permission: async () => { throw new Error('asked') } })
  await simulator.push.tell(true)
  assert.deepEqual([simulator.push.standing, simulator.state.sent.length], ['none', 0])
  const nobody = registration({ permission: async () => { throw new Error('asked') } })
  nobody.state.holder = null
  await nobody.push.tell()
  assert.equal(nobody.push.standing, 'unknown')
  const broken = registration({ token: async () => { throw new Error('no network') } })
  await broken.push.tell()
  assert.equal(broken.push.standing, 'failed')
})

test('signing out gives the token to forget and has Apple drop it, even while the relay is being told', async () => {
  const { state, push } = registration()
  let release
  state.wait = new Promise(done => { release = done })
  const telling = push.tell()
  while (!state.sent.length) await settled()
  assert.equal(push.leave(), TOKEN.toLowerCase())
  release()
  await telling
  assert.deepEqual([push.standing, state.unregistered], ['unknown', 1])
  // The same account signing in again is told of again: the relay forgot it.
  await push.tell()
  assert.deepEqual([push.standing, state.sent.length], ['on', 2])
  assert.equal(registration().push.leave(), null)
})

test('a sign-in that ended with no sign-out here is told of again, for the same account and keys', async () => {
  // The app's own Relay: signing out everywhere drops the relay's row and ends the session, and nothing calls `leave`.
  const kept = new Map()
  let rows = 0
  let session = 0
  let live = 0
  const relay = new Relay({
    kept: { get: key => kept.get(key) ?? null, set: (key, value) => void kept.set(key, value), remove: key => void kept.delete(key) },
    channel: CANARY,
    browse: async (url, redirect) => `${redirect}?code=c&state=${new URL(url).searchParams.get('state')}`,
    random: n => new Uint8Array(n),
    async fetch(url, { headers }) {
      const answer = (status, body = null) => ({ status, json: async () => body })
      if (url.endsWith('/auth/token')) {
        live = ++session
        return answer(200, { accessToken: `a${live}`, refreshToken: `r${live}`, userId: 'u1', email: 'o@example.com' })
      }
      if (url.endsWith('/auth/refresh') || headers.authorization !== `Bearer a${live}`) return answer(401)
      if (url.endsWith('/account/apns/add')) rows = 1
      return answer(200)
    },
  })
  const everywhere = async () => {
    rows = live = 0
    assert.equal((await relay.call('account/runners')).status, 401)
    assert.equal(relay.account, null)
  }
  const { deps } = registration({ call: relay.call })
  const push = new PushRegistration(deps, () => relay.account && { account: relay.account, noticeKeys: ['SHA256:a'] })
  await relay.signIn()
  await push.tell()
  assert.deepEqual([push.standing, rows], ['on', 1])

  await everywhere()
  await push.tell()
  assert.deepEqual([push.standing, rows], ['unknown', 0])
  await relay.signIn()
  await push.tell()
  assert.deepEqual([push.standing, rows], ['on', 1])

  // Ended and signed in again before the next telling, which so never finds nobody signed in.
  await everywhere()
  await relay.signIn()
  await push.tell()
  assert.deepEqual([push.standing, rows], ['on', 1])
})
