// The navigator made to follow the app's navigation model, and the model told of what the navigator and the runner's lists
// did (ov-2243): src/wiring/routes.ts and known.ts. That the app then shows it is scripts/nav-walk.mjs's and
// test/tab-frame.test.mjs's.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { back, follow as link, launch, levelOf, needsNow, openIn, pickWorkspace, shown, tapRow, tapStrip, tapTab, toWork, turn } from '@farcooler/glacier-core/select/navigation'
import { needCountIn, needLines, unsureIn } from '@farcooler/glacier-core/select/needs'
import { questionLines } from '@farcooler/glacier-core/select/thread'
import { initialState, Store } from '@farcooler/glacier-core/store/store'
import { asking } from '../src/wiring/asking.ts'
import { known, namedNow, unnamedIn } from '../src/wiring/known.ts'
import { follow, heard } from '../src/wiring/routes.ts'

const work = columns => toWork(launch({ workspaces: ['w'], last: 'w', columns, kept: { full: true, spaces: {} } }))
const tabs = (index = 0) => ({ index, routes: ['NeedsTab', 'BoardTab', 'LandingsTab', 'HomeTab'].map(name => ({ key: name, name })) })
const ticket = id => ({ kind: 'ticket', id })
const board = state => state.routes[1].state

test('a page opened on a list that is there has a key of its own, and the list keeps its', () => {
  const on = tapTab(work(1), 'board'), state = { ...tabs(1) }
  state.routes[1] = { ...state.routes[1], state: { key: 'stack', stale: false, index: 0, routes: [{ key: 'list', name: 'Board' }] } }
  const next = follow(tapRow(on, ticket('t1')), state)
  const [list, page] = board(next).routes
  assert.equal(list.key, 'list')
  assert.deepEqual([page.name, page.params, board(next).index], ['Ticket', { id: 't1' }, 1])
  // Without one its page is taken for one that always shows, and its list isn't put back after another tab (on-show.ts).
  assert.ok(page.key)

  // Another ticket takes its place and its key, so nothing slides in.
  const other = follow(tapRow(tapRow(on, ticket('t1')), ticket('t2')), next)
  assert.deepEqual([board(other).routes.length, board(other).routes[1].key, board(other).routes[1].params], [2, page.key, { id: 't2' }])
  // And a page made anew is another.
  const again = follow(tapRow(on, ticket('t1')), follow(back(tapRow(on, ticket('t1'))), next))
  assert.notEqual(board(again).routes[1].key, page.key)
})

test('nothing is asked of a navigator that shows it already', () => {
  const s = tapRow(tapTab(work(1), 'board'), ticket('t1')), state = follow(s, tabs(0))
  assert.equal(state.index, 1)
  assert.equal(follow(s, state), null)
  assert.equal(follow(tapStrip(s), state), null, 'the chat over the work moves no page')
})

test('a tab that was never on show is given its page as it comes on show, and not before', () => {
  // Two lists were left with something open, and the app opens again.
  const s = tapRow(tapTab(tapRow(tapTab(work(2), 'landings'), { kind: 'landing', id: 'l1', ticket: null }), 'board'), ticket('t1'))
  const state = follow(s, tabs(0))
  assert.deepEqual([state.index, board(state).routes[1].name, state.routes[2].state], [1, 'Ticket', undefined])
  assert.equal(follow(s, state), null, 'and nothing more is asked')
  const next = follow(tapTab(s, 'landings'), state)
  assert.equal(next.routes[2].state.routes[1].name, 'Landing')
})

test('the system\'s own tab, and its Back, move the model', () => {
  const s = tapRow(tapTab(work(1), 'board'), ticket('t1')), state = follow(s, tabs(0))
  assert.equal(heard(s, state), s)
  assert.equal(shown(heard(s, { ...state, index: 2 })).tab, 'landings')
  const closed = { ...state, routes: state.routes.map((tab, i) => i === 1 ? { ...tab, state: { index: 0, routes: tab.state.routes.slice(0, 1) } } : tab) }
  assert.equal(openIn(heard(s, closed), 'board'), null)
  // With two columns there is no page over the list for the system to close.
  const two = turn(s, 2)
  assert.equal(heard(two, closed), two)
})

