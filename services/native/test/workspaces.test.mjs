// Several workspaces at once (ov-2246): what Workspaces lists and in which order, where each was left, what stays of one
// while another is on show, and that nothing of one is ever in the other. Over the app's own store, sync and navigation,
// with a runner in memory.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MemoryRunner } from '../../glacier-core/src/protocol/memory.ts'
import { agentIds } from '../../glacier-core/src/select/agents.ts'
import { boardView } from '../../glacier-core/src/select/board.ts'
import { avatarOf, chatRows, elsewhere, sameRows, timeOf, unreadAt } from '../../glacier-core/src/select/chats.ts'
import { writesHeld } from '../../glacier-core/src/select/kept.ts'
import { launch, openIn, scrolledIn, searches, swipeStrip, tapRow, tapTab, tapWorkspace, toWork, type } from '../../glacier-core/src/select/navigation.ts'
import { needCountIn, needLines } from '../../glacier-core/src/select/needs.ts'
import { draftOf, orchestratorTerminal, threadView } from '../../glacier-core/src/select/thread.ts'
import { initialState, Store } from '../../glacier-core/src/store/store.ts'
import { nativeGlacier } from '../src/glacier.ts'
import { keeper, NEWEST, readKept, restore } from '../src/kept/lists.ts'
import { goes } from '../src/notices/shown.ts'
import { NO_PLACES, PlacesKeeper } from '../src/places/keep.ts'
import { known, namedNow } from '../src/wiring/known.ts'

const settle = () => new Promise(done => setImmediate(done))
const chat = (id, more = {}) => ({ id, v: 1, name: id, repository: id, line: `${id} says`, says: 'words', at: 0, needs: 0, rank: 0, ...more })
const stateOf = chats => { const store = new Store(initialState()); store.replace('chats', { chat: { put: chats } }); return store.read() }

test('the pinned are first as they were pinned, then the last word, and those with none in the runner\'s order', () => {
  const state = stateOf([chat('quiet2', { rank: 5 }), chat('quiet1', { rank: 4 }), chat('old', { at: 10 }), chat('new', { at: 20 }), chat('pinned', { at: 1 }), chat('first', { at: 2 })])
  const ids = pins => chatRows(state, [], pins).map(({ id }) => id)
  assert.deepEqual(ids([]), ['new', 'old', 'first', 'pinned', 'quiet1', 'quiet2'])
  assert.deepEqual(ids(['pinned', 'first']), ['pinned', 'first', 'new', 'old', 'quiet1', 'quiet2'])
  assert.deepEqual(ids(['gone', 'old']).slice(0, 2), ['old', 'new'], 'a pin of one that is gone is nothing')
  assert.ok(sameRows(chatRows(state, [], []), chatRows(state, [], [])))
  // Two that are called the same are told apart, and a runner from before the rows has names alone.
  const two = chatRows(stateOf([chat('a', { name: 'Main', repository: 'x', rank: 1 }), chat('b', { name: 'Docs', repository: 'x', rank: 2 })]), [], [])
  assert.notEqual(`${two[0].name} ${two[0].detail}`, `${two[1].name} ${two[1].detail}`)
  assert.deepEqual(chatRows(stateOf([]), [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }], ['b']).map(({ name, pinned, line }) => [name, pinned, line]), [['Two', true, ''], ['One', false, '']])
})

test('of the other workspaces only a count is said, and only words not read yet are marked', () => {
  const state = stateOf([chat('a', { needs: 2, unread: true, at: 7 }), chat('b', { needs: 3 }), chat('c', { needs: 1 })])
  assert.equal(elsewhere(chatRows(state, [], []), 'a'), 4)
  assert.deepEqual([unreadAt('a')(state), unreadAt('b')(state), unreadAt('gone')(state)], [7, null, null])
  assert.deepEqual(avatarOf({ id: 'a', name: '“émile”' }, 8).letter, 'É')
  assert.equal(avatarOf({ id: 'x', name: 'One' }, 8).color, avatarOf({ id: 'x', name: 'Renamed' }, 8).color)
})

test('a row says the time today, then Yesterday, the day within a week, and the date', () => {
  const now = new Date(2026, 11, 30, 9, 0).getTime(), at = (day, hour) => timeOf(new Date(2026, 11, day, hour).getTime(), now, 'Yesterday', 'en-GB')
  assert.deepEqual([at(30, 8), at(29, 23), at(28, 1), at(24, 10), at(23, 10), timeOf(0, now, 'Yesterday')], ['8:00', 'Yesterday', 'Monday', 'Thursday', '23/12/26', ''])
  assert.equal(timeOf(now + 60_000, now, 'Yesterday', 'en-GB'), '9:01', 'a runner whose clock is ahead')
})

