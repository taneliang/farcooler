// The native side of a real runner (ov-1964): the channels (src/runner/wire.ts),
// the connection that dials and dials again (src/runner/link.ts), and the
// source the app reads (src/runner/source.ts) with Glacier's own store, sync
// and push transport, over a stand-in for the hidden component. The component's
// half against a real runner is scripts/runner-walk.mjs.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { connectRunner } from '../src/runner/link.ts'
import { cancelled, confirmed, launched, linked, originOf, START } from '../src/runner/choice.ts'
import { runnerSource, addressOf } from '../src/runner/source.ts'
import { fromBase64, launchOf, localWire, makeWires, PROTOCOL, toBase64 } from '../src/runner/wire.ts'
import { nativeGlacier } from '../src/glacier.ts'
import { needLines } from '@farcooler/glacier-core/select/needs'

const ADDRESS = 'http://127.0.0.1:41234/#launch=0123456789abcdef0123'
const settle = () => new Promise(done => setTimeout(done, 0))

/// A clock the test moves: `after` runs nothing until `run(ms)`.
function timers() {
  let now = 0
  const due = []
  return {
    after(run, ms) {
      const t = { at: now + ms, run }
      due.push(t)
      return () => { const i = due.indexOf(t); if (i >= 0) due.splice(i, 1) }
    },
    async run(ms) {
      now += ms
      for (const t of due.filter(t => t.at <= now)) { due.splice(due.indexOf(t), 1); t.run() }
      await settle()
    },
    pending: () => due.map(t => t.at - now),
  }
}

test('a launch address is the bridge\'s origin and its token; anything else is not one', () => {
  assert.deepEqual(launchOf(ADDRESS), { origin: 'http://127.0.0.1:41234', launch: '0123456789abcdef0123' })
  assert.deepEqual(launchOf('http://localhost:41234/#launch=0123456789abcdef0123').origin, 'http://127.0.0.1:41234')
  assert.equal(launchOf('https://example.com/#launch=0123456789abcdef0123'), null)
  assert.equal(launchOf('http://127.0.0.1:41234/'), null)
  assert.equal(addressOf(`farcooler-spike://runner?at=${encodeURIComponent(ADDRESS)}`), ADDRESS)
  assert.equal(addressOf('farcooler-spike://needs'), null)
  assert.equal(addressOf('farcooler-spike://needs?at=x'), null)
  assert.equal(addressOf(`http://127.0.0.1:8081/needs?at=${encodeURIComponent(ADDRESS)}`), ADDRESS)
  assert.equal(addressOf(null), null)
})

test('the launch token is traded for a session, from the bridge\'s own origin', async () => {
  const asked = []
  const at = await localWire(ADDRESS, async (url, init) => {
    asked.push({ url, ...init })
    return { status: 200, json: async () => ({ session: 'abc' }) }
  })
  assert.deepEqual(at, { url: 'ws://127.0.0.1:41234/wire', token: 'abc', origin: 'http://127.0.0.1:41234' })
  assert.equal(asked[0].url, 'http://127.0.0.1:41234/local/session')
  assert.equal(asked[0].headers.origin, 'http://127.0.0.1:41234')
  assert.deepEqual(JSON.parse(asked[0].body), { launch: '0123456789abcdef0123' })
  await assert.rejects(localWire(ADDRESS, async () => ({ status: 403, json: async () => ({}) })), /refused the launch token \(403\)/)
  await assert.rejects(localWire('nonsense', async () => assert.fail('asked')), /not a launch address/)
})

/// A WebSocket the test plays.
function fakeSocket(made) {
  return (url, protocols, origin) => {
    const socket = { url, protocols, origin, binaryType: '', readyState: 0, sent: [], onopen: null, onmessage: null, onclose: null, onerror: null,
      send(data) { this.sent.push(new Uint8Array(data)) }, close() { this.readyState = 3; this.onclose?.({}) } }
    made.push(socket)
    return socket
  }
}

