// The navigator made to follow the app's navigation model, and the model told of what the navigator and the runner's lists
// did (ov-2243): src/wiring/routes.ts and known.ts. That the app then shows it is scripts/nav-walk.mjs's and
// test/tab-frame.test.mjs's.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { back, launch, needsNow, openIn, shown, tapRow, tapStrip, tapTab, toWork, turn } from '@farcooler/glacier-core/select/navigation'
import { known } from '../src/wiring/known.ts'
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
  server: { need: { byId: new Map(needs.map(each => [each.id, each])) }, agent: { byId: new Map() }, landingRow: { byId: new Map() }, page: { byId: new Map() }, row: { byId: new Map() }, seat: { byId: new Map() } },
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

test('typing in the question that opened by itself opens it', () => {
  const was = store([need('n1')]), s = known(work(2), null, was, 0)
  assert.equal(openIn(turn(s, 1), 'needs'), null)
  const now = { ...was, ui: { drafts: {}, replies: { n1: 'the small one' } } }
  assert.equal(openIn(turn(known(s, was, now, 0), 1), 'needs').item.id, 'n1')
})
