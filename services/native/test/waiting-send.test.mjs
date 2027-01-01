// A message sent while the link is down waits and goes once (ov-2239): over glacier-core's own transport and actions,
// with a stand-in link and a stand-in runner that types a key once, as the daemon does. And the two things beside it:
// the app looks at its link each second while in front, and a loss that mends within three seconds is never said.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as outgoing from '@farcooler/glacier-core/select/outgoing'
import { PushTransport } from '@farcooler/glacier-core/protocol/push'
import { initialState, Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { Pasted } from '@farcooler/glacier-core/select/pasted'
import { draftOf } from '@farcooler/glacier-core/select/thread'
import * as words from '../src/account/words.ts'
import * as connection from '../src/connection.ts'
import { lateLine, QUIET_MS } from '../src/connection.ts'
import { LOOK_MS, lookWhileFront } from '../src/runner/link.ts'
import { load } from './load.mjs'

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
  late.say('lost')
  late.say('lost')
  late.say(null)
  assert.deepEqual([timer, late.due(), told], [null, false, 0])
  late.say('lost')
  timer()
  assert.deepEqual([late.due(), told], [true, 1])
  late.say(null)
  assert.equal(late.due(), false)
})

/// screens/Connection.tsx's line on one screen, over the real `lateLine`: `draw` is given the source's status, and
/// the screen's topic once its list was read, and answers what the line says after that draw and its effects, or null.
function lineOn({ beside = false } = {}) {
  let status, topics = {}, at = 0
  const slots = [], effects = []
  const react = {
    createContext: value => ({ Provider: 'Provider', value }),
    // `SaidBeside` starts false; the other is the connection's.
    useContext: of => of.value === false ? beside : { ...connection.saidOf(status) },
    useRef: current => slots[at++] ??= { current },
    useState: make => slots[at++] ??= [make(), () => {}],
    useReducer: () => slots[at++] ??= [0, () => {}],
    useEffect: (run, deps) => {
      const held = slots[at++] ??= {}
      if (!held.deps || deps.some((dep, i) => dep !== held.deps[i])) effects.push(() => { held.deps = deps; held.stop?.(); held.stop = run() })
    },
  }
  const { Connected } = load('src/screens/Connection.tsx', {
    react, '@react-navigation/native': { useIsFocused: () => true }, 'react-native': { StyleSheet: { create: of => of }, View: 'View' },
    '@farcooler/glacier-core/select/hooks': { useSelector: select => select({ topics }) },
    '@farcooler/glacier-core/select/kept': { keptAt: () => null, writesHeld: () => false },
    '../account/words': words, '../connection': connection, '../shared/text': { Text: 'Text' }, '../shared/theme': { space: {} },
    './header': { BelowHeader: 'BelowHeader', Clear: 'Clear', useClearOfHeader: () => false },
  })
  const render = () => {
    at = 0
    const below = Connected({ topic: 'needs', children: null }).props.children[0]
    return below ? below.props.children.props.says : null
  }
  return (next, list) => {
    status = next
    topics = list ? { needs: list } : {}
    render()
    for (const effect of effects.splice(0)) effect()
    return render()
  }
}

const locked = { state: 'lost', why: 'key_locked', retryMs: 1000 }

// Two columns would each have the line (ov-2345): what was opened beside a list leaves it to the list.
test('a loss is not said again beside a list that says it', () => {
  assert.ok(lineOn()(locked))
  assert.equal(lineOn({ beside: true })(locked), null)
})

test('a line on screen stays through a redial, until the connection is back', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const first of [locked, { state: 'stopped', why: 'refused' }]) {
    const draw = lineOn()
    // Said at once: it waits for the person.
    assert.ok(draw(first))
    const dialing = { state: 'dialing', tries: 2, why: first.why }
    assert.ok(draw(dialing), `${first.state}: gone on the redial`)
    assert.ok(draw(first))
    assert.equal(draw({ state: 'live', workspaces: [] }), null)
    // The next loss starts from no line, and is quiet again.
    assert.equal(draw({ state: 'dialing', tries: 1, why: 'lost' }), null)
  }
})