test('each channel is a socket with the session beside the subprotocol; bytes cross as base64 both ways', async () => {
  const made = []
  const page = []
  const wires = makeWires(() => ({ url: 'ws://127.0.0.1:1/wire', token: 'tok', origin: 'http://127.0.0.1:1' }), fakeSocket(made), (id, data) => page.push([id, data]))
  const opening = wires.open(7)
  assert.deepEqual(made[0].protocols, [PROTOCOL, 'fc.tok'])
  assert.equal(made[0].origin, 'http://127.0.0.1:1')
  assert.equal(made[0].binaryType, 'arraybuffer')
  made[0].readyState = 1
  made[0].onopen({})
  assert.equal(await opening, true)
  made[0].onmessage({ data: new Uint8Array([0, 1, 2, 255]).buffer })
  assert.deepEqual(page, [[7, toBase64(new Uint8Array([0, 1, 2, 255]))]])
  wires.send(7, toBase64(new Uint8Array([9, 8])))
  assert.deepEqual([...made[0].sent[0]], [9, 8])
  assert.deepEqual(wires.bytes, { in: 4, out: 2 })
  wires.close(7)
  assert.deepEqual(page.at(-1), [7, null])
  // A socket the bridge refuses never opened: the component hears false, not a close.
  const refused = wires.open(8)
  made[1].onclose({})
  assert.equal(await refused, false)
  assert.equal(page.length, 2)
  // Nowhere to go yet: no socket.
  assert.equal(await makeWires(() => null, fakeSocket(made), () => {}).open(1), false)
  // Base64 of more than one chunk survives.
  const big = new Uint8Array(100_000).map((_, i) => i % 251)
  assert.deepEqual(fromBase64(toBase64(big)), big)
})

/// The hidden component's link calls, played by the test.
function fakeCore(answers) {
  const calls = []
  return {
    calls,
    async call(call, arg = '') {
      calls.push([call, arg && JSON.parse(arg)])
      const answer = answers[call]
      if (!answer) throw new Error(`no ${call}`)
      return JSON.stringify(await answer(arg && JSON.parse(arg)))
    },
  }
}

test('the connection dials, connects the transport, and dials again when the runner is lost', async () => {
  const clock = timers()
  let dials = 0
  const core = fakeCore({
    linkDial: async () => {
      dials++
      if (dials === 2) throw new Error('core_offline')
      return { link: dials, workspaces: [{ id: 'w1', name: 'Work' }] }
    },
    linkRead: async () => ({ changes: {} }),
    linkClose: async () => null,
  })
  const links = []
  const connection = connectRunner({ core, connect: link => links.push(link), after: clock.after })
  assert.equal(connection.status.state, 'dialing')
  await settle()
  assert.equal(connection.status.state, 'live')
  assert.equal(connection.workspace, 'w1')
  assert.equal(links.length, 1)

  // The link's calls carry its session.
  await links[0].read({ kind: 'needs' })
  assert.deepEqual(core.calls.at(-1), ['linkRead', { link: 1, topic: { kind: 'needs' } }])
  // Events find their own session's link only.
  const heard = []
  links[0].subscribe(json => heard.push(json))
  connection.hear(9, '{"kind":"needs_you_changed"}')
  connection.hear(1, '{"kind":"needs_you_changed"}')
  assert.deepEqual(heard, ['{"kind":"needs_you_changed"}'])

  // Lost: the transport hears it, the session is let go, and a second later another is dialed.
  connection.hear(1, '{"kind":"lost","cause":"socket-close"}')
  assert.equal(heard.at(-1), '{"kind":"lost","cause":"socket-close"}')
  assert.deepEqual(core.calls.at(-1), ['linkClose', { link: 1, why: 'socket-close' }])
  assert.deepEqual(connection.status, { state: 'lost', why: 'lost', retryMs: 1000 })
  // That one fails: the next waits twice as long.
  await clock.run(1000)
  assert.equal(connection.status.state, 'lost')
  assert.deepEqual(clock.pending(), [2000])
  await clock.run(2000)
  assert.equal(connection.status.state, 'live')
  assert.equal(links.length, 2)
  // An event of the old session says nothing now.
  connection.hear(1, '{"kind":"lost"}')
  assert.equal(connection.status.state, 'live')

  connection.dispose()
  assert.deepEqual(core.calls.at(-1), ['linkClose', { link: 3 }])
  assert.equal(connection.status.state, 'closed')
})

