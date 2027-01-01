// What the phone keeps of a crash, an error or a failed screen, and what its
// runner is sent (ov-2103, src/faults/). `SENTINEL` is what must not leave the
// phone. The runner's own tests read test/fixtures/crash-report/screen.json,
// which the app makes here.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { FaultLog, LIMIT, MAX_TIMES } from '../src/faults/log.ts'
import { buildOf, classOf, crashReport, errorReport, offsetsOf, PageError } from '../src/faults/report.ts'
import { sendFaults } from '../src/faults/send.ts'
import { saysFault, WHAT_IS_SENT } from '../src/faults/words.ts'

const fixture = name => JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../test/fixtures/crash-report', name), 'utf8'))
const BUILD = buildOf('0.0.1', '1093', 'iOS 26.1')
const thrown = (name, message, stack) => Object.assign(new Error(message), { name, stack: `${name}: ${message}\n${stack}` })
/// As Hermes writes a release build's stack.
const HERMES = `    at Board (address at /private/var/containers/SENTINEL/main.jsbundle:1:1204418)
    at map (native)
    at renderRows (address at /private/var/containers/SENTINEL/main.jsbundle:1:1198002)
    ... skipping 40 frames
    at anonymous (address at /private/var/containers/SENTINEL/main.jsbundle:1:331207)`
const board = () => errorReport(thrown('TypeError', 'SENTINEL', HERMES), BUILD, 'Board')
const settled = async () => { for (let i = 0; i < 20; i += 1) await new Promise(setImmediate) }

test('a failed screen is its class, its place in the code and its name, as the runner\'s tests read it', () => {
  const { times, ...report } = fixture('screen.json')
  assert.deepEqual(board(), report)
  assert.equal(times, 3)
})

test('no text of an error\'s own is in its report, whatever it is made of', () => {
  const texts = [
    thrown('SENTINEL', 'x', HERMES),
    thrown('TypeError', 'SENTINEL\n    at SENTINEL (address at SENTINEL:1:4242)', HERMES),
    thrown('TypeError', '', `    at SENTINEL (address at SENTINEL:1:7)`),
    Object.assign(new Error('changed since'), { stack: 'Error: SENTINEL\nSENTINEL', code: 'SENTINEL', cause: 'SENTINEL', componentStack: 'SENTINEL' }),
    'SENTINEL', { name: 'SENTINEL', stack: 'SENTINEL', message: 'SENTINEL' }, { name: {}, stack: 7 }, null, undefined, 7,
    new PageError('SENTINEL', ['SENTINEL', 5, -1, 1.5, { SENTINEL: 1 }]),
  ]
  for (const error of texts) {
    const text = JSON.stringify([errorReport(error, BUILD), errorReport(error, BUILD, 'Ticket')])
    assert.doesNotMatch(text, /SENTINEL|4242/, text)
    assert.ok(errorReport(error, BUILD).frames.length >= 1, 'the runner takes none without a frame')
  }
  assert.deepEqual(buildOf('1 SENTINEL\n', null, 'iOS `26`'), { app_version: '', app_build: '', os: '' })
  assert.equal(classOf(new RangeError('x')), 'RangeError')
})

test('where an error was thrown is read from each engine\'s stack', () => {
  assert.deepEqual(offsetsOf(thrown('Error', 'one\ntwo', HERMES)), [1204418, 1198002, 331207])
  assert.deepEqual(offsetsOf({ message: 'x', stack: 'draw@file:///var/a.app/www.bundle/ab.js:3:120\n@file:///var/ab.js:3:9' }), [120, 9], 'WebKit\'s, in a page')
  assert.equal(offsetsOf(thrown('Error', 'x', Array(50).fill('    at f (main.jsbundle:1:5)').join('\n'))).length, 10)
  const page = errorReport(new PageError('TypeError', [120, 9]), BUILD, 'Ticket')
  assert.deepEqual([page.exception_name, page.frames.map(f => [f.binary, f.offset])], ['TypeError', [['page.js', 120], ['page.js', 9]]])
})

