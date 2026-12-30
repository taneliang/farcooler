// A message sent while the link is down waits and goes once (ov-2239): over glacier-core's own transport and actions,
// with a stand-in link and a stand-in runner that types a key once, as the daemon does. And the two things beside it:
// the app looks at its link each second while in front, and a loss that mends within three seconds is never said.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PushTransport } from '@farcooler/glacier-core/protocol/push'
import { initialState, Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { lateLine, QUIET_MS } from '../src/connection.ts'
import { LOOK_MS, lookWhileFront } from '../src/runner/link.ts'

const settle = () => new Promise(done => setImmediate(done))

/// A runner that types each key once, or every message when `once` is false.
function runner(once = true) {
  const typed = [], had = new Set()
  /// A link to it. `drop`: the write arrives or doesn't, and no answer comes back.
  const link = (drop = null) => ({
    subscribe(heard) { this.say = heard }, limits: () => ({ images: true, files: true, each: 1, total: 1, once }),
    async write({ text, key }) {
      if (drop !== 'before' && !(once && had.has(key))) { typed.push(text); had.add(key) }
      if (drop) throw new Error('disconnected')
    },
  })
  return { typed, link }
}

function app() {
  const due = []
  const transport = new PushTransport({ after: run => { due.push(run); return () => due.splice(due.indexOf(run), due.includes(run) ? 1 : 0) } })
  const actions = new Actions(new Store(initialState()), transport)
  const said = { waiting: [], unsure: false }
  const send = () => actions.say('t', 'Test', [], [], () => { said.unsure = true }, on => said.waiting.push(on))
  return { transport, send, said, later: () => due.shift()?.() }
}
const lose = (link, transport) => { link.say(JSON.stringify({ kind: 'lost' })); assert.equal(transport.linked(), null) }

test('a message sent while the link is down waits, and goes once when it is back', async () => {
  const { typed, link } = runner()
  const { transport, send, said } = app()
  const first = link()
  transport.connect(first)
  lose(first, transport)
  const sent = send()
  await settle()
  assert.deepEqual([typed, said.waiting], [[], [true]])
  transport.connect(link())
  assert.equal(await sent, null)
  assert.deepEqual([typed, said.waiting.at(-1), said.unsure], [['Test'], false, false])
})

for (const drop of ['before', 'after']) {
  test(`a first try lost ${drop} it arrived is typed once`, async () => {
    const { typed, link } = runner()
    const { transport, send, said } = app()
    const first = link(drop)
    transport.connect(first)
    const sent = send()
    await settle()
    // The write failed before the loss was heard.
    lose(first, transport)
    await settle()
    assert.equal(said.waiting.at(-1), true)
    transport.connect(link())
    assert.equal(await sent, null)
    assert.deepEqual(typed, ['Test'])
  })
}

test('a runner that would type it twice is not asked twice', async () => {
  const { typed, link } = runner(false)
  const { transport, send, said } = app()
  transport.connect(link('after'))
  assert.equal(await send(), 'disconnected')
  assert.deepEqual([typed, said.unsure], [['Test'], true])
})

test('a connection that stays up and never answers is given up, and may have sent it', async () => {
  const { typed, link } = runner()
  const { transport, send, said, later } = app()
  transport.connect(link('after'))
  let came
  void send().then(word => { came = word })
  for (let i = 0; i < 10 && came === undefined; i++) { await settle(); later() }
  assert.deepEqual([came, typed, said.unsure], ['disconnected', ['Test'], true])
})

test('the app looks at its link each second, only while in front', () => {
  const calls = []
  let away = false, link = null, tick
  lookWhileFront({ call: async (call, arg) => calls.push([call, arg]) }, () => link, () => away, (run, ms) => { assert.equal(ms, LOOK_MS); tick = run; return () => {} })
  tick()
  link = 3
  tick()
  away = true
  tick()
  assert.deepEqual(calls, [['linkLook', '{"link":3}']])
})

test('a loss that mends within three seconds is never said, and a longer one is', () => {
  let timer = null, told = 0
  const late = lateLine((run, ms) => { assert.equal(ms, QUIET_MS); timer = run; return () => { timer = null } }, () => told++)
  late.say(true)
  late.say(true)
  late.say(false)
  assert.deepEqual([timer, late.due(), told], [null, false, 0])
  late.say(true)
  timer()
  assert.deepEqual([late.due(), told], [true, 1])
  late.say(false)
  assert.equal(late.due(), false)
})