const MAIN = { id: 'w1', name: 'Main', label: 'Main · farcooler' }
const SIDE = { id: 'w2', name: 'Main', label: 'Main · side-project' }

test('a runner\'s workspaces: one is chosen, remembered, and still on show after a loss (ov-2113)', async () => {
  const clock = timers()
  let link = 0
  let spaces = [MAIN, SIDE]
  const core = fakeCore({ linkDial: async () => ({ link: ++link, workspaces: spaces }), linkClose: async () => null })
  let kept = null
  const remembered = { get: () => kept, set: id => { kept = id } }
  const dial = async () => { const made = connectRunner({ core, connect() {}, after: clock.after, remembered }); await settle(); return made }
  const lose = async at => { at.hear(at.link, '{"kind":"lost"}'); await clock.run(1000) }

  const first = await dial()
  assert.deepEqual([first.workspace, kept], ['w1', null], 'the runner\'s first, which nobody chose')
  assert.deepEqual(first.workspaces, [MAIN, SIDE])
  let told = 0
  first.onStatus(() => told++)
  first.show('w2')
  assert.deepEqual([first.workspace, kept, told], ['w2', 'w2', 1])
  first.show('w2')
  first.show('w9')
  assert.deepEqual([first.workspace, kept, told], ['w2', 'w2', 1], 'the one on show, and one the runner has not got, move nothing')
  await lose(first)
  assert.deepEqual([first.status.state, first.workspace], ['live', 'w2'])

  // The app started again.
  const second = await dial()
  assert.equal(second.workspace, 'w2')
  // One that is gone since is not opened, nor asked for later.
  spaces = [MAIN]
  await lose(second)
  assert.equal(second.workspace, 'w1')
  first.dispose()
  second.dispose()
})

test('a renewed key\'s session keeps the workspace on show, or opens the one tapped while the runner was lost (ov-2113, ov-2115)', async () => {
  const clock = timers()
  const core = fakeCore({ linkDial: async () => ({ link: 1, workspaces: [MAIN, SIDE] }), linkClose: async () => null })
  let kept = null
  const connection = connectRunner({ core, connect() {}, after: clock.after, remembered: { get: () => kept, set: id => { kept = id } } })
  await settle()
  connection.show('w2')
  await connection.swap(async () => ({ link: 2, workspaces: [MAIN, SIDE] }))
  assert.deepEqual([connection.link, connection.workspace, kept], [2, 'w2', 'w2'])
  connection.hear(2, '{"kind":"lost"}')
  connection.show('w3')
  await connection.swap(async () => ({ link: 3, workspaces: [MAIN, SIDE, { id: 'w3', name: 'New' }] }))
  assert.deepEqual([connection.link, connection.workspace, kept], [3, 'w3', 'w3'])
  connection.dispose()
})

test('a workspace asked for before the runner is connected is opened once it is, and only then remembered (ov-2113)', async () => {
  const clock = timers()
  let up = false
  let link = 0
  const core = fakeCore({ linkDial: async () => { if (!up) throw new Error('core_offline'); return { link: ++link, workspaces: [MAIN, SIDE] } }, linkClose: async () => null })
  let kept = 'w1'
  const connection = connectRunner({ core, connect() {}, after: clock.after, remembered: { get: () => kept, set: id => { kept = id } } })
  connection.show('w2')
  await settle()
  assert.deepEqual([connection.status.state, connection.workspace, kept], ['lost', null, 'w1'])
  up = true
  await clock.run(1000)
  assert.deepEqual([connection.status.state, connection.workspace, kept], ['live', 'w2', 'w2'])
  // One it never names is forgotten, so no later dial moves the app by itself.
  connection.show('w9')
  connection.hear(link, '{"kind":"lost"}')
  connection.show('w8')
  await clock.run(1000)
  assert.deepEqual([connection.workspace, kept], ['w2', 'w2'])
  // While it is lost, the ones it named last can still be chosen.
  connection.hear(link, '{"kind":"lost"}')
  connection.show('w1')
  assert.deepEqual([connection.status.state, connection.workspace], ['lost', 'w1'])
  connection.dispose()
})