test('a native crash is taken as the module kept it, and nothing beside its fields', () => {
  const signature = fixture('signature.json')
  for (const frame of signature.frames) delete frame.symbol
  assert.deepEqual(crashReport({ ...signature, composedMessage: 'SENTINEL' }), signature)
  assert.equal(crashReport({ ...signature, exception_name: 'NSRangeException: SENTINEL' }).exception_name, '')
  for (const bad of [null, {}, { ...signature, kind: 'log' }, { ...signature, frames: [] }, { ...signature, frames: [{ binary: '/a/SENTINEL', offset: 1, depth: 0 }] }, { ...signature, frames: [null] }]) assert.equal(crashReport(bad), null)
})

const store = () => {
  const kept = new Map()
  return { kept, locked: false, get(key) { if (this.locked) throw new Error('locked'); return kept.get(key) ?? null }, set(key, value) { if (this.locked) throw new Error('locked'); kept.set(key, value) } }
}

test('a repeat is one item with a count, and it is there on the next launch', () => {
  const phone = store()
  let now = 1000
  const log = new FaultLog(phone, randomUUID, () => now)
  log.add(board())
  now = 2000
  log.add(board())
  log.add(errorReport(thrown('TypeError', 'other', HERMES), BUILD))
  assert.deepEqual(log.items.map(i => [i.report.kind, i.times, i.sent, i.at]), [['screen', 2, 0, 2000], ['error', 1, 0, 2000]])
  assert.deepEqual(new FaultLog(phone, randomUUID).items, log.items)
  assert.equal(new FaultLog({ ...phone, get: () => '{"garbled' }, randomUUID).items.length, 0)

  log.forget()
  assert.deepEqual([log.items.length, new FaultLog(phone, randomUUID).items.length], [0, 0])
})

test('what is kept is bounded, the sent ones going first', () => {
  const log = new FaultLog(store(), randomUUID)
  const nth = n => ({ ...board(), app_build: String(n) })
  for (let n = 0; n < LIMIT; n += 1) log.add(nth(n))
  log.sent(nth(4), log.begin(log.items[4]), 'ov-1')
  log.add(nth(100))
  assert.deepEqual(log.items.map(i => i.report.app_build), ['0', '1', '2', '3', '5', '6', '7', '8', '9', '100'])
  log.add(nth(101))
  assert.equal(log.items[0].report.app_build, '1')
  for (let n = 0; n < MAX_TIMES + 5; n += 1) log.add(nth(102))
  assert.equal(log.items.at(-1).times, MAX_TIMES)
})

test('an error before the phone\'s first unlock joins what is kept, and writes over none of it', () => {
  const phone = store()
  new FaultLog(phone, randomUUID).add(board())
  phone.locked = true
  const log = new FaultLog(phone, randomUUID)
  log.add(board())
  log.add(errorReport(new Error('x'), BUILD))
  assert.equal(log.items.length, 2)
  phone.locked = false
  assert.deepEqual(log.items.map(i => [i.report.kind, i.times]), [['screen', 2], ['error', 1]])
})

/// A connection that says what it is sent, answering each by `answer`.
function runner(answer = () => ({ count: 1, task: 'ov-9' })) {
  const heard = new Set()
  const sent = []
  const ids = []
  const source = {
    status: { state: 'dialing', tries: 1 }, link: null,
    onStatus: listener => { heard.add(listener); return () => heard.delete(listener) },
    now(state, link) { Object.assign(source, { status: { state }, link }); for (const listener of [...heard]) listener() },
  }
  const core = { async call(call, arg) { const args = JSON.parse(arg); const { send_id, ...report } = args.report; ids.push(send_id); sent.push([call, args.link, report]); return JSON.stringify(await answer(args)) } }
  return { source, core, sent, ids, heard }
}
/// A runner that counts each send's id once, as crates/store/src/crash_signatures.rs does.
function counting() {
  const counted = new Map()
  return { count: () => [...counted.values()].reduce((a, b) => a + b, 0), take: ({ report }) => { counted.has(report.send_id) || counted.set(report.send_id, report.times); return { count: 1, task: 'ov-9' } } }
}
const refusal = (message, code) => Object.assign(new Error(message), code ? { code } : {})

