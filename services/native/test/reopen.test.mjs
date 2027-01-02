// Coming back to the app (ov-2365): the session from before is asked for and then a new one dialed, and the line never
// says that the connection was lost on one that comes back in time. link.ts, connection.ts and screens/Connection.tsx as
// they are, over a fake runner, app and clock; the same on a real page and a real sshd is scripts/reopen-walk.mjs.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PushTransport } from '@farcooler/glacier-core/protocol/push'
import { initialState, Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import * as words from '../src/account/words.ts'
import { BACK_MS, QUIET_MS } from '../src/connection.ts'
import { ASLEEP_MS, comeBack, FRESH_MS, HELD_MS } from '../src/runner/back.ts'
import { connectRunner, MOVE_MS } from '../src/runner/link.ts'
import { lineOn } from './line.mjs'
import { load } from './load.mjs'

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const READ = { cursor: '1', status: 'live' }

/// An app that is connected and has read its list. `net.back` answers `linkBack` and `net.dial` a dial, each a function
/// that may take its time. Everything the line said is in `said`.
async function app(t, { launch = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const net = { link: 0, dials: 0, backs: 0, closed: [], dial: async () => {}, back: async () => {} }
  const heard = { back: null, away: null }
  const said = [], states = []
  let list = launch ? undefined : READ, away = false, asking = false
  const draw = lineOn()
  const wait = ms => new Promise(done => setTimeout(done, ms))
  let connection = null
  const look = () => { const line = draw(connection.status, list); if (line) said.push(line); return line }
  const begin = () => {
    connection = connectRunner({
      core: { async call(call, arg) {
        if (call === 'linkBack') { net.backs += 1; await net.back() }
        if (call === 'linkClose') net.closed.push(JSON.parse(arg).link)
        return 'null'
      } },
      connect() {}, after: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
      presence: { away: () => away, onBack(listener) { heard.back = listener; return () => {} }, onAway(listener) { heard.away = listener; return () => {} } },
      stops: why => why === 'passkey_needed', asking: () => asking,
      async dial() { net.dials += 1; await net.dial(); return { link: ++net.link, workspaces: [{ id: 'w' }] } },
    })
    connection.onStatus(() => { states.push(connection.status); look() })
  }
  begin()
  if (!launch) await settle()
  /// Time goes by, a tenth of a second at a time, with the screen drawn at each.
  const pass = async ms => { for (let gone = 0; gone < ms; gone += 100) { t.mock.timers.tick(Math.min(100, ms - gone)); await settle(); look() } }
  let left = 0
  return {
    net, said, states, look, pass, wait, draw, get connection() { return connection },
    read(next) { list = next; return look() },
    asks(on) { asking = on },
    leave() { away = true; left = Date.now(); heard.away(); look() },
    async open() { away = false; heard.back(Date.now() - left); await settle(); return look() },
    /// The connection's end, as the page says it.
    async lose() { connection.hear(connection.link, '{"kind":"lost"}'); await settle(); return look() },
  }
}

for (const [what, lost] of [['as the app left', 'before'], ['while it was away', 'away'], ['as it came back', 'after']]) {
  test(`a connection that ended ${what} and is back in time is never said to be lost`, async t => {
    const a = await app(t)
    a.net.dial = () => a.wait(4000)
    a.net.back = async () => { await a.wait(200); throw new Error('no_session') }
    if (lost === 'before') { await a.lose(); await a.pass(500) }
    a.leave()
    await a.pass(40_000)
    if (lost === 'away') await a.lose()
    await a.pass(60_000)
    await a.open()
    if (lost === 'after') await a.lose()
    assert.equal(a.draw.sign(), true, 'the quiet mark is there at once')
    assert.notEqual(a.connection.status.state, 'live', 'and the answers are held')
    await a.pass(4300)
    assert.equal(a.connection.status.state, 'live')
    // Then the list is read again.
    a.read({ cursor: '1', status: 'resyncing' })
    await a.pass(3000)
    assert.equal(a.draw.sign(), true)
    a.read(READ)
    assert.equal(a.draw.sign(), false)
    assert.deepEqual(a.said, [])
    assert.equal(a.states.some(s => s.why === 'lost' && lost !== 'before'), false)
  })
}

test('coming back takes up the session from before, with no dial', async t => {
  const a = await app(t)
  a.leave()
  await a.pass(120_000)
  a.net.back = () => a.wait(1200)
  await a.open()
  assert.deepEqual([a.connection.status.state, a.draw.sign()], ['dialing', true])
  await a.pass(1200)
  assert.deepEqual([a.connection.status.state, a.connection.link, a.net.dials, a.net.backs, a.net.closed, a.said], ['live', 1, 1, 1, [], []])
  assert.equal(a.draw.sign(), false)
  await a.pass(60_000)
  assert.deepEqual([a.net.dials, a.said], [1, []])
})

test('a session that can\'t be had back is dialed anew at once, and one that takes long is dialed beside', async t => {
  const a = await app(t)
  a.leave()
  await a.pass(120_000)
  a.net.back = async () => { throw new Error('no_session') }
  a.net.dial = () => a.wait(2000)
  await a.open()
  assert.equal(a.net.dials, 2, 'no wait left over')
  await a.pass(2000)
  assert.deepEqual([a.connection.status.state, a.connection.link, a.net.closed], ['live', 2, [1]])

  a.leave()
  await a.pass(120_000)
  a.net.back = () => new Promise(() => {})
  await a.open()
  await a.pass(MOVE_MS - 100)
  assert.equal(a.net.dials, 2)
  await a.pass(100)
  assert.equal(a.net.dials, 3)
  await a.pass(2000)
  assert.deepEqual([a.connection.status.state, a.connection.link, a.net.closed, a.said], ['live', 3, [1, 2], []])
})

test('the session from before that answers while another is dialed beside it is kept, and the other let go', async t => {
  const a = await app(t)
  a.leave()
  await a.pass(120_000)
  a.net.back = () => a.wait(MOVE_MS + 1000)
  a.net.dial = () => a.wait(3000)
  await a.open()
  await a.pass(MOVE_MS + 1000)
  assert.deepEqual([a.connection.status.state, a.connection.link], ['live', 1])
  await a.pass(3000)
  assert.deepEqual([a.connection.link, a.net.closed], [1, [2]])
})

test('a moment away says and dials nothing', async t => {
  const a = await app(t)
  a.leave()
  await a.pass(8000)
  a.net.back = () => a.wait(300)
  await a.open()
  assert.deepEqual([a.connection.status.state, a.draw.sign()], ['live', false])
  await a.pass(10_000)
  assert.deepEqual([a.net.dials, a.said], [1, []])
})

test('ten seconds after coming back with nothing heard, the line says so, and not before', async t => {
  const a = await app(t)
  a.leave()
  await a.pass(120_000)
  a.net.back = () => new Promise(() => {})
  a.net.dial = () => new Promise(() => {})
  await a.open()
  await a.pass(BACK_MS - 100)
  assert.deepEqual(a.said, [])
  await a.pass(200)
  assert.ok(a.look())
  assert.equal(a.draw.sign(), false)
  // Away again and back: it has its ten seconds again, and the time away is none of them.
  a.leave()
  a.said.length = 0
  await a.pass(60_000)
  await a.open()
  await a.pass(BACK_MS - 100)
  assert.deepEqual(a.said, [])
})

test('a try that failed since coming back is said, as a loss is', async t => {
  const a = await app(t)
  a.leave()
  await a.pass(120_000)
  a.net.back = async () => { throw new Error('no_session') }
  a.net.dial = async () => { throw new Error('runner_offline') }
  await a.open()
  assert.equal(a.connection.status.why, 'runner_offline')
  await a.pass(QUIET_MS + 100)
  assert.ok(a.look())
})

test('a dial the background froze is let go, and doesn\'t count as a try; one waiting for the person isn\'t', async t => {
  const a = await app(t)
  a.net.dial = () => new Promise(() => {})
  await a.lose()
  await a.pass(1000)
  assert.equal(a.net.dials, 2)
  a.leave()
  await a.pass(60_000)
  a.net.dial = () => a.wait(1500)
  await a.open()
  assert.equal(a.net.dials, 3)
  await a.pass(1500)
  assert.deepEqual([a.connection.status.state, a.said], ['live', []])

  a.net.dial = () => a.wait(70_000)
  await a.lose()
  await a.pass(1000)
  a.leave()
  await a.pass(60_000)
  a.asks(true)
  await a.open()
  assert.equal(a.net.dials, 4)
})

test('a real loss while the app is in front is said after three seconds, and answers are held from the first', async t => {
  const a = await app(t)
  a.net.dial = () => new Promise(() => {})
  await a.lose()
  assert.deepEqual([a.connection.status.why, a.draw.sign()], ['lost', false])
  await a.pass(QUIET_MS - 100)
  assert.deepEqual(a.said, [])
  await a.pass(200)
  assert.ok(a.look())
  // Also soon after a return that went well.
  const b = a.said.at(-1)
  assert.notEqual(b, words.UPDATING)
})

test('opening the app has ten seconds too', async t => {
  const a = await app(t, { launch: true })
  a.net.dial = () => {}
  assert.ok('since' in a.connection.status)
  await a.pass(300)
  assert.deepEqual(a.said, [])
})

test('the page asks a session it just heard nothing, one it may still have a path to whether it has, and moves the rest', async () => {
  const run = async (quiet, { connected = true, answers = true, restart = async () => {} } = {}) => {
    const did = []
    const session = { async check() { did.push('check'); return answers }, hold(on) { did.push(on ? 'hold' : 'let go') } }
    const path = { connected: () => connected, quietMs: () => quiet, async restart() { did.push('restart'); await restart() } }
    await comeBack(session, path).catch(e => did.push(e.message))
    return did
  }
  assert.deepEqual(await run(FRESH_MS - 1), [])
  assert.deepEqual(await run(FRESH_MS), ['check'])
  assert.deepEqual(await run(FRESH_MS, { answers: false }), ['check', 'silence'])
  for (const [quiet, connected] of [[ASLEEP_MS, true], [10, false], [HELD_MS - 1, true]]) assert.deepEqual(await run(quiet, { connected }), ['hold', 'restart', 'check', 'let go'])
  // Two more follow, each in a packet of its own.
  assert.deepEqual(await run(ASLEEP_MS, { restart: async () => { throw new Error('no_session') } }), ['hold', 'restart', 'let go', 'no_session'])
  assert.deepEqual(await run(HELD_MS), ['no_session'])
  const asked = []
  await comeBack({ async check() { asked.push('check'); return true }, hold() {} }, null)
  assert.deepEqual(asked, ['check'])
})

// Over glacier-core's own transport and actions, and a runner that types a key once, as the daemon does.
for (const beside of [false, true]) {
  test(`a message sent while a new session is dialed ${beside ? 'beside one that is then lost' : 'in place of one the runner let go'} waits, and goes once`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
    const pass = async ms => { for (let gone = 0; gone < ms; gone += 100) { t.mock.timers.tick(100); await settle() } }
    const after = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) }
    const wait = ms => new Promise(done => setTimeout(done, ms))
    const typed = [], had = new Set(), closed = new Set(), said = { waiting: [], unsure: false }
    let links = 0, back = null
    const transport = new PushTransport({ after })
    const connection = connectRunner({
      core: { async call(call, arg) {
        const { link, write } = JSON.parse(arg)
        if (call === 'linkBack') { await wait(beside ? MOVE_MS + 1000 : 200); throw new Error('no_session') }
        if (call === 'linkClose') closed.add(link)
        if (call === 'linkWrite') {
          // As the component says it of a session it has let go.
          if (closed.has(link)) throw new Error('closed')
          if (!had.has(write.key)) { had.add(write.key); typed.push([link, write.text]) }
        }
        return 'null'
      } },
      connect: link => transport.connect(link), after,
      presence: { away: () => false, onBack(listener) { back = listener; return () => {} } },
      async dial() { if (links) await wait(5000); return { link: ++links, workspaces: [{ id: 'w' }], limits: { images: true, files: true, each: 1, total: 1, once: true } } },
    })
    await settle()
    back(16 * 60_000)
    await pass(beside ? MOVE_MS + 1100 : 300)
    assert.deepEqual([connection.status.state, connection.link, transport.linked()], ['dialing', null, null])
    let came
    void new Actions(new Store(initialState()), transport).say('t', 'Test', [], [], () => { said.unsure = true }, on => said.waiting.push(on)).then(word => { came = word })
    await pass(1000)
    assert.deepEqual([came, typed, said], [undefined, [], { waiting: [true], unsure: false }])
    await pass(5000)
    assert.deepEqual([came, typed, said.waiting.at(-1), said.unsure], [null, [[2, 'Test']], false, false])
    connection.dispose()
  })
}