test('a line that became due by waiting stays through what follows too', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const draw = lineOn(), lost = { state: 'lost', why: 'lost', retryMs: 1000 }
  assert.equal(draw(lost), null)
  t.mock.timers.tick(QUIET_MS)
  assert.ok(draw(lost))
  assert.ok(draw(locked))
  assert.ok(draw({ state: 'dialing', tries: 2, why: 'key_locked' }))
})

test('a move under three seconds is not said by the read that follows it, which has its own time', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const draw = lineOn(), live = { state: 'live', workspaces: [] }
  const read = { cursor: '1', status: 'live' }, reading = { cursor: '1', status: 'resyncing' }
  assert.equal(draw({ state: 'lost', why: 'lost', retryMs: 1000 }, read), null)
  t.mock.timers.tick(1000)
  assert.equal(draw({ state: 'dialing', tries: 1, why: 'lost' }, read), null)
  t.mock.timers.tick(1700)
  assert.equal(draw(live, reading), null)
  t.mock.timers.tick(310)
  assert.equal(draw(live, reading), null)
  t.mock.timers.tick(QUIET_MS - 310)
  assert.equal(draw(live, reading), words.UPDATING)
  assert.equal(draw(live, read), null)
})

test('a message to a ticket\'s agent sent while the link is down says it waits', async () => {
  const { typed, link } = runner()
  const transport = new PushTransport({ after: () => () => {} })
  const store = new Store(initialState())
  const actions = new Actions(store, transport)
  const hooks = { useGlacier: () => ({ actions, store }), useSelector: select => select(store.read()) }
  const react = { createContext: () => ({}), memo: of => of, useCallback: of => of, useMemo: run => run(), useRef: current => ({ current }) }
  const { usePosting } = load('../glacier-core/src/select/compose.ts', { react, './hooks': hooks, './pasted': { Pasted }, './thread': { draftOf } })
  const { TicketComposer } = load('src/shared/Ticket.tsx', {
    react, 'react-native': { StyleSheet: { create: of => of }, View: 'View' }, './web': { WEB: false },
    '@farcooler/glacier-core/select/hooks': hooks, '@farcooler/glacier-core/select/compose': { usePosting },
    '@farcooler/glacier-core/select/outgoing': outgoing,
    '@farcooler/glacier-core/select/thread': { refusedOf: () => null }, '@farcooler/glacier-core/select/ticket': { fill: of => of },
    './look': { look: () => ({}) },
  })
  const first = link()
  transport.connect(first)
  lose(first, transport)
  actions.draft('ticket:x', { text: 'Test' })
  const drawn = TicketComposer({ ticket: 'x', runner: 'r', page: { key: 'ov-1' }, agent: { terminal: 't' }, words: {}, kit: { Composer: 'Composer' }, s: {} })
  drawn.find(each => each?.type === 'Composer').props.compose.submit()
  await settle()
  const draft = () => store.read().ui.drafts['ticket:x']
  const bubbles = () => draft().out.map(({ text, state, waiting }) => [text, state, !!waiting])
  assert.deepEqual([draft().text, bubbles(), typed], ['', [['Test', 'sending', true]], []])
  transport.connect(link())
  await settle()
  assert.deepEqual([bubbles(), typed], [[['Test', 'sent', false]], ['Test']])
})

test('messages sent from the app while the link is down say they wait, and go once each, in order', async () => {
  const { typed, link } = runner()
  const transport = new PushTransport({ after: () => () => {} })
  const store = new Store(initialState())
  const actions = new Actions(store, transport)
  const first = link()
  transport.connect(first)
  lose(first, transport)
  const deliver = (message, unheard, waiting) => actions.say('t', message.text, [], [], unheard, waiting)
  for (const text of ['one', 'two']) actions.post('w', { text }, outgoing.toThread('t'), deliver)
  await settle()
  const out = () => store.read().ui.drafts.w.out.map(({ text, state }) => [text, state])
  assert.deepEqual([out(), outgoing.waitsIn('w')(store.read()), typed], [[['one', 'sending'], ['two', 'sending']], true, []])
  transport.connect(link())
  await settle()
  assert.deepEqual([out(), outgoing.waitsIn('w')(store.read()), typed], [[['one', 'sent'], ['two', 'sent']], false, ['one', 'two']])
})