test('what waits goes at the next connection, once, with how often it happened', async () => {
  const log = new FaultLog(store(), randomUUID)
  log.add(board())
  log.add(board())
  log.add(board())
  const { source, core, sent, heard } = runner()
  const stop = sendFaults(log, { core, source })
  source.now('dialing', 4)
  await settled()
  assert.equal(sent.length, 0, 'not while it dials')
  source.now('live', 4)
  source.now('live', 4)
  await settled()
  assert.deepEqual(sent, [['linkCrash', 4, fixture('screen.json')]])
  assert.deepEqual([log.waiting.length, log.items[0].sent, log.items[0].ticket], [0, 3, 'ov-9'])

  // A new one goes at once. One the runner has had waits for the next connection, and says only what is new.
  log.add(errorReport(new Error('x'), BUILD))
  log.add(board())
  log.add(board())
  await settled()
  assert.deepEqual(sent.slice(1).map(([, link, r]) => [link, r.kind, r.times]), [[4, 'error', 1]])
  source.now('lost', null)
  await settled()
  source.now('live', 5)
  await settled()
  assert.deepEqual(sent.slice(2).map(([, link, r]) => [link, r.kind, r.times]), [[5, 'screen', 2]])

  stop()
  log.add(errorReport(new RangeError('x'), BUILD))
  await settled()
  assert.deepEqual([sent.length, heard.size], [3, 0])
})

test('an error that keeps happening during its own call is one call on a connection, and the rest goes on the next', async () => {
  for (const before of [0, 1]) {
    const log = new FaultLog(store(), randomUUID)
    const { count, take } = counting()
    const { source, core, sent } = runner(args => { log.add(board()); log.add(board()); return take(args) })
    sendFaults(log, { core, source })
    if (before) {
      // One the runner had on a connection before this.
      log.add(board())
      source.now('live', 1)
      await settled()
      assert.deepEqual([sent.length, log.waiting.length], [1, 1])
      source.now('lost', null)
    } else log.add(board())
    sent.length = 0
    source.now('live', 2)
    await settled()
    assert.equal(sent.length, 1)
    // A different one still goes at once, and it brings none of the first with it.
    log.add(errorReport(new RangeError('x'), BUILD))
    await settled()
    assert.deepEqual(sent.map(([, , r]) => r.kind), ['screen', 'error'])
    source.now('lost', null)
    source.now('live', 3)
    await settled()
    assert.deepEqual(sent.slice(2).map(([, link, r]) => [link, r.kind, r.times]), [[3, 'screen', 4]])
    assert.equal(count(), log.items.reduce((n, item) => n + item.sent, 0))
  }
})

test('one that recurs while an unanswered send is settled goes once more, and no further', async () => {
  const log = new FaultLog(store(), randomUUID)
  log.add(board())
  log.begin(log.items[0])
  const { source, core, sent } = runner(() => { log.add(board()); return { count: 1, task: '' } })
  sendFaults(log, { core, source })
  source.now('live', 1)
  await settled()
  assert.deepEqual([sent.map(([, , r]) => r.times), log.waiting.length], [[1, 1], 1])
})

test('what is kept is one account\'s: the same one finds it again, and another drops it', () => {
  const phone = store()
  const log = new FaultLog(phone, randomUUID)
  log.add(board())
  assert.equal(log.claim('a'), false, 'from before any sign-in, it is the first account\'s')
  assert.deepEqual([log.claim('a'), new FaultLog(phone, randomUUID).claim('a'), log.items.length], [false, false, 1])

  // The store can't be read yet as the other signs in: nothing kept is written over, then none of it is taken.
  phone.locked = true
  const next = new FaultLog(phone, randomUUID)
  next.add(errorReport(new Error('x'), BUILD))
  next.claim('b')
  phone.locked = false
  assert.deepEqual(next.items, [])
  assert.doesNotMatch(phone.kept.get('faults'), /Board/)

  const last = new FaultLog(phone, randomUUID)
  last.add(board())
  assert.equal(last.claim('c'), true)
  assert.deepEqual([last.items.length, new FaultLog(phone, randomUUID).items.length], [0, 0])
  last.add(board())
  last.forget()
  assert.equal(last.claim('a'), false, 'signed out, they are no one\'s')
})