/// A runner's Needs you, as the component's `runnerLink` reads it (the core's `glacierNeeds` rows).
const need = (id, title, v = 1) => ({
  id, v, runner: '', group: 'yours', groupTitle: 'For you', groupOrder: 0, rank: 0, key: '', title, about: '', body: title,
  counted: true, glyph: 'ask', since: 0, answers: [{ id: 'yes', title: 'Allow', primary: true, press: { how: 'send', sends: { ask: 'a', terminal: 't', option: 'yes' } } }],
})

test('the native Needs you reads a real runner\'s list, hears it move, and an answer takes its item off', async () => {
  const clock = timers()
  let list = [need('n1', 'Allow cargo test?')]
  const host = { at: null, events: new Set(), wires: { closeAll() {}, bytes: { in: 0, out: 0 } } }
  const core = fakeCore({
    linkDial: async () => ({ link: 1, workspaces: [{ id: 'w1' }] }),
    linkRead: async ({ topic }) => (topic.kind === 'needs' ? { changes: { need: { put: list } }, more: null } : { changes: {} }),
    linkWrite: async ({ write }) => {
      list = list.filter(item => item.id !== write.need)
      return null
    },
    linkClose: async () => null,
  })
  const notes = []
  const source = runnerSource(ADDRESS, {
    core, host, after: clock.after, log: (what, detail) => notes.push([what, detail]),
    fetch: async () => ({ status: 200, json: async () => ({ session: 'tok' }) }),
  })
  assert.equal(source.status.state, 'signing-in')
  const glacier = nativeGlacier(source.transport)
  glacier.sync.want({ kind: 'needs' })
  await settle(); await settle()
  assert.equal(source.status.state, 'live')
  assert.equal(host.at.token, 'tok')
  const titles = () => [...glacier.store.read().server.need.byId.values()].map(n => n.title)
  assert.equal(glacier.store.read().topics.needs.status, 'live')
  assert.deepEqual(titles(), ['Allow cargo test?'])
  // What the Needs you screen draws: the one item, with no head over one group.
  assert.deepEqual(needLines(glacier.store.read()), ['n1'])

  // The runner says Needs you moved: it is read again, and only that.
  list = [...list, need('n2', 'Keep the old Plan?')]
  const reads = core.calls.filter(([c]) => c === 'linkRead').length
  for (const listener of host.events) listener(1, '{"kind":"needs_you_changed"}')
  await settle(); await settle()
  assert.deepEqual(titles(), ['Allow cargo test?', 'Keep the old Plan?'])
  assert.equal(core.calls.filter(([c]) => c === 'linkRead').length, reads + 1)
  // An event of another kind reads nothing.
  for (const listener of host.events) listener(1, '{"kind":"terminal_changed","terminal":"t"}')
  await settle()
  assert.equal(core.calls.filter(([c]) => c === 'linkRead').length, reads + 1)

  // An answer goes to the runner the item came from, and the item leaves at once.
  const ok = await glacier.actions.answer('n1', need('n1', '').answers[0].press)
  assert.equal(ok, true)
  const write = core.calls.find(([c]) => c === 'linkWrite')[1].write
  assert.deepEqual({ action: write.action, need: write.need, runner: write.runner }, { action: 'answer', need: 'n1', runner: '' })
  await settle(); await settle()
  assert.deepEqual(titles(), ['Keep the old Plan?'])

  // Lost, then back: the topic is read again whole on the new session.
  for (const listener of host.events) listener(1, '{"kind":"lost"}')
  assert.equal(source.status.state, 'lost')
  list = [need('n3', 'Which relay region?')]
  core.calls.length = 0
  await clock.run(1000)
  await settle(); await settle()
  assert.equal(source.status.state, 'live')
  assert.deepEqual(titles(), ['Which relay region?'])
  assert.ok(notes.some(([what, d]) => what === 'runner: dial' && d.ok))

  source.dispose()
  glacier.dispose()
  assert.equal(host.at, null)
  assert.equal(host.events.size, 0)
})