test('the mark is in the page\'s header, before the button it may have there, and only while it is due', () => {
  const { marked } = load('src/screens/header.tsx', { 'react-native': { Platform: { OS: 'ios', Version: '26.2' }, StyleSheet: { create: of => of }, View: 'View' }, './reading-mark': { ReadingMark: 'ReadingMark' } })
  const menu = { type: 'menu' }, own = { title: 'A ticket', headerRight: () => 'menu', unstable_headerRightItems: () => [menu] }
  for (const options of [own, { ...own, reading: false }]) assert.equal(marked(options), options)
  const on = marked({ ...own, reading: true })
  assert.equal(on.title, own.title)
  assert.deepEqual(on.unstable_headerRightItems({}).map(each => each.element?.type ?? each), ['ReadingMark', menu])
  const [mark, button] = on.headerRight({}).props.children
  assert.deepEqual([mark.type, button], ['ReadingMark', 'menu'])
  // A page with no button of its own has the mark alone.
  const alone = marked({ title: 'Board', reading: true })
  assert.deepEqual([alone.unstable_headerRightItems({}).length, alone.headerRight({}).props.children[1]], [1, undefined])
})

test('in the web build\'s header a title ends before the mark, and before the button beside it', () => {
  const { marked } = load('src/screens/header.tsx', { 'react-native': { Platform: { OS: 'web' }, StyleSheet: { create: of => of }, View: 'View' } })
  const room = options => marked({ ...options, reading: true }).headerTitleContainerStyle.at(-1).marginEnd
  // As wide as Material's buttons, 48 each.
  assert.ok(room({}) >= 48)
  assert.ok(room({ headerRight: () => 'menu' }) >= 96)
})