test('a runner that isn\'t the owner\'s, or is too old, takes none and they are kept', async () => {
  for (const no of [refusal('refused', 'not-yours'), refusal('refused', 'capability-unsupported'), refusal('closed'), refusal('timed_out'), refusal('protocol'), new Error('the core didn\'t answer linkCrash in 30000 ms')]) {
    const log = new FaultLog(store(), randomUUID)
    log.add(board())
    log.add(errorReport(new Error('x'), BUILD))
    const { source, core, sent } = runner(() => { throw no })
    sendFaults(log, { core, source })
    source.now('live', 1)
    await settled()
    log.add(errorReport(new RangeError('x'), BUILD))
    await settled()
    assert.equal(sent.length, 1, `${no.code ?? no.message}: asked once on a connection`)
    assert.equal(log.waiting.length, 3, no.message)
  }
})

test('one the runner will never take stops nothing behind it', async () => {
  const log = new FaultLog(store(), randomUUID)
  log.add(board())
  log.add(errorReport(new Error('x'), BUILD))
  const { source, core, sent } = runner(({ report }) => { if (report.kind === 'screen') throw refusal('refused', 'invalid-argument'); return { count: 1, task: '**not** a key' } })
  sendFaults(log, { core, source })
  for (const link of [1, 2]) { source.now('live', link); await settled() }
  assert.deepEqual(sent.map(([, , r]) => r.kind), ['screen', 'error'])
  assert.deepEqual(log.items.map(i => [i.refused, i.sent, i.ticket]), [[true, 0, undefined], [undefined, 1, undefined]], 'and only a ticket\'s key is taken for one')
})

test('a call a lost connection never answers holds up the next connection no longer than itself', async () => {
  const log = new FaultLog(store(), randomUUID)
  log.add(board())
  let give
  const { source, core, sent } = runner(({ link }) => link === 1 ? new Promise((_, fail) => { give = fail }) : { count: 1, task: '' })
  sendFaults(log, { core, source })
  source.now('live', 1)
  await settled()
  source.now('lost', null)
  source.now('live', 2)
  await settled()
  give(refusal('closed'))
  await settled()
  assert.deepEqual([sent.map(([, link]) => link), log.waiting.length], [[1, 2], 0])
})

test('an answer lost after the runner counted it is asked for again, and nothing counts twice', async () => {
  const phone = store()
  const log = new FaultLog(phone, randomUUID)
  for (let n = 0; n < 3; n += 1) log.add(board())
  const { count, take } = counting()
  let lose = true
  const { source, core, sent, ids } = runner(args => { const got = take(args); if (lose) throw refusal('closed'); return got })
  const stop = sendFaults(log, { core, source })
  source.now('live', 1)
  await settled()
  assert.deepEqual([count(), log.waiting.length], [3, 1])

  // It happens again, and the app is closed and opened, before the next connection: the same send, then what is new.
  log.add(board())
  stop()
  source.now('lost', null)
  lose = false
  const next = new FaultLog(phone, randomUUID)
  sendFaults(next, { core, source })
  source.now('live', 2)
  await settled()
  assert.deepEqual(sent.map(([, link, r]) => [link, r.times]), [[1, 3], [2, 3], [2, 1]])
  assert.deepEqual([ids[0] === ids[1], ids[1] === ids[2]], [true, false])
  assert.deepEqual([count(), next.items[0].times, next.items[0].sent, next.items[0].send], [4, 4, 4, undefined])
})

test('an answer for an item let go meanwhile is not taken for the one kept since', async () => {
  const log = new FaultLog(store(), randomUUID)
  log.add(board())
  const send = log.begin(log.items[0])
  log.forget()
  log.add(board())
  log.sent(board(), send, 'ov-9')
  assert.deepEqual([log.items[0].sent, log.waiting.length], [0, 1])
})

test('nothing is sent while the phone can\'t keep what it sent', async () => {
  const phone = store()
  phone.locked = true
  const log = new FaultLog(phone, randomUUID)
  log.add(board())
  const { source, core, sent } = runner()
  sendFaults(log, { core, source })
  source.now('live', 1)
  await settled()
  assert.equal(sent.length, 0)
  phone.locked = false
  source.now('live', 2)
  await settled()
  assert.deepEqual([sent.length, log.waiting.length], [1, 0])
})