const need = (id, workspace, more = {}) => ({ id, v: 1, workspace, rank: 0, counted: true, kind: 'decision', question: `${id}?`, since: 0, answers: [{ id: 'yes', title: 'Yes', press: { body: 'yes' } }], ...more })
const row = (workspace, i, text = `${workspace} row ${i}`) => ({ id: `${workspace}-r${i}`, v: 1, thread: `o-${workspace}`, ord: i, kind: 'prose', text })
/// A runner with two workspaces at work at once.
function busy() {
  const runner = new MemoryRunner()
  runner.push({ kind: 'chats' }, { chat: { put: [chat('a', { needs: 1, at: 2 }), chat('b', { needs: 1, at: 1 })] } })
  runner.push({ kind: 'needs' }, { need: { put: [need('need-a', 'a', { task: 'a-1' }), need('need-b', 'b', { task: 'b-1' })] } })
  for (const id of ['a', 'b']) {
    runner.push({ kind: 'agents', workspace: id }, { agent: { put: [{ id: `orch-${id}`, v: 1, terminal: `o-${id}`, label: 'Orchestrator', orchestrator: true, glyph: 'run', rank: 0, workspace: id }, { id: `agent-${id}`, v: 1, terminal: `t-${id}`, label: 'Claude', glyph: 'run', rank: 1, workspace: id }] } })
    runner.push({ kind: 'board', workspace: id }, { group: { put: [{ id: 'next', v: 1, title: 'Up next', tab: 'active', rank: 0 }] }, ticket: { put: [{ id: `${id}-1`, v: 1, key: `${id}-1`, title: `${id} ticket`, group: 'next', since: 0, rank: 0, workspace: id }] } })
    runner.push({ kind: 'thread', terminal: `o-${id}` }, { row: { put: [row(id, 0), row(id, 1)] } })
  }
  return runner
}
const topicsOf = id => [{ kind: 'agents', workspace: id }, { kind: 'board', workspace: id }, { kind: 'thread', terminal: `o-${id}` }]

test('with two workspaces busy, nothing of one is in the other: list, badge, box, thread, notification', async () => {
  const runner = busy(), glacier = nativeGlacier(runner), { store, sync, actions } = glacier
  sync.want({ kind: 'chats' })
  sync.want({ kind: 'needs' })
  // Both are read at once, as in the moment after a switch.
  for (const id of ['a', 'b']) for (const topic of topicsOf(id)) sync.want(topic)
  await settle()
  let nav = launch({ workspaces: ['a', 'b'], last: 'a', columns: 1 }), was = null
  const read = () => { const now = store.read(); nav = known(nav, was, now, nav.opens); was = now }
  store.subscribe(read)
  read()
  /// All that `id`'s screens are drawn from, as text.
  const drawn = id => {
    const state = store.read(), ids = [...needLines(state, id), ...agentIds(state, id), ...boardView('active', id)(state), ...threadView(orchestratorTerminal(state, id), id)(state).lines]
    const said = ids.map(line => line.replace(/^\^|^\w+:/, '')).map(each => `${each} ${['row', 'need', 'agent', 'ticket'].map(kind => JSON.stringify(state.server[kind].byId.get(each)) ?? '').join()}`)
    return [...said, draftOf(id)(state).text ?? '', JSON.stringify(nav.spaces[id])].join('\n')
  }
  const own = { a: /need-a|agent-a|a-1|a row|for a alone|news of a/, b: /need-b|agent-b|b-1|b row|for b alone|news of b/ }
  const apart = when => {
    assert.match(drawn('a'), own.a, when)
    assert.match(drawn('b'), own.b, when)
    assert.doesNotMatch(drawn('a'), own.b, when)
    assert.doesNotMatch(drawn('b'), own.a, when)
  }
  apart('as read')
  const counts = () => ['a', 'b'].map(id => needCountIn(id)(store.read()))
  assert.deepEqual(counts(), [1, 1])

  // Words typed in each, a question, a row and an agent of each, all while the other is on show or coming.
  actions.draft('a', { text: 'for a alone' })
  actions.draft('b', { text: 'for b alone' })
  for (let i = 2; i < 12; i++) {
    for (const id of ['a', 'b']) runner.push({ kind: 'thread', terminal: `o-${id}` }, { row: { put: [row(id, i, `news of ${id}`)] } })
    runner.push({ kind: 'needs' }, { need: { put: [need(`need-${i % 2 ? 'a' : 'b'}${i}`, i % 2 ? 'a' : 'b', { task: `${i % 2 ? 'a' : 'b'}-1` })] } })
    nav = i % 3 ? tapWorkspace(nav, i % 2 ? 'a' : 'b') : swipeStrip(toWork(nav), 1)
    await settle()
    apart(`after ${i}`)
  }
  assert.deepEqual(counts(), [6, 6])
  assert.deepEqual(chatRows(store.read(), [], []).map(({ id, line }) => [id, line]), [['a', 'a says'], ['b', 'b says']])

  // An answer in one takes its own, and no word typed in the other.
  await actions.answer('need-a', { send: 'yes' })
  runner.push({ kind: 'needs' }, { need: { drop: ['need-a'] } })
  await settle()
  assert.deepEqual(counts(), [5, 6])
  assert.equal(draftOf('b')(store.read()).text, 'for b alone')

  // A notification of one leads to that one, whichever is on show, and one about both to neither's list.
  const notice = (...workspaces) => ({ runner: 'r', kind: 'needs', count: workspaces.length, items: workspaces.map((workspace, i) => ({ id: `n${i}`, workspace, ticket: `${workspace}-1` })) })
  assert.equal(goes(notice('b'), 'needs_you').link.workspace, 'b')
  assert.equal(goes(notice('b', 'b'), 'needs_you').link.workspace, 'b')
  assert.deepEqual(goes(notice('a', 'b'), 'needs_you').link, { workspace: null, thing: { kind: 'workspaces' } })
  glacier.dispose()
})