test('a write nothing carried waits, however often, and is not said to have arrived', async () => {
  const { typed, link } = runner(false)
  const { transport, send, said, later } = app()
  const held = link()
  let old = 8
  const write = held.write
  held.write = async what => { if (old-- > 0) throw Object.assign(new Error('closed'), { unsent: true }); return write(what) }
  transport.connect(held)
  let came
  void send().then(word => { came = word })
  for (let i = 0; i < 20 && came === undefined; i++) { await settle(); later() }
  assert.deepEqual([came, typed, said.unsure], [null, ['Test'], false])
})

test('a message waits for the runner it was written for, and goes to no other', async () => {
  for (const tried of [false, true]) {
    const a = runner(), b = runner()
    const { transport, send, said } = app()
    const first = { ...a.link(tried ? 'before' : null), runner: 'a' }
    transport.connect(first)
    if (!tried) lose(first, transport)
    const sent = send()
    await settle()
    if (tried) lose(first, transport)
    await settle()
    transport.connect({ ...b.link(), runner: 'b' })
    assert.notEqual(await sent, null)
    assert.deepEqual([b.typed, said.waiting.at(-1), said.unsure], [[], false, tried])
  }
})

test('a new link to the same runner takes the waiting message once', async () => {
  const { typed, link } = runner()
  const { transport, send } = app()
  const first = { ...link(), runner: 'a' }
  transport.connect(first)
  lose(first, transport)
  const sent = send()
  await settle()
  transport.connect({ ...link(), runner: 'a' })
  assert.equal(await sent, null)
  assert.deepEqual(typed, ['Test'])
})

test('a terminal is not taken over on another runner', async () => {
  const { transport, send } = app()
  let taken = 0
  const other = { subscribe() {}, runner: 'b', takeOver: async () => { taken++; return true }, write: async () => {} }
  transport.connect({
    subscribe() {}, runner: 'a',
    async write() {
      transport.connect(other)
      throw Object.assign(new Error('busy'), { what: 'writer_busy' })
    },
  })
  assert.equal(await send(), 'writer_busy')
  assert.equal(taken, 0)
})

test('a try too old for the runner to still hold its key is not made again', async t => {
  t.mock.timers.enable({ apis: ['Date'] })
  const { typed, link } = runner()
  const { transport, send, said } = app()
  const first = link('after')
  transport.connect(first)
  const sent = send()
  await settle()
  lose(first, transport)
  t.mock.timers.tick(13 * 60 * 60 * 1000)
  transport.connect(link())
  assert.equal(await sent, 'disconnected')
  assert.deepEqual([typed, said.unsure], [['Test'], true])
})

/// The web's box over the real `useCompose`, with a message sent while the link is down and `edit` typed after it.
async function sentThenTyped(edit, other = false) {
  const { typed, link } = runner()
  const transport = new PushTransport({ after: () => () => {} })
  const store = new Store(initialState())
  const actions = new Actions(store, transport)
  const hooks = { useGlacier: () => ({ actions, store }), useSelector: select => select(store.read()) }
  const react = { useMemo: run => run(), useRef: current => ({ current }) }
  const { useCompose } = load('../glacier-core/src/select/compose.ts', { react, './hooks': hooks, './pasted': { Pasted }, './thread': { draftOf } })
  const first = { ...link(), runner: 'a' }
  transport.connect(first)
  lose(first, transport)
  actions.draft('w', { text: 'Test' })
  useCompose('w', (text, pasted, files, unheard, waiting) => actions.say('t', text, pasted, files, unheard, waiting)).submit()
  await settle()
  actions.draft('w', { text: edit })
  const draft = () => store.read().ui.drafts.w
  const waits = draft().waiting?.text
  transport.connect({ ...link(), runner: other ? 'b' : 'a' })
  await settle()
  return { waits, typed, draft: draft() }
}

test('a box edited while its message waits still says what waits, and keeps the new words', async () => {
  const { waits, typed, draft } = await sentThenTyped('Also stop')
  assert.deepEqual([waits, typed, draft.text, draft.waiting], ['Test', ['Test'], 'Also stop', undefined])
})

test('a waiting message that can no longer go is put back before the words typed since', async () => {
  for (const [edit, held] of [['Also stop', 'Test\nAlso stop'], ['', 'Test'], ['Test more', 'Test more']]) {
    const { typed, draft } = await sentThenTyped(edit, true)
    assert.deepEqual([typed, draft.text, draft.notSent], [[], held, true])
  }
})
