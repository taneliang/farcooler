// The last lists, kept between launches (ov-2207): kept/lists.ts over the
// real store and sync with a stand-in runner, kept/vault.ts over fakes with a
// real AES-GCM, and the connection that opens on what was kept.

import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { test } from 'node:test'

import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { keptAt, writesHeld } from '@farcooler/glacier-core/select/kept'
import { needLines } from '@farcooler/glacier-core/select/needs'
import { initialState, Store } from '@farcooler/glacier-core/store/store'

import * as words from '../src/account/words.ts'
import { nativeGlacier } from '../src/glacier.ts'
import { keeper, readAgain, readKept, restore } from '../src/kept/lists.ts'
import { Vault } from '../src/kept/vault.ts'
import { connectRunner } from '../src/runner/link.ts'
import { load } from './load.mjs'

const { saysRead } = words

const settle = () => new Promise(done => setImmediate(done))
const need = (id, rank, v = rank) => ({ id, v, rank, group: 'yours', title: id, answers: [] })
const WS = 'w1'
const SPACES = [{ id: WS, label: 'Main' }, { id: 'w2', label: 'Other' }]

function sourceOf(state = 'live', why) {
  const heard = new Set()
  return {
    status: { state, why }, workspace: WS, workspaces: SPACES,
    onStatus(listener) { heard.add(listener); return () => heard.delete(listener) },
    now(next, word) { this.status = { state: next, why: word }; for (const listener of [...heard]) listener() },
  }
}

/// A live app whose lists are being kept: what was written, and the clock's timers run by hand.
async function keeping({ had = null, source = sourceOf() } = {}) {
  const runner = new MemoryRunner()
  runner.push({ kind: 'needs' }, { need: { put: [need('a', 1), need('b', 2)] } })
  runner.push({ kind: 'board', workspace: WS }, { ticket: { put: [{ id: 't1', v: 7, title: 'One' }] } })
  const glacier = nativeGlacier(runner)
  const got = { written: [], forgot: 0, now: 1000, timers: new Set() }
  const keep = keeper({
    store: glacier.store, source, had,
    write: text => got.written.push(text),
    forget: () => got.forgot++,
    now: () => got.now,
    after: run => { got.timers.add(run); return () => got.timers.delete(run) },
  })
  const tick = async () => { await settle(); for (const run of [...got.timers]) { got.timers.delete(run); run() } }
  return { runner, glacier, source, keep, got, tick, last: () => readKept(got.written.at(-1)) }
}

test('the lists on show are written as the runner tells them, and only while it is connected', async () => {
  const { glacier, source, got, tick, last, keep, runner } = await keeping()
  glacier.sync.want({ kind: 'needs' })
  glacier.sync.want({ kind: 'board', workspace: WS })
  await tick()
  assert.equal(got.written.length, 1)
  assert.deepEqual([last().workspace, last().workspaces, Object.keys(last().topics).sort()], [WS, SPACES, ['board:w1', 'needs']])
  assert.deepEqual(last().topics.needs, { at: 1000, changes: { need: { put: [need('a', 1), need('b', 2)] } } })
  // Nothing new said: nothing written, until the app leaves the screen, which says they were right until then.
  source.now('live')
  await tick()
  assert.equal(got.written.length, 1)
  got.now = 5000
  keep.flush()
  assert.deepEqual([got.written.length, last().topics.needs.at], [2, 5000])
  source.now('lost')
  runner.push({ kind: 'needs' }, { need: { drop: ['a'] } })
  await tick()
  keep.flush()
  assert.equal(got.written.length, 2)
  glacier.dispose()
})

test('a list shown ahead of the runner is not what is kept', async () => {
  const { glacier, tick, last, runner } = await keeping()
  runner.onWrite = () => new Promise(() => {})
  glacier.sync.want({ kind: 'needs' })
  await tick()
  void glacier.actions.answer('a', { how: 'decide', task: 't', body: 'yes' })
  glacier.store.topic('needs', { cursor: glacier.store.read().topics.needs.cursor })
  await tick()
  assert.deepEqual(needLines(glacier.store.read()), ['b'])
  assert.deepEqual(last().topics.needs.changes.need.put.map(each => each.id), ['a', 'b'])
  glacier.dispose()
})