test('the Account screen says what happened and whether it was sent', () => {
  const when = at => `day ${at}`
  const item = { report: board(), times: 1, sent: 0, at: 1 }
  assert.deepEqual(saysFault(item, when), { title: 'The “Board” screen couldn’t be shown: TypeError', happened: 'Once, on day 1', standing: 'Not sent yet. It goes to your runner when you next connect.' })
  assert.deepEqual(saysFault({ ...item, times: 3, sent: 3, sentAt: 2, ticket: 'ov-9' }, when), {
    title: 'The “Board” screen couldn’t be shown: TypeError', happened: '3 times, last on day 1', standing: 'Sent to your runner on day 2, which filed it as ov-9.',
  })
  // Every screen the app holds (App.tsx), each in the sentence.
  const said = Object.fromEntries(['Home', 'Plan', 'Needs', 'Board', 'Landings', 'Ticket', 'Device', 'Runner', 'Account', 'Orchestrator']
    .map(screen => [screen, saysFault({ ...item, report: errorReport(new TypeError('x'), BUILD, screen) }, when).title.replace(' screen couldn’t be shown: TypeError', '')]))
  assert.deepEqual(said, {
    Home: 'The “Home”', Plan: 'The “Plan”', Needs: 'The “Needs you”', Board: 'The “Board”', Landings: 'The “Landings”', Ticket: 'The ticket', Device: 'The “This device”', Runner: 'The runner', Account: 'The “Account”', Orchestrator: 'The orchestrator',
  })
  assert.match(saysFault({ ...item, times: 4, sent: 3, sentAt: 2 }, when).standing, /It has happened again since\.$/)
  assert.equal(saysFault({ ...item, refused: true }, when).standing, 'Your runner didn’t take it.')
  assert.equal(saysFault({ ...item, report: errorReport(new Error('x'), BUILD, 'App') }, when).title, 'The app couldn’t be shown: Error')
  assert.equal(saysFault({ ...item, report: crashReport({ ...fixture('signature.json'), exception_name: '' }) }, when).title, 'The app crashed: signal 6')
  assert.match(WHAT_IS_SENT, /no messages, ticket titles or keys/)
})

// ---- The app's own wiring (native.ts), over a stand-in for the platform ----

const phone = globalThis.__fcPhone = { kept: new Map(), before: [], crashes: [], told: new Set(), handler: null, rejected: null }
globalThis.__DEV__ = false
phone.handler = (error, fatal) => phone.before.push([error, fatal])
globalThis.ErrorUtils = { getGlobalHandler: () => phone.handler, setGlobalHandler: handler => { phone.handler = handler } }
globalThis.HermesInternal = { enablePromiseRejectionTracker: options => { phone.rejected = options } }
const STANDS = {
  'react-native': `export const Platform = { OS: 'ios', Version: '26.1', isPad: false }; export const AppState = { addEventListener: () => ({ remove() {} }) }`,
  'expo-application': `export const nativeApplicationVersion = '0.0.1'; export const nativeBuildVersion = '1093'`,
  'expo-crypto': `
    import { randomBytes } from 'node:crypto'
    export { randomUUID } from 'node:crypto'
    export const getRandomBytes = n => new Uint8Array(randomBytes(n))`,
  'expo-web-browser': `export const openAuthSessionAsync = async (url, to) => ({ type: 'success', url: to + '?code=c&state=' + new URL(url).searchParams.get('state') })`,
  // The kept lists' vault (ov-2207), which counts what clears it.
  '../kept/native': `export const vault = { clear() { phone.cleared = (phone.cleared ?? 0) + 1 }, keepOnly() {}, forget() {} }`,
  'expo-updates': `export const isEnabled = true, isEmbeddedLaunch = false, updateId = '3f2a1b2c-0000-4000-8000-000000000000'`,
  'expo-secure-store': `
    export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 1, WHEN_UNLOCKED_THIS_DEVICE_ONLY = 2
    export const getItem = key => phone.kept.get(key) ?? null
    export const setItem = (key, value) => { phone.kept.set(key, value) }`,
  '../../modules/fc-device': `export const FcDevice = {
    crashes: () => JSON.stringify(phone.crashes), forgetCrashes: n => { phone.crashes.splice(0, n) },
    addListener: (event, heard) => { phone.told.add(heard); return { remove() {} } },
  }`,
}
registerHooks({
  resolve: (specifier, context, next) => Object.hasOwn(STANDS, specifier) && /\/src\/(faults|account|drafts|places)\/native\.ts$/.test(context.parentURL ?? '')
    ? { url: `data:text/javascript,${encodeURIComponent(`const phone = globalThis.__fcPhone\n${STANDS[specifier]}`)}`, format: 'module', shortCircuit: true }
    : next(specifier, context),
})

