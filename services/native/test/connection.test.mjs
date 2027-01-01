// What the screens in daily use say while the runner isn't connected (ov-2111):
// The runner's own sentence, Connect where the person is waited for, and no
// spinner once a try has failed. How it is drawn is reports/ov-2104's
// app-walk.mjs, in its `sleep`, `offline` and `week` flows.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { saysStatus } from '../src/account/words.ts'
import { saidOf } from '../src/connection.ts'
import { nativeGlacier } from '../src/glacier.ts'
import { connectRunner } from '../src/runner/link.ts'

const settle = () => new Promise(done => setImmediate(done))

test('connected, or on the stand-in runner, no line is drawn', () => {
  for (const status of [null, { state: 'live', workspaces: [] }, { state: 'closed' }]) assert.deepEqual(saidOf(status), { line: null, waits: false, spins: true })
})

test('every other state has The runner\'s own sentence, and Connect only where the person is waited for', () => {
  for (const [status, waits, spins] of [
    [{ state: 'signing-in' }, false, true],
    [{ state: 'dialing', tries: 1 }, false, true],
    [{ state: 'dialing', tries: 2, why: 'signaling' }, false, false],
    [{ state: 'lost', why: 'lost', retryMs: 1000 }, false, false],
    [{ state: 'lost', why: 'key_locked', retryMs: 1000 }, true, false],
    [{ state: 'stopped', why: 'passkey_needed' }, true, false],
    [{ state: 'stopped', why: 'signaling' }, true, false],
    [{ state: 'refused', why: 'x' }, false, false],
  ]) assert.deepEqual(saidOf(status), { line: saysStatus(status), waits, spins }, JSON.stringify(status))
  assert.equal(saidOf({ state: 'stopped', why: 'passkey_needed' }).line, 'This phone has no current key for the runner. Connect to use your passkey.')
  assert.equal(saidOf({ state: 'dialing', tries: 1 }).line, 'Connecting…')
  assert.equal(saidOf({ state: 'dialing', tries: 2, why: 'signaling' }).line, 'Far Cooler’s relay couldn’t be reached. Connecting…')
})

test('nothing spins from the first failure until the runner is back, or the person asks', async () => {
  const due = []
  let fails = true
  let stops = false
  const seen = []
  const connection = connectRunner({
    core: { call: async () => 'null' }, connect() {}, after: run => { due.push(run); return () => {} }, stops: () => stops,
    dial: async () => { if (fails) throw new Error('signaling'); return { link: 1, workspaces: [{ id: 'w1' }] } },
  })
  const now = () => saidOf(connection.status)
  connection.onStatus(() => seen.push([connection.status.state, now().spins]))
  assert.equal(now().spins, true, 'the first try')
  await settle()
  due.shift()()
  await settle()
  assert.deepEqual(seen.splice(0), [['lost', false], ['dialing', false], ['lost', false]])
  // It stops for the person, whose press is a new first try, with nothing said of the last.
  stops = true
  due.shift()()
  await settle()
  seen.length = 0
  fails = false
  connection.again()
  assert.equal(now().line, 'Connecting…')
  await settle()
  assert.deepEqual(seen, [['dialing', true], ['live', true]])
  // Lost after that, the dial that follows still says so.
  connection.hear(1, '{"kind":"lost"}')
  due.shift()()
  assert.equal(now().line, 'The connection to the runner was lost. Connecting…')
  assert.equal(now().spins, false)
  connection.dispose()
})

test('an answer that didn\'t reach the runner says so until it is connected again; the runner\'s own refusal stays', async () => {
  const runner = new MemoryRunner()
  const need = id => ({ id, v: 1, runner: '', group: 'yours', groupTitle: 'For you', groupOrder: 0, rank: 0, key: '', title: id, about: '', body: id, counted: true, glyph: 'ask', since: 0, answers: [] })
  runner.push({ kind: 'needs' }, { need: { put: [need('a'), need('b')] } })
  runner.onWrite = async ({ need }) => { throw Object.assign(new Error(need === 'a' ? 'closed' : 'refused'), need === 'a' ? {} : { code: 'conflict' }) }
  const glacier = nativeGlacier(runner)
  const release = glacier.sync.want({ kind: 'needs' })
  await settle()
  for (const id of ['a', 'b']) assert.equal(await glacier.actions.answer(id, { how: 'send', sends: { ask: id, terminal: 't', option: 'yes' } }), false)
  const refused = () => glacier.store.read().ui.refused.map(each => each.need)
  assert.deepEqual(refused(), ['a', 'b'])
  glacier.connected(true)
  assert.deepEqual(refused(), ['b'])
  assert.equal(glacier.store.read().server.need.byId.size, 2, 'both items are still listed')
  release()
  glacier.dispose()
})

test('a list already read stays however long nobody looks at it while the runner is away, and is let go as before once it is back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const board = { kind: 'board', workspace: 'w' }
  const ticket = { kind: 'ticket', id: 't1' }
  const runner = new MemoryRunner()
  runner.push(board, { ticket: { put: [{ id: 't1', v: 1, key: 'ov-1', title: 'One', group: 'next', since: 0, rank: 0 }] } })
  const glacier = nativeGlacier(runner)
  const { sync, store } = glacier
  const held = () => [store.read().topics['board:w']?.status, store.read().server.ticket.byId.size]
  glacier.connected(true)
  sync.want(board)()
  await settle()
  // Left just before the loss, and away for longer than a topic lingers.
  t.mock.timers.tick(29_000)
  glacier.connected(false)
  t.mock.timers.tick(600_000)
  assert.deepEqual(held(), ['live', 1], 'its linger ran out during the loss')
  // Looked at again, and left again, all with no connection.
  sync.want(board)()
  t.mock.timers.tick(600_000)
  assert.deepEqual(held(), ['live', 1], 'left during the loss')
  assert.equal(runner.opens, 1)
  // Something never read has nothing to keep.
  const silent = runner.open
  runner.open = () => () => {}
  sync.want(ticket)()
  t.mock.timers.tick(30_000)
  assert.deepEqual(Object.keys(store.read().topics), ['board:w'])
  runner.open = silent
  // Back: read again with the rest, then let go after a whole linger, unless someone looks.
  glacier.connected(true)
  t.mock.timers.tick(29_999)
  assert.deepEqual(held(), ['live', 1])
  const release = sync.want(board)
  t.mock.timers.tick(60_000)
  assert.deepEqual(held(), ['live', 1])
  release()
  t.mock.timers.tick(30_000)
  // Put aside: out of the state, with a copy for when someone looks again (ov-2246), and the runner is no longer asked.
  assert.deepEqual([...held(), store.held('board:w').ticket.put.length], ['aside', 0, 1])
  // Nobody came back to it: put aside a linger after the connection.
  sync.want(board)()
  await settle()
  glacier.connected(false)
  t.mock.timers.tick(60_000)
  glacier.connected(true)
  t.mock.timers.tick(29_999)
  assert.deepEqual(held(), ['live', 1])
  t.mock.timers.tick(1)
  assert.deepEqual([...held(), store.held('board:w').ticket.put.length], ['aside', 0, 1])
  glacier.dispose()
})