test('a runner this phone may not read any more takes its kept lists, and so does another workspace', async () => {
  for (const why of ['not_enrolled', 'device_unlisted', 'signed_out', 'key_rejected']) {
    const { glacier, source, got, tick, keep } = await keeping()
    glacier.sync.want({ kind: 'needs' })
    await tick()
    source.now('stopped', why)
    await tick()
    keep.flush()
    assert.deepEqual([got.forgot, got.written.length], [1, 1], why)
    glacier.dispose()
  }
  // Waiting for the passkey is ordinary: nothing goes.
  const { glacier, source, got, tick } = await keeping()
  source.now('stopped', 'passkey_needed')
  await tick()
  assert.equal(got.forgot, 0)
  glacier.dispose()

  const had = { v: 1, workspace: 'w2', workspaces: SPACES, topics: { 'board:w2': { at: 1, changes: {} }, 'agents:w1': { at: 2, changes: {} } } }
  const other = await keeping({ had })
  other.glacier.sync.want({ kind: 'needs' })
  await other.tick()
  assert.deepEqual(Object.keys(other.last().topics).sort(), ['agents:w1', 'needs'])
  other.glacier.dispose()
})

test('kept lists are drawn at once, say when they were read, and become the runner\'s with nothing drawn again', async () => {
  const first = await keeping()
  first.glacier.sync.want({ kind: 'needs' })
  await first.tick()
  const lists = first.last()
  first.glacier.dispose()

  // The next launch: the runner hasn't been reached.
  const runner = new MemoryRunner()
  let asked
  const glacier = nativeGlacier(new Proxy(runner, { get: (of, name) => name === 'open' ? (...args) => (asked = args, () => {}) : Reflect.get(of, name) }))
  restore(glacier.store, lists)
  glacier.connected(false)
  assert.deepEqual(needLines(glacier.store.read()), ['a', 'b'])
  assert.equal(keptAt(glacier.store.read().topics.needs.cursor), 1000)

  // Nothing is answered from it, whatever asks, and it stays.
  let sent = 0
  runner.onWrite = async () => { sent++; return null }
  assert.equal(await glacier.actions.answer('a', { how: 'decide', task: 't', body: 'yes' }), false)
  assert.deepEqual([sent, needLines(glacier.store.read())], [0, ['a', 'b']])

  // A screen reads it, with no cursor of ours, and it is left while the runner is still away.
  const unread = glacier.sync.want({ kind: 'needs' })
  assert.equal(asked[1], null)
  assert.equal(glacier.store.read().topics.needs.status, 'resyncing')
  unread()

  glacier.dispose()

  runner.push({ kind: 'needs' }, { need: { put: [need('b', 2), need('c', 3)] } })
  // The runner reached: its snapshot takes the kept list's place.
  const live = nativeGlacier(runner)
  restore(live.store, lists)
  const held = live.store.read().server.need.byId.get('b')
  live.sync.want({ kind: 'needs' })
  await settle()
  assert.deepEqual(needLines(live.store.read()), ['b', 'c'])
  assert.equal(live.store.read().server.need.byId.get('b'), held, 'the same row, so it isn\'t drawn again')
  assert.equal(keptAt(live.store.read().topics.needs.cursor), null)
  assert.equal(await live.actions.answer('b', { how: 'decide', task: 't', body: 'yes' }), true)
  assert.equal(sent, 1)
  live.dispose()
})

test('nothing is sent to a kept agent either, until the lists are read again', async () => {
  const runner = new MemoryRunner()
  runner.push({ kind: 'needs' }, { need: { put: [need('a', 1)] } })
  const sent = []
  runner.onWrite = async write => { sent.push(write.action); return null }
  const glacier = nativeGlacier(runner)
  restore(glacier.store, { v: 1, workspace: WS, workspaces: SPACES, topics: { needs: { at: 1, changes: {} }, [`agents:${WS}`]: { at: 1, changes: {} } } })
  assert.equal(await glacier.actions.say('x', 'hello'), 'closed')
  assert.equal(await glacier.actions.stop('x'), 'closed')
  assert.equal(await glacier.actions.terminal({ action: 'close', terminal: 'x' }), 'You can send once the runner is connected.')
  assert.deepEqual(sent, [])
  // Needs you in, the agents not: answers are still held, and the buttons read the same condition.
  glacier.store.topic('needs', { status: 'live', cursor: 'c1' })
  assert.equal(writesHeld(glacier.store.read()), true)
  assert.equal(await glacier.actions.answer('a', { how: 'decide', task: 't', body: 'yes' }), false)
  // No screen reads either list: the app does, so they become current.
  const stop = readAgain(topic => glacier.sync.want(topic), () => {}, { workspace: WS, topics: {} }, sourceOf())
  await settle()
  assert.equal(await glacier.actions.stop('x'), null)
  assert.deepEqual(sent, ['stop'])
  stop()
  glacier.dispose()
})