test("Landings' menu, a repair and a Retry go to the runner, and what came of them is on the row", async () => {
  const at = { workspace: 'w1', landing: 'l1' }
  const offer = { item: null, kind: null, guard: '', label: 'Close Landing', confirm: 'It is over.', destructive: true, reasonLabel: 'Why It Is Over' }
  let answer = async () => ({ ok: true, message: 'The landing was closed.', detail: null })
  const core = fakeCore({
    linkDial: async () => ({ link: 1, workspaces: [{ id: 'w1' }] }),
    linkRead: async () => ({ changes: {}, more: null }),
    linkRepairs: async () => [offer],
    linkRepair: () => answer(),
    linkClose: async () => null,
  })
  const host = { at: null, events: new Set(), wires: { closeAll() {}, bytes: { in: 0, out: 0 } } }
  const source = runnerSource(ADDRESS, { core, host, after: timers().after, fetch: async () => ({ status: 200, json: async () => ({ session: 'tok' }) }) })
  const glacier = nativeGlacier(source.transport)
  await settle(); await settle()
  assert.deepEqual(await glacier.actions.repairs(at, true), [offer])
  assert.equal(await glacier.actions.repair(at, offer, 'Not confirmed.', 'Landed by hand'), true)
  assert.equal(glacier.store.read().ui.repairs.l1.said, 'The landing was closed.')
  answer = async () => { throw new Error('closed') }
  assert.equal(await glacier.actions.repair(at, null, 'Not confirmed.'), false)
  assert.equal(glacier.store.read().ui.repairs.l1.said, 'Not confirmed.')
  assert.deepEqual(core.calls.filter(([c]) => c.startsWith('linkRepair')).map(([c, { link, ...sent }]) => [c, link, sent]), [
    ['linkRepairs', 1, { at, failed: true }],
    ['linkRepair', 1, { at, repair: offer, reason: 'Landed by hand' }],
    ['linkRepair', 1, { at, repair: null }],
  ])
  source.dispose()
  glacier.dispose()
})

test('a refused launch token says so, and dials nothing', async () => {
  const core = fakeCore({})
  const source = runnerSource(ADDRESS, {
    core, host: { at: null, events: new Set(), wires: { closeAll() {} } }, after: timers().after,
    fetch: async () => ({ status: 403, json: async () => ({}) }),
  })
  await settle(); await settle()
  assert.equal(source.status.state, 'refused')
  assert.equal(core.calls.length, 0)
  source.dispose()
})

const OTHER = 'http://127.0.0.1:50505/#launch=ffffffffffffffffffff'
const linkTo = address => `farcooler-spike://runner?at=${encodeURIComponent(address)}`

/// The app's own rule (App.tsx): a source per address in use, the last one disposed of when it moves.
function app() {
  const asked = []
  const core = fakeCore({ linkDial: async () => ({ link: 1, workspaces: [{ id: 'w1' }] }), linkClose: async () => null })
  const host = { at: null, events: new Set(), wires: { closeAll() {} } }
  let choice = START
  let source = null
  return {
    asked, core, host,
    get choice() { return choice },
    get source() { return source },
    async move(next) {
      if (next.address !== choice.address) {
        source?.dispose()
        source = next.address ? runnerSource(next.address, {
          core, host, after: timers().after,
          fetch: async url => { asked.push(url); return { status: 200, json: async () => ({ session: `for ${url}` }) } },
        }) : null
      }
      choice = next
      await settle(); await settle()
    },
  }
}