const need = (id, more = {}) => ({ id, v: 1, workspace: 'w', task: `t-${id}`, rank: Number(id.slice(1)), counted: true, ...more })
const store = (needs, { ui = {}, cursor = 'c' } = {}) => ({
  server: { need: { byId: new Map(needs.map(each => [each.id, each])) }, agent: { byId: new Map() }, landingRow: { byId: new Map() }, page: { byId: new Map() }, row: { byId: new Map() }, seat: { byId: new Map() }, chat: { byId: new Map() } },
  topics: { needs: { status: 'live', cursor, more: null } }, ui: { drafts: {}, replies: {}, ...ui },
})

test('what waits is the workspace\'s own', () => {
  const s = known(work(2), null, store([need('n2'), need('n1'), need('n0', { workspace: 'other' })]), 0)
  assert.deepEqual(s.spaces.w.waiting.map(({ id }) => id), ['n1', 'n2'])
  assert.equal(openIn(s, 'needs').item.id, 'n1', 'the first is beside the list')
})

test('a question that leaves the list while its page is open is gone, and a new one opened from its notice is not', () => {
  const both = store([need('n1'), need('n2')])
  const open = tapRow(known(work(1), null, both, 0), { kind: 'need', id: 'n1', ticket: 't-n1' })
  assert.equal(openIn(known(open, both, store([need('n2')]), 0), 'needs').gone, true)
  const newer = tapRow(needsNow(work(1), 'w', [], 0), { kind: 'need', id: 'n9', ticket: 't-n9' })
  const read = store([need('n2')])
  assert.equal(openIn(known(newer, null, read, newer.opens - 1), 'needs').gone, false, 'that read had begun before')
})

test('an engine step whose steps are still being read hasn\'t gone, and one that ended has (ov-2237)', () => {
  const agents = (ids, partial) => { const now = store([]); return {
    ...now, server: { ...now.server, agent: { byId: new Map(ids.map(id => [id, { id, terminal: id, workspace: 'w', step: true }])) } },
    topics: { ...now.topics, 'agents:w': { status: 'live', cursor: 'c', more: null, partial } },
  } }
  const was = agents(['s1']), s = tapRow(tapTab(work(1), 'home'), { kind: 'agent', id: 's1', ticket: 't1' }, { agent: null })
  assert.equal(openIn(known(s, was, agents([], true), 0), 'home').gone, false)
  assert.equal(openIn(known(s, was, agents([]), 0), 'home').gone, true)
})

test('typing in the question that opened by itself opens it', () => {
  const was = store([need('n1')]), s = known(work(2), null, was, 0)
  assert.equal(openIn(turn(s, 1), 'needs'), null)
  const now = { ...was, ui: { drafts: {}, replies: { n1: 'the small one' } } }
  assert.equal(openIn(turn(known(s, was, now, 0), 1), 'needs').item.id, 'n1')
})