test('a kept workspace the runner no longer names is let go, and holds nothing from then', async () => {
  const runner = new MemoryRunner()
  runner.push({ kind: 'needs' }, { need: { put: [need('a', 1)] } })
  // The runner has nothing to say of a workspace it no longer names.
  const glacier = nativeGlacier(new Proxy(runner, { get: (of, name) => {
    const value = Reflect.get(of, name)
    if (name === 'open') return (topic, ...rest) => topic.workspace === WS ? () => {} : of.open(topic, ...rest)
    return typeof value === 'function' ? value.bind(of) : value
  } }))
  const lists = { v: 1, workspace: WS, workspaces: SPACES, topics: { needs: { at: 1, changes: {} }, [`agents:${WS}`]: { at: 1, changes: {} }, [`board:${WS}`]: { at: 1, changes: {} } } }
  restore(glacier.store, lists)
  const source = sourceOf('connecting')
  source.workspaces = [{ id: 'w2', label: 'Other' }]
  const stop = readAgain(topic => glacier.sync.want(topic), key => glacier.store.release(key), lists, source)
  await settle()
  assert.equal(writesHeld(glacier.store.read()), true)
  source.now('live')
  assert.equal(writesHeld(glacier.store.read()), false)
  assert.deepEqual(Object.keys(glacier.store.read().topics), ['needs', 'chats'])
  stop()
  glacier.dispose()
})

/// screens/Connection.tsx's line, drawn over `store` as one screen's `Connected` keeps it between draws.
function screenLine(store, topic) {
  const refs = []
  let at = 0
  const connected = { line: null, spins: false, waits: false }
  const react = {
    createContext: value => ({ Provider: 'Provider', value }), useContext: of => of.value === false ? false : connected, useMemo: run => run(),
    useRef: current => refs[at++] ??= { current }, useSyncExternalStore: (_, get) => get(),
    // The line's quiet time (ov-2239) is waiting-send.test.mjs's: here every line is due.
    useState: make => [make(), () => {}], useReducer: () => [0, () => {}], useEffect() {},
  }
  const { Connected } = load('src/screens/Connection.tsx', {
    react, '@react-navigation/native': { useIsFocused: () => true }, 'react-native': { StyleSheet: { create: of => of }, View: 'View' },
    '@farcooler/glacier-core/select/hooks': { useSelector: select => select(store.read()) },
    '@farcooler/glacier-core/select/kept': { keptAt, writesHeld },
    '../account/words': words, '../connection': { CONNECTED: connected, lateLine: () => ({ say() {}, due: () => true }) }, '../shared/text': { Text: 'Text' },
    '../shared/theme': { space: {} }, './Button': {}, './header': { BelowHeader: 'BelowHeader', Clear: 'Clear', useClearOfHeader: () => false, useReadingMark() {} },
  })
  return () => {
    at = 0
    const below = Connected({ topic, children: null }).props.children[0]
    if (!below) return null
    const { says, then } = below.props.children.props
    return { says, then }
  }
}

test('the line over a kept list keeps both its sentences while the lists come in, in any order, on every screen', () => {
  const lists = ['needs', `agents:${WS}`, `board:${WS}`]
  const orders = lists.flatMap(a => lists.filter(b => b !== a).map(b => [a, b, lists.find(c => c !== a && c !== b)]))
  // Needs you, Home and the Board.
  for (const screen of lists) {
    for (const order of orders) {
      const glacier = nativeGlacier(new MemoryRunner())
      restore(glacier.store, { v: 1, workspace: WS, workspaces: SPACES, topics: Object.fromEntries(lists.map(key => [key, { at: 1000, changes: {} }])) })
      const line = screenLine(glacier.store, screen)
      const drawn = [line()]
      for (const key of order) {
        glacier.store.topic(key, { status: 'live', cursor: 'c1' })
        drawn.push(line())
      }
      const said = JSON.stringify([screen, order, drawn])
      assert.ok(drawn.every(each => each?.says && each.then), said)
      assert.deepEqual(drawn.at(-1), { ...words.CURRENT }, said)
      // Behind again later, the time it was first read says nothing of the list on show.
      glacier.store.topic(screen, { status: 'resyncing' })
      assert.deepEqual(line(), { says: words.UPDATING, then: words.STALE }, said)
      glacier.dispose()
    }
  }
})