test('a link while connected changes nothing until confirmed, and then uses its launch token once', async () => {
  const a = app()
  await a.move(launched(a.choice, linkTo(ADDRESS)))
  // Opened by a link: it asks too, over the stand-in runner.
  assert.deepEqual(a.choice, { address: null, asked: ADDRESS })
  assert.deepEqual(a.asked, [])
  await a.move(confirmed(a.choice, ADDRESS))
  assert.equal(a.source.status.state, 'live')
  const { source } = a
  const { at } = a.host
  const calls = a.core.calls.length

  await a.move(linked(a.choice, linkTo(OTHER)))
  assert.deepEqual(a.choice, { address: ADDRESS, asked: OTHER })
  // Another link can't change what the question names.
  await a.move(linked(a.choice, linkTo('http://127.0.0.1:6666/#launch=eeeeeeeeeeeeeeeeeeee')))
  assert.equal(a.choice.asked, OTHER)
  assert.equal(a.source, source)
  assert.equal(source.status.state, 'live')
  assert.equal(a.host.at, at)
  assert.equal(a.core.calls.length, calls)
  assert.deepEqual(a.asked, ['http://127.0.0.1:41234/local/session'])

  await a.move(confirmed(a.choice, OTHER))
  assert.deepEqual(a.choice, { address: OTHER, asked: null })
  assert.deepEqual(a.asked, ['http://127.0.0.1:41234/local/session', 'http://127.0.0.1:50505/local/session'])
  a.source.dispose()
})

test('a cancelled link sends no request, and the runner stays', async () => {
  const a = app()
  // With none connected, then with one.
  await a.move(launched(a.choice, linkTo(OTHER)))
  await a.move(cancelled(a.choice))
  assert.deepEqual(a.choice, { address: null, asked: null })
  assert.deepEqual(a.asked, [])
  await a.move(confirmed(linked(a.choice, linkTo(ADDRESS)), ADDRESS))
  const { source } = a
  await a.move(linked(a.choice, linkTo(OTHER)))
  await a.move(cancelled(a.choice))
  assert.deepEqual(a.choice, { address: ADDRESS, asked: null })
  assert.equal(a.source, source)
  assert.equal(source.status.state, 'live')
  assert.deepEqual(a.asked, ['http://127.0.0.1:41234/local/session'])
  // A Connect that comes after the question is gone does nothing.
  assert.equal(confirmed(a.choice, OTHER), a.choice)
  source.dispose()
})

test('the question names the address without its token; only a walk skips it', () => {
  assert.equal(originOf(OTHER), 'http://127.0.0.1:50505')
  assert.equal(originOf('https://example.com/#launch=ffffffffffffffffffff'), null)
  const on = { address: ADDRESS, asked: null }
  // The runner in use, or a link to something else, asks nothing.
  assert.equal(linked(on, linkTo(ADDRESS)), on)
  assert.equal(linked(on, 'farcooler-spike://needs'), on)
  // `ask=0` itself is nothing: App.tsx says `unasked`, from the test setup.
  assert.deepEqual(linked(on, `${linkTo(OTHER)}&ask=0`), { address: ADDRESS, asked: OTHER })
  assert.deepEqual(linked(on, `${linkTo(OTHER)}&ask=0`, true), { address: OTHER, asked: null })
  // A link that comes before the app knows how it was opened isn't lost, nor is one it took.
  assert.deepEqual(launched(linked(START, linkTo(OTHER)), linkTo(ADDRESS)), { address: null, asked: OTHER })
  assert.deepEqual(launched(linked(START, linkTo(OTHER), true), linkTo(ADDRESS)), { address: OTHER, asked: null })
  assert.deepEqual(launched(START, null), { address: null, asked: null })
})