/// The app's own store, with Needs you read, and what the app makes of each change to it, as place.ts tells the model.
function told(needs, columns, at = 'a') {
  const store = new Store(initialState())
  let s = toWork(launch({ workspaces: ['a', 'b'], last: at, columns })), was = null
  const read = () => { const now = store.read(); s = known(s, was, now, s.opens); was = now }
  const topic = (key, put) => { store.batch(() => { store.replace(key, put); store.topic(key, { status: 'live', cursor: 'c', more: null }) }); read() }
  topic('needs', { need: { put: needs } })
  return {
    store, agents: (workspace, ...put) => topic(`agents:${workspace}`, { agent: { put: put.map(each => ({ v: 1, workspace, ...each })) } }),
    unread: workspace => { store.release(`agents:${workspace}`); read() },
    does: change => (s = change(s)), get s() { return s }, open: () => openIn(s, 'needs')?.item.id ?? null,
    lists: workspace => [needLines(store.read(), workspace).map(line => line.replace('^', '')), needCountIn(workspace)(store.read())],
  }
}
const asks = (id, terminal, more = {}) => ({
  id, v: 1, workspace: 'b', runner: '', group: 'yours', rank: Number(id.at(-1)), since: 1, terminal,
  answers: [{ id: 'yes', title: 'Yes', press: { how: 'ask', ask: id, option: 'yes' } }], ...more,
})
/// Nothing can be sent for it: it waits at a prompt in its terminal, didn't start, or its last turn failed.
const blocked = (id, terminal) => asks(id, terminal, { answers: [{ id: 'open', title: 'Open', press: { how: 'open', terminal } }] })
const seat = { id: 'seat', terminal: 'seat', orchestrator: true }, builder = { id: 'builder', terminal: 'builder' }

test('a workspace picked before its agents are read stays on its work, whoever asked its first question', () => {
  for (const columns of [1, 2]) {
    const app = told([asks('n1', 'seat'), asks('n2', 'builder')], columns)
    app.agents('a')
    app.does(s => pickWorkspace(s, 'b'))
    assert.deepEqual([app.open(), app.lists('b'), unsureIn('b')(app.store.read())], [null, [[], 0], true], 'nothing is known of either')
    app.agents('b', seat, builder)
    assert.equal(levelOf(app.s), 'work')
    assert.deepEqual([app.open(), app.lists('b'), unsureIn('b')(app.store.read())], [columns === 2 ? 'n2' : null, [['n2'], 1], false])

    // One on a ticket is known for a row at once.
    const other = told([asks('n1', 'seat'), asks('n3', 'builder', { task: 't3' })], columns)
    other.does(s => pickWorkspace(s, 'b'))
    assert.deepEqual([other.open(), other.lists('b')], [columns === 2 ? 'n3' : null, [['n3'], 1]])
    other.agents('b', seat)
    assert.deepEqual([levelOf(other.s), other.open()], ['work', columns === 2 ? 'n3' : null])
  }
})

test('a workspace whose agents were let go keeps the question that was open, and the chat isn\'t opened by coming back', () => {
  for (const columns of [1, 2]) {
    const app = told([asks('n1', 'seat'), asks('n2', 'builder')], columns, 'b')
    app.agents('b', seat, builder)
    app.does(s => tapRow(s, { kind: 'need', id: 'n2', ticket: null }))
    app.does(s => pickWorkspace(s, 'a'))
    app.unread('b')
    app.does(s => pickWorkspace(s, 'b'))
    assert.deepEqual([app.open(), openIn(app.s, 'needs').gone], ['n2', false])
    app.agents('b', seat, builder)
    assert.deepEqual([levelOf(app.s), app.open(), openIn(app.s, 'needs').gone], ['work', 'n2', false])
  }
})

test('the orchestrator\'s question opened by its notification is asked in the chat once its agents are read', () => {
  for (const columns of [1, 2]) {
    const app = told([asks('n1', 'seat')], columns)
    app.does(s => link(s, { workspace: 'b', thing: { kind: 'need', id: 'n1', ticket: null } }))
    assert.equal(app.open(), 'n1')
    app.agents('b', seat)
    assert.deepEqual([app.s.at, levelOf(app.s)], ['b', 'chat'])
  }
})