test('the line says the time, and the day where it isn\'t today\'s', () => {
  const at = new Date(2026, 11, 28, 14, 5).getTime()
  assert.match(saysRead(at, new Date(2026, 11, 28, 20, 0).getTime()), /^Read at \d{1,2}:05.*\. It may be out of date\.$/)
  assert.match(saysRead(at, new Date(2026, 11, 29, 9, 0).getTime()), /^Read (Dec 28|28 Dec) at /)
})

test('nothing another build wrote is read', () => {
  for (const text of ['', '{', '{}', 'null', JSON.stringify({ v: 3, workspace: 'w', workspaces: [], topics: {} }), JSON.stringify({ v: 1, workspace: 'w', workspaces: [], topics: { needs: {} } })]) {
    assert.equal(readKept(text), null, text)
  }
})

test('a build from before the chats takes what this one writes for nothing kept, and what it wrote is read', () => {
  const store = new Store(initialState())
  store.replace('chats', { chat: { put: [{ id: 'w', v: 1, name: 'W', repository: 'w', line: '', says: 'none', at: 0, needs: 0, rank: 0 }] } })
  store.topic('chats', { status: 'live', cursor: 'c' })
  let text = null
  const source = { status: { state: 'live' }, workspace: 'w', workspaces: [{ id: 'w' }], onStatus: () => () => {} }
  const kept = keeper({ store, source, had: null, write: now => { text = now }, forget() {}, now: () => 5, after: () => () => {} })
  kept.flush()
  kept.stop()
  assert.ok(JSON.parse(text).topics.chats)
  // Those read `v: 1` alone, and failed on a kind they don't know.
  assert.notEqual(JSON.parse(text).v, 1)
  assert.ok(readKept(text))
  assert.ok(readKept(JSON.stringify({ v: 1, workspace: 'w', workspaces: [], topics: { needs: { at: 1, changes: {} } } })))
})

test('a kind that only a later build has is passed over, and the rest is restored', () => {
  const store = new Store(initialState())
  restore(store, { v: 2, workspace: 'w', workspaces: [], topics: { needs: { at: 1, changes: { later: { put: [{ id: 'x', v: 1 }] }, need: { put: [{ id: 'n', v: 1 }] } } } } })
  assert.ok(store.read().server.need.byId.has('n'))
  assert.deepEqual(Object.keys(store.held('needs')), ['need'])
})

test('a launch with kept lists is on their workspace before it dials, and on the runner\'s after', async () => {
  let dialed
  const connection = connectRunner({
    core: { call: async () => 'null' }, connect() {}, after: () => () => {},
    before: { workspace: 'w1', workspaces: SPACES },
    remembered: { get: () => 'w2', set() {} },
    dial: () => new Promise(done => { dialed = done }),
  })
  assert.deepEqual([connection.workspace, connection.workspaces], ['w2', SPACES])
  dialed({ link: 1, workspaces: [{ id: 'w9' }] })
  await settle()
  assert.deepEqual([connection.workspace, connection.workspaces], ['w9', [{ id: 'w9' }]])
  connection.dispose()
})