test('a workspace left stays as a copy: its words are there the moment it is opened again, then live', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const runner = busy(), glacier = nativeGlacier(runner), { store, sync } = glacier
  const many = Array.from({ length: NEWEST + 50 }, (_, i) => row('a', i))
  runner.push({ kind: 'thread', terminal: 'o-a' }, { row: { put: many } })
  sync.want({ kind: 'needs' })
  const leave = topicsOf('a').map(topic => sync.want(topic))
  await settle()
  leave.forEach(stop => stop())
  for (const topic of topicsOf('b')) sync.want(topic)
  await settle()
  t.mock.timers.tick(60_000)
  const lines = () => threadView('o-a', 'a')(store.read()).lines.filter(line => line.startsWith('a-r'))
  assert.equal(store.read().topics['thread:o-a'].status, 'aside')
  assert.equal(lines().length, NEWEST, 'the newest of it')
  assert.equal(lines().at(-1), `a-r${NEWEST + 49}`)
  assert.equal(writesHeld(store.read()), false, 'and it holds no answer up')
  // Said meanwhile, and not heard.
  runner.push({ kind: 'thread', terminal: 'o-a' }, { row: { put: [row('a', 999, 'while away')] } })
  // Opened again: the words are there before the runner has said anything.
  topicsOf('a').forEach(topic => sync.want(topic))
  assert.equal(lines().length, NEWEST)
  await settle()
  assert.equal(store.read().topics['thread:o-a'].status, 'live')
  assert.deepEqual([lines().length, lines().at(-1)], [NEWEST + 51, 'a-r999'])
  // An agent's thread is no chat, and goes.
  runner.push({ kind: 'thread', terminal: 't-a' }, { row: { put: [{ ...row('a', 1), id: 'other', thread: 't-a' }] } })
  const stop = sync.want({ kind: 'thread', terminal: 't-a' })
  await settle()
  stop()
  t.mock.timers.tick(60_000)
  assert.equal(store.read().topics['thread:t-a'], undefined)
  glacier.dispose()
})

test('the next launch has every workspace\'s chat at once, and only the one on show holds the writes', async () => {
  const runner = busy(), glacier = nativeGlacier(runner), { store, sync } = glacier
  runner.push({ kind: 'thread', terminal: 'o-b' }, { row: { put: [{ ...row('b', 2), kind: 'tool', detail: { name: 'Bash', result: 'long' } }] } })
  for (const topic of [{ kind: 'chats' }, { kind: 'needs' }, ...topicsOf('a'), ...topicsOf('b')]) sync.want(topic)
  await settle()
  let text = null
  const source = { status: { state: 'live' }, workspace: 'a', workspaces: [{ id: 'a' }, { id: 'b' }], onStatus: () => () => {} }
  const kept = keeper({ store, source, had: null, write: now => { text = now }, forget() {}, now: () => 5, after: () => () => {} })
  kept.flush()
  const lists = readKept(text)
  assert.deepEqual(Object.keys(lists.topics).sort(), ['agents:a', 'agents:b', 'board:a', 'chats', 'needs', 'thread:o-a', 'thread:o-b'])
  assert.ok(!text.includes('long'), 'what a tool said is not written down')

  const next = nativeGlacier(new MemoryRunner())
  restore(next.store, lists)
  const state = next.store.read()
  for (const id of ['a', 'b']) assert.ok(threadView(orchestratorTerminal(state, id), id)(state).lines.includes(`${id}-r1`), id)
  assert.deepEqual(['agents:a', 'agents:b', 'thread:o-b'].map(key => state.topics[key].status), ['resyncing', 'aside', 'aside'])
  assert.equal(writesHeld(state), true)
  next.store.topic('agents:a', { status: 'live', cursor: 'c' })
  next.store.topic('needs', { status: 'live', cursor: 'c' })
  assert.equal(writesHeld(next.store.read()), false)
  // One that the runner no longer names leaves nothing.
  source.workspaces = [{ id: 'a' }]
  kept.flush()
  assert.ok(!text.includes('o-b'))
  kept.stop()
  glacier.dispose()
  next.dispose()
})