test('the app keeps a crash from the launch before, an error and a rejection, and React Native still hears the error', async () => {
  phone.crashes.push(fixture('signature.json'), { kind: 'crash', frames: 'SENTINEL' })
  const { faults, saw } = await import('../src/faults/native.ts')
  assert.deepEqual([faults.items.map(i => i.report.kind), phone.crashes.length], [['crash'], 0])

  const error = thrown('TypeError', 'SENTINEL', HERMES)
  phone.handler(error, true)
  assert.deepEqual(phone.before, [[error, true]])
  assert.equal(faults.items.at(-1).report.app_build, '1093-3f2a1b2c', 'the update running is part of the build')
  saw(error, 'App')
  assert.equal(faults.items.length, 2, 'one error is one item, wherever it is caught')
  assert.equal(phone.rejected.allRejections, true)
  phone.rejected.onUnhandled(1, new RangeError('SENTINEL'))
  assert.deepEqual(faults.items.map(i => i.report.exception_name), ['NSInvalidArgumentException', 'TypeError', 'RangeError'])

  // On the next launch MetricKit tells of the crash React Native made of that error.
  phone.crashes.push({ ...fixture('signature.json'), exception_name: 'RCTFatalException' })
  for (const heard of phone.told) heard()
  assert.deepEqual([faults.items.length, phone.crashes.length], [3, 0])
  // With no error kept, it is all there is.
  faults.forget()
  phone.crashes.push({ ...fixture('signature.json'), exception_name: 'RCTFatalException' })
  for (const heard of phone.told) heard()
  assert.deepEqual(faults.items.map(i => i.report.exception_name), ['RCTFatalException'])
  assert.doesNotMatch(JSON.stringify([...phone.kept]), /SENTINEL/)
})

test('another account signing in after the first\'s sign-in ended is sent and shown none of the first\'s', async t => {
  const { faults } = await import('../src/faults/native.ts')
  const { relay, signOut } = await import('../src/account/native.ts')
  faults.forget()
  // The relay: `user` signs in, and every token and refresh of it is refused once `ended`.
  let user = 'a'
  let ended = false
  t.mock.method(globalThis, 'fetch', async url => {
    const signsIn = url.endsWith('/auth/token')
    return { status: ended && !signsIn ? 401 : 200, json: async () => signsIn ? { accessToken: 'A', refreshToken: 'R', userId: user, email: '' } : {} }
  })
  const signIn = async who => { user = who; ended = false; await relay.signIn() }
  const end = async () => { ended = true; await relay.call('directory/me', {}); assert.equal(relay.account, null) }

  await signIn('a')
  phone.handler(thrown('TypeError', 'SENTINEL', HERMES), false)
  await end()
  assert.equal(faults.items.length, 1)
  assert.equal(phone.cleared, 1, 'a sign-in the relay ended takes the kept lists')
  await signIn('a')
  assert.equal(faults.items.length, 1, 'the same account finds its own')
  await end()

  // One more waits in the device module, which the app hasn't been told of.
  phone.crashes.push(fixture('signature.json'))
  await signIn('b')
  assert.deepEqual([faults.items.length, phone.crashes.length], [0, 0])
  const { source, core, sent } = runner()
  const stop = sendFaults(faults, { core, source })
  source.now('live', 1)
  for (const heard of phone.told) heard()
  await settled()
  assert.deepEqual([sent, faults.items], [[], []])
  // B's own goes.
  phone.handler(new RangeError('x'), false)
  await settled()
  assert.deepEqual(sent.map(([, , r]) => r.exception_name), ['RangeError'])
  stop()

  phone.crashes.push(fixture('signature.json'))
  await signOut(null)
  assert.deepEqual([faults.items.length, phone.crashes.length], [0, 0])
})

test('it starts before the rest of the app, whose own first lines can fail', () => {
  const index = readFileSync(resolve(import.meta.dirname, '../index.ts'), 'utf8')
  assert.equal(/^import .*$/m.exec(index)[0], "import './src/faults/native'")
})