test('on a list that is behind, the answers that send are off and say why, and keep their room after', () => {
  const item = { ...need('a', 1), body: 'Which?', about: 'Question', answers: [
    { id: 'yes', title: 'Yes', press: { how: 'decide', task: 't', body: 'yes' } },
    { id: 'open', title: 'Open', press: { how: 'open', terminal: 'x' } },
  ] }
  // Any part of a theme is a theme.
  const deep = { get: (of, name) => typeof name === 'symbol' ? undefined : of[name] ??= new Proxy({}, deep) }
  const theme = new Proxy({}, deep)
  // One component's hooks, kept between draws.
  const refs = []
  let at = 0
  const state = { server: { need: { byId: new Map([['a', item]]) } }, topics: { needs: { status: 'live' } }, ui: { replies: {}, replyMarks: {}, refused: [] } }
  const react = {
    memo: of => of, useCallback: of => of, useEffect() {}, useLayoutEffect() {}, useState: value => [value, () => {}],
    useRef: current => refs[at++] ??= { current }, useSyncExternalStore: (_, get) => get(),
  }
  const { NeedItem } = load('src/shared/Needs.tsx', {
    react, 'react-native': { StyleSheet: { create: of => of }, View: 'View', Text: 'Text', Pressable: 'Pressable', TextInput: 'TextInput' },
    './Action': { Action: 'Action', tip: () => () => {}, useAnswerSize: () => 'half', lastAlone: () => false },
    '@farcooler/glacier-core/select/hooks': { useGlacier: () => ({ actions: {}, store: {} }), useSelector: select => select(state), useTopic() {} },
    '@farcooler/glacier-core/select/needs': { needOf: id => s => s.server.need.byId.get(id), answersOf: need => need.answers, needLines: () => [], notTakenIn: () => () => '', ageIn: () => '' },
    '@farcooler/glacier-core/select/thread': { refusalOf: () => () => undefined },
    './coded': { coded: text => text }, './group': { headOf: () => ({}), partOf: () => ({}), lineUnder: () => ({}), wordsAt: () => 0, MARK: 0 },
    './look': { look: style => ({ style }) }, './large': { useLarge: () => false }, './text': { Text: 'Text' },
    './theme': { space: {}, useTheme: () => theme }, './web': { WEB: false },
    '@farcooler/glacier-core/select/kept': { keptAt: () => null },
  })
  const drawn = held => {
    const found = []
    const walk = node => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!node || typeof node !== 'object') return
      if (typeof node.type === 'function') return walk(node.type(node.props))
      found.push(node)
      walk(node.props.children)
    }
    const props = { id: 'a', held, words: { ages: {} }, kit: { Glyph: 'Glyph' }, clock: { read: () => 0, subscribe: () => () => {} }, canOpen: () => true, onTicket() {}, onNext() {} }
    at = 0
    walk(NeedItem(props))
    return {
      answers: Object.fromEntries(found.filter(n => n.type === 'Action').map(n => [n.props.label, [!!n.props.disabled, n.props.hint]])),
      why: found.find(n => n.props.testID === 'need-held'),
    }
  }
  assert.equal(drawn(null).why, undefined, 'a list that was never behind has no room kept')
  const old = drawn('Not yet.')
  assert.deepEqual([old.answers.Yes, old.answers.Open], [[true, 'Not yet.'], [false, undefined]])
  assert.deepEqual([old.why.props.children, old.why.props.accessibilityElementsHidden], ['Not yet.', false])
  const current = drawn(null)
  assert.deepEqual(current.answers.Yes, [false, undefined])
  assert.deepEqual([current.why.props.children, current.why.props.accessibilityElementsHidden], ['Not yet.', true])
})

// ---- The vault ----

/// AES-GCM as the phone's own has it: a random nonce before the sealed bytes, bound to `bound`.
const aes = async key => webcrypto.subtle.importKey('raw', Buffer.from(key, 'base64'), 'AES-GCM', false, ['encrypt', 'decrypt'])
const bytes = text => new TextEncoder().encode(text)
const cipher = {
  newKey: async () => Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
  async seal(key, text, bound) {
    const iv = webcrypto.getRandomValues(new Uint8Array(12))
    const sealed = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytes(bound) }, await aes(key), bytes(text))
    return new Uint8Array(Buffer.concat([iv, new Uint8Array(sealed)]))
  },
  async open(key, sealed, bound) {
    return new TextDecoder().decode(await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.slice(0, 12), additionalData: bytes(bound) }, await aes(key), sealed.slice(12)))
  },
}
function vaultOf() {
  const disk = new Map()
  const phone = { key: null, locked: false, holding: null }
  const vault = new Vault({
    name: runner => `n-${runner}`, cipher,
    key: {
      get: () => { if (phone.locked) throw new Error('locked'); return phone.key || null },
      set: key => { if (phone.locked) throw new Error('locked'); phone.key = key },
    },
    files: {
      read: async name => disk.get(name) ?? null,
      async write(name, data) { if (phone.holding) await phone.holding; disk.set(name, data) },
      remove: name => void disk.delete(name),
      list: () => [...disk.keys()],
    },
  })
  return { vault, disk, phone }
}