/// A keeper over a store of one value, as the phone's.
const shelf = (value = null) => ({ get: () => value, set: next => { value = next }, said: () => value })

test('each workspace opens as it was left, after the app was closed', () => {
  const kept = shelf()
  let s = launch({ workspaces: ['a', 'b'], last: 'a', columns: 1 })
  s = scrolledIn(tapRow(tapTab(toWork(s), 'board'), { kind: 'ticket', id: 'a-1' }), 'a', 'board', { line: 'a-7', into: 0.25 })
  s = searches(type(s, 'chat', 'secret words'), 'a', 'relay')
  s = scrolledIn(tapWorkspace(s, 'b'), 'b', 'chat', { line: 'b-r3', into: 0.5 })
  const write = new PlacesKeeper(kept).keeps('r1')
  write({ full: true, spaces: s.spaces, pins: ['b'], tabs: { a: 'done' } })
  assert.doesNotMatch(kept.said(), /secret/, 'the words are the drafts\' to keep')

  const had = new PlacesKeeper(kept).of('r1')
  assert.deepEqual([had.full, had.pins, had.tabs], [true, ['b'], { a: 'done' }])
  // The runner names them only after the app has opened on its last one.
  let next = namedNow(launch({ workspaces: ['a'], last: 'a', columns: 1, kept: had }), ['b', 'a'], 'a', 'w', had.spaces)
  assert.deepEqual([next.at, next.order, next.spaces.b.chat], ['a', ['b', 'a'], { line: 'b-r3', into: 0.5 }])
  next = toWork(next)
  assert.deepEqual([next.spaces.a.place, openIn(next, 'board').item.id, next.spaces.a.lists.board.spot, next.spaces.a.typed], ['board', 'a-1', { line: 'a-7', into: 0.25 }, { search: 'relay' }])
  assert.deepEqual(new PlacesKeeper(kept).of('r2'), NO_PLACES, 'another runner\'s are its own')
})

test('kept places are the account\'s, go at Sign Out, and nothing that can\'t be read stops the app', () => {
  const kept = shelf(), places = new PlacesKeeper(kept)
  places.claim('me')
  const write = places.keeps('r1'), now = { full: false, spaces: {}, pins: ['a'], tabs: {} }
  write(now)
  places.claim('me')
  assert.deepEqual(places.of('r1').pins, ['a'])
  places.claim('other')
  assert.deepEqual(places.of('r1'), NO_PLACES)
  write({ ...now, pins: ['b'] })
  assert.deepEqual(places.of('r1'), NO_PLACES, 'what was on its way for the first account is dropped')
  places.forget()
  assert.equal(kept.said(), '')
  for (const text of ['{', 'null', '[]', '{"v":1,"runners":{"r1":{"spaces":{"a":{"place":"needs"}},"pins":[]}}}', '{"v":1,"runners":{"r1":{"pins":3}}}']) assert.deepEqual(new PlacesKeeper(shelf(text)).of('r1').spaces, {}, text)
  const locked = new PlacesKeeper({ get() { throw new Error('locked') }, set() { throw new Error('locked') } })
  assert.deepEqual(locked.of('r1'), NO_PLACES)
  locked.keeps('r1')(now)
})

test('a list of workspaces that comes again in the same order moves nothing, and a new one has its own place', () => {
  const s = launch({ workspaces: ['a', 'b'], last: 'a', columns: 2 })
  assert.equal(namedNow(s, ['a', 'b'], 'a', 'w'), s)
  const sorted = namedNow(s, ['b', 'a'], 'a', 'w')
  assert.deepEqual([sorted.at, sorted.order], ['a', ['b', 'a']])
  assert.equal(sorted.spaces.a, s.spaces.a)
  assert.deepEqual(namedNow(s, ['c', 'a', 'b'], 'a', 'w').spaces.c.level, 'chat')
  assert.deepEqual(namedNow(launch({ workspaces: ['w'], last: 'w', columns: 1 }), [], 'w', 'w').order, ['w'], 'with none named the app stays where its account is')
})