test('what the orchestrator can only be opened for is a row that counts, as its chat has no line for it', () => {
  for (const columns of [1, 2]) {
    const app = told([blocked('n1', 'seat'), asks('n2', 'seat')], columns)
    const says = () => [app.lists('b'), unsureIn('b')(app.store.read()), questionLines(app.store.read(), 'b')]
    app.does(s => pickWorkspace(s, 'b'))
    // Its agents say nothing of where it goes, so it doesn't wait for them.
    assert.deepEqual([app.open(), says()[0]], [columns === 2 ? 'n1' : null, [['n1'], 1]])
    app.agents('b', seat)
    assert.deepEqual([app.open(), ...says()], [columns === 2 ? 'n1' : null, [['n1'], 1], false, ['need:n2']])
    // Each of what waits is a row or a line of the chat, and never both.
    assert.deepEqual(app.s.spaces.b.waiting.map(({ id, orchestrator }) => [id, !!orchestrator]), [['n1', false], ['n2', true]])

    // Its notification opens it, and it stays open once the agents are read.
    const tapped = told([blocked('n1', 'seat')], columns)
    tapped.does(s => link(s, { workspace: 'b', thing: { kind: 'need', id: 'n1', ticket: null } }))
    tapped.agents('b', seat)
    assert.deepEqual([tapped.s.at, levelOf(tapped.s), tapped.open()], ['b', 'work', 'n1'])
    tapped.does(s => link(s, { workspace: 'b', thing: { kind: 'need', id: 'n1', ticket: null } }))
    assert.deepEqual([levelOf(tapped.s), tapped.open()], ['work', 'n1'])
  }
})

test('what was done before the runner named a workspace is its first\'s, and one that goes takes its own with it', () => {
  for (const columns of [1, 2]) {
    const early = tapRow(tapTab(toWork(launch({ workspaces: ['w'], last: 'w', columns })), 'board'), ticket('t1'))
    const named = namedNow(early, ['w1'], 'w1', 'w')
    assert.deepEqual([named.at, named.order, openIn(named, 'board').item.id], ['w1', ['w1'], 't1'])
    // Removed, and another made, before the app dialed again.
    // The one on show is gone: Workspaces says which there are, and none of them opens by itself (ov-2246).
    const next = namedNow(named, ['w2'], 'w2', 'w')
    assert.deepEqual([next.at, levelOf(next), next.order, Object.keys(next.spaces)], [null, 'workspaces', ['w2'], ['w2']])
    assert.ok(!JSON.stringify(next).includes('t1'))
  }
})

test('a question of a workspace the runner hasn\'t named names it', () => {
  const state = store([need('n1'), need('n2', { workspace: 'new' }), need('n3', { workspace: 'new' }), need('n4', { workspace: undefined }), need('n5', { workspace: 'far', runner: 'other' })])
  assert.deepEqual(unnamedIn(state, [{ id: 'w' }]), ['new'])
  assert.deepEqual(unnamedIn(state, [{ id: 'w' }, { id: 'new' }]), [])
  // And so does one that Workspaces has a row of.
  state.server.chat.byId.set('made', { id: 'made' })
  assert.deepEqual(unnamedIn(state, [{ id: 'w' }]), ['new', 'made'])
})

test('Ask starts the message with its ticket once, in place of the one it put there, and keeps every other word', () => {
  for (const [says, ...of] of [
    ['ov-1 ', '', 'ov-1'], ['ov-1 why?', 'why?', 'ov-1'], ['ov-1 why?', 'ov-1 why?', 'ov-1', 'ov-1'], ['ov-2 why?', 'ov-1 why?', 'ov-2', 'ov-1'],
    // Kept from the last launch, or typed.
    ['ov-1 why?', 'ov-1 why?', 'ov-1'], ['ov-1 ', 'ov-1', 'ov-1'], ['ov-2 ov-1 why?', 'ov-1 why?', 'ov-2'],
    // Another ticket's key that only starts alike.
    ['ov-1 ov-12 why?', 'ov-12 why?', 'ov-1', 'ov-1'], ['ov-2 my own', 'my own', 'ov-2', 'ov-1'],
  ]) assert.equal(asking(...of), says)
})