test('what is on disk is sealed, and opens only for its account and runner, on an unlocked phone', async () => {
  const { vault, disk, phone } = vaultOf()
  await vault.write('me', 'r1', 'the SENTINEL list')
  assert.equal(await vault.read('me', 'r1'), 'the SENTINEL list')
  assert.doesNotMatch(Buffer.from(disk.get('n-r1')).toString('latin1'), /SENTINEL/)
  assert.equal(await vault.read('another', 'r1'), null)
  disk.set('n-r2', disk.get('n-r1'))
  assert.equal(await vault.read('me', 'r2'), null, 'another runner\'s file put in its place')
  // A new process on a locked phone has no key to open it with.
  const next = vaultOf()
  next.disk.set('n-r1', disk.get('n-r1'))
  next.phone.key = phone.key
  next.phone.locked = true
  assert.equal(await next.vault.read('me', 'r1'), null)
  await next.vault.write('me', 'r1', 'new')
  assert.equal(next.disk.get('n-r1'), disk.get('n-r1'))
})

test('Sign Out takes every file and the key, and a removed runner its own', async () => {
  const { vault, disk, phone } = vaultOf()
  for (const runner of ['r1', 'r2', 'r3']) await vault.write('me', runner, runner)
  vault.forget('r1')
  assert.deepEqual([...disk.keys()].sort(), ['n-r2', 'n-r3'])
  vault.drop(['r3'])
  assert.deepEqual([...disk.keys()], ['n-r3'])
  const kept = disk.get('n-r3')
  vault.clear()
  assert.deepEqual([[...disk.keys()], phone.key], [[], ''])
  // A file that outlived the delete opens under no later key.
  await vault.write('me', 'r1', 'new')
  disk.set('n-r3', kept)
  assert.equal(await vault.read('me', 'r3'), null)
})

test('a first write under way as its runner is pruned leaves no file, and only the runner on show is written', async () => {
  for (const prune of [vault => vault.drop([]), vault => vault.keepOnly(['r2'])]) {
    const { vault, disk, phone } = vaultOf()
    let go
    phone.holding = new Promise(done => { go = done })
    const writing = vault.write('me', 'r1', 'new')
    await new Promise(done => setTimeout(done, 20))
    prune(vault)
    go()
    await writing
    assert.deepEqual([...disk.keys()], [])
  }
  const { vault, disk } = vaultOf()
  await vault.write('me', 'r1', 'one')
  vault.keepOnly(['r2'])
  await vault.write('me', 'r1', 'late')
  await vault.write('me', 'r2', 'two')
  vault.drop(['r1', 'r2'])
  await vault.write('me', 'r1', 'late')
  assert.deepEqual([...disk.keys()], ['n-r2'])
})

test('a write under way as its lists are deleted leaves no file', async () => {
  for (const drop of [vault => vault.clear(), vault => vault.forget('r1'), vault => vault.keepOnly([])]) {
    const { vault, disk, phone } = vaultOf()
    await vault.write('me', 'r1', 'old')
    let go
    phone.holding = new Promise(done => { go = done })
    const writing = vault.write('me', 'r1', 'new')
    await new Promise(done => setTimeout(done, 20))
    drop(vault)
    go()
    await writing
    assert.deepEqual([...disk.keys()], [])
  }
})

test('only an iPhone keeps lists: Android\'s key store has no unlocked-only key here', () => {
  for (const [OS, keeps] of [['ios', true], ['android', false]]) {
    const ran = []
    const { useKept, useKeeper } = load('src/wiring/kept.ts', {
      react: { useState: value => [value, () => {}], useEffect: run => void run() },
      'react-native': { Platform: { OS }, AppState: { addEventListener: () => ({ remove() {} }) } },
      '../account/native': { phoneNow: () => { ran.push('phone'); return null } },
      '../kept/lists': {}, '../kept/native': { vault: {} },
    })
    // Undefined while it is read; null at once where nothing is kept.
    assert.equal(useKept('r1', 'key'), keeps ? undefined : null, OS)
    useKeeper('r1', {}, {}, null)
    assert.equal(ran.length > 0, keeps, OS)
  }
})
