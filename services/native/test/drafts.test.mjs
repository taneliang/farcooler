// An unfinished message kept past the app's end (ov-2209, src/drafts/keep.ts):
// over Glacier's own store and actions, with a stand-in for the Keychain. A
// "restart" is a new store over the same one.

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { useCompose } from '@farcooler/glacier-core/select/compose'

import { Drafts, MOST_REPLIES } from '../src/drafts/keep.ts'
import { nativeGlacier } from '../src/glacier.ts'

const require = createRequire(import.meta.url)
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const phone = () => {
  const it = { value: null, locked: false, writes: 0 }
  it.kept = {
    get() { if (it.locked) throw new Error('locked'); return it.value },
    set(value) { if (it.locked) throw new Error('locked'); it.writes += 1; it.value = value },
  }
  return it
}

/// The app, started on `runner`: its store, what keeps it, and the timer it waits on.
function start(drafts, runner = 'r1', transport = {}) {
  const timers = []
  const glacier = nativeGlacier({ subscribe: () => () => {}, ...transport })
  const keeper = drafts.keep(runner, glacier.store, run => { timers.push(run); return () => timers.splice(timers.indexOf(run), 1) })
  const tick = () => timers.splice(0).forEach(run => run())
  const box = key => glacier.store.read().ui.drafts[key]
  return { ...glacier, keeper, tick, box }
}

const type = (app, key, text) => app.actions.draft(key, { text, pasted: [], notSent: false })

test('words are there after a restart, per runner, workspace, ticket and reply', () => {
  const disk = phone(), drafts = new Drafts(disk.kept)
  const app = start(drafts)
  type(app, 'w1', 'to the orchestrator')
  app.actions.draft('ticket:t1', { text: 'on a ticket', pasted: [{ start: 0, end: 2 }] })
  app.actions.reply('need-1', 'a reply')
  assert.equal(disk.writes, 0, 'typing waits')
  app.tick()
  assert.equal(disk.writes, 1)

  const again = start(new Drafts(disk.kept))
  assert.equal(again.box('w1').text, 'to the orchestrator')
  assert.equal(again.box('w1').unsure, undefined)
  assert.deepEqual(again.box('ticket:t1').pasted, [{ start: 0, end: 2 }])
  assert.equal(again.store.read().ui.replies['need-1'], 'a reply')
  assert.equal(start(new Drafts(disk.kept), 'r2').box('w1'), undefined)
})

test('leaving the front writes at once', () => {
  const disk = phone()
  const app = start(new Drafts(disk.kept))
  type(app, 'w1', 'half')
  app.keeper.flush()
  assert.equal(start(new Drafts(disk.kept)).box('w1').text, 'half')
})

test('sent words and a taken reply go at once', () => {
  const disk = phone()
  const app = start(new Drafts(disk.kept))
  type(app, 'w1', 'send me')
  app.actions.reply('need-1', 'yes')
  app.tick()
  app.actions.draft('w1', { sending: true })
  app.actions.draft('w1', { sending: false, text: '', pasted: [] })
  app.actions.reply('need-1', null)
  const again = start(new Drafts(disk.kept))
  assert.equal(again.box('w1'), undefined)
  assert.deepEqual(again.store.read().ui.replies, {})
})

test('words on their way when the app ended come back marked, and nothing is sent', () => {
  const disk = phone()
  const app = start(new Drafts(disk.kept))
  type(app, 'w1', 'did it arrive?')
  app.actions.draft('w1', { sending: true })
  // The app ends here: no tick, no flush.
  const sent = []
  const again = start(new Drafts(disk.kept), 'r1', { write: async write => { sent.push(write) } })
  assert.equal(again.box('w1').text, 'did it arrive?')
  assert.equal(again.box('w1').unsure, true)
  assert.equal(again.box('w1').sending, false)
  assert.equal(again.box('w1').notSent, false, 'so no Retry')
  assert.deepEqual(sent, [])
  // And again, after words typed on to it.
  type(again, 'w1', 'did it arrive? still')
  again.tick()
  assert.equal(start(new Drafts(disk.kept)).box('w1').unsure, true)
})

test('waiting files are named, not kept, until one is attached again', async () => {
  const disk = phone()
  const app = start(new Drafts(disk.kept))
  app.actions.draft('w1', { files: [{ id: 1, name: 'shot.png', image: true, data: 'SENTINEL' }] })
  app.tick()
  assert.ok(!disk.value.includes('SENTINEL'))
  const again = start(new Drafts(disk.kept))
  assert.deepEqual(again.box('w1').dropped, ['shot.png'])
  assert.equal(again.box('w1').files, undefined)
  again.actions.draft('w1', { text: 'x' })
  again.tick()
  assert.deepEqual(start(new Drafts(disk.kept)).box('w1').dropped, ['shot.png'], 'a second restart still says so')
  await again.actions.attach('w1', [{ name: 'shot.png', type: 'image/png', size: 1, arrayBuffer: async () => new Uint8Array([1]).buffer }])
  assert.equal(again.box('w1').files.length, 1)
  assert.equal(again.box('w1').dropped, undefined)
})

const shot = name => ({ id: name, name, image: true, data: 'x' })
const picked = name => ({ name, type: 'image/png', size: 1, arrayBuffer: async () => new Uint8Array([1]).buffer })

for (const [what, text] of [['files alone', ''], ['words and files', 'look']]) {
  test(`${what} on their way when the app ended come back marked, past a second restart`, () => {
    const disk = phone()
    const app = start(new Drafts(disk.kept))
    app.actions.draft('w1', { text, files: [shot('shot.png')] })
    app.actions.draft('w1', { sending: true })
    const again = start(new Drafts(disk.kept))
    assert.equal(again.box('w1').unsure, true)
    assert.deepEqual(again.box('w1').dropped, ['shot.png'])
    // Something else changes the box, so it is written again.
    again.actions.draft('w1', { notSent: false, dropped: [...again.box('w1').dropped] })
    again.tick()
    const third = start(new Drafts(disk.kept))
    assert.equal(third.box('w1').unsure, true)
    // Words emptied, the names are still there, and so is the mark.
    type(third, 'w1', '')
    assert.equal(third.box('w1').unsure, true)
    third.actions.draft('w1', { unsure: false, dropped: undefined })
    third.tick()
    assert.equal(start(new Drafts(disk.kept)).box('w1'), undefined, 'dismissed')
  })
}

test('words cleared while files are on their way leave the mark', () => {
  const disk = phone()
  const app = start(new Drafts(disk.kept))
  app.actions.draft('w1', { text: 'look', files: [shot('shot.png')] })
  app.actions.draft('w1', { sending: true })
  type(app, 'w1', '')
  assert.equal(start(new Drafts(disk.kept)).box('w1').unsure, true)
})

test('a mark with nothing left beside it goes', () => {
  const app = start(new Drafts(phone().kept))
  app.actions.draft('w1', { text: 'x', unsure: true })
  type(app, 'w1', '')
  assert.equal(app.box('w1').unsure, false)
})

test('attaching one of two dropped files leaves the other named', async () => {
  const app = start(new Drafts(phone().kept))
  app.actions.draft('w1', { dropped: ['a.png', 'b.png'], unsure: true })
  await app.actions.attach('w1', [picked('a.png')])
  assert.deepEqual(app.box('w1').dropped, ['b.png'])
  await app.actions.attach('w1', [picked('b.png')])
  assert.equal(app.box('w1').dropped, undefined)
  assert.equal(app.box('w1').unsure, true, 'still said, until sent')
})

test('Sign Out forgets, and a keeper from before writes nothing after it', () => {
  const disk = phone(), drafts = new Drafts(disk.kept)
  const app = start(drafts)
  type(app, 'w1', 'private')
  app.tick()
  type(app, 'w1', 'private, and more')
  drafts.forget()
  app.tick()
  app.keeper.stop()
  assert.equal(disk.value, '')
})

test("another account's words go", () => {
  const disk = phone(), drafts = new Drafts(disk.kept)
  drafts.claim('a')
  const app = start(drafts)
  type(app, 'w1', 'mine')
  app.tick()
  drafts.claim('a')
  assert.equal(start(drafts).box('w1').text, 'mine')
  drafts.claim('b')
  assert.equal(start(drafts).box('w1'), undefined)
})

test('a locked phone loses nothing: not what is kept, nor what is typed', () => {
  const disk = phone()
  const first = start(new Drafts(disk.kept))
  type(first, 'w1', 'kept')
  first.tick()
  disk.locked = true
  const app = start(new Drafts(disk.kept))
  type(app, 'w2', 'typed while unreadable')
  app.tick()
  disk.locked = false
  app.keeper.flush()
  assert.equal(app.box('w1').text, 'kept')
  const again = start(new Drafts(disk.kept))
  assert.equal(again.box('w1').text, 'kept')
  assert.equal(again.box('w2').text, 'typed while unreadable')
})

/// A runner asking about `ticket`: the Needs you item as it is read, and one that leaves a reply's write unsettled.
const need = (since, id = 'decision:t1') => ({ id, v: since, runner: '', since })
const asks = (app, ...needs) => {
  app.store.apply({ need: { put: needs } })
  app.store.topic('needs', { status: 'live', cursor: null, more: null })
}
const decide = body => ({ how: 'decide', task: 't1', body })
const replyOf = app => app.store.read().ui.replies['decision:t1']
const markOf = app => app.store.read().ui.replyMarks['decision:t1']

/// The app with a reply to `need(5)` written, then `write` behind Send.
function replying(write) {
  const disk = phone()
  const app = start(new Drafts(disk.kept), 'r1', { write })
  asks(app, need(5))
  app.actions.reply('decision:t1', 'yes, ship it')
  app.tick()
  return { disk, app }
}

test('a reply on its way when the app ended comes back marked, on its own question', () => {
  const { disk, app } = replying(() => new Promise(() => {}))
  void app.actions.answer('decision:t1', decide('yes, ship it'))
  const sent = []
  const again = start(new Drafts(disk.kept), 'r1', { write: async write => { sent.push(write) } })
  asks(again, need(5))
  assert.equal(replyOf(again), 'yes, ship it')
  assert.equal(markOf(again), 'unsure')
  assert.deepEqual(sent, [])
})

test('a kept reply goes once another question has its place', () => {
  const { disk, app } = replying(() => new Promise(() => {}))
  void app.actions.answer('decision:t1', decide('yes, ship it'))
  const again = start(new Drafts(disk.kept))
  assert.equal(replyOf(again), 'yes, ship it', 'not before Needs you is read')
  asks(again, need(9))
  assert.equal(replyOf(again), undefined)
  assert.equal(markOf(again), undefined)
  assert.deepEqual(start(new Drafts(disk.kept)).store.read().ui.replies, {})
})

test('a kept reply stays while an ask on its ticket hides its question', () => {
  const { disk } = replying(async () => null)
  const again = start(new Drafts(disk.kept))
  // The runner lists one item a ticket: the ask, not the decision under it.
  asks(again, need(7, 'ask:a1'))
  again.keeper.flush()
  assert.equal(replyOf(again), 'yes, ship it')
  const third = start(new Drafts(disk.kept))
  asks(third, need(7, 'ask:a1'))
  asks(third, need(5))
  assert.equal(replyOf(third), 'yes, ship it')
  // Still known as its own question's, not the next one's.
  asks(third, need(9))
  assert.equal(replyOf(third), undefined)
})

test('the old list the app opens with says nothing about a kept reply', () => {
  const { disk } = replying(async () => null)
  const again = start(new Drafts(disk.kept))
  // The kept lists (ov-2207) are restored before the drafts are, and can be older than the reply.
  again.store.apply({ need: { put: [need(2)] } })
  again.store.topic('needs', { status: 'resyncing', cursor: null, more: null })
  assert.equal(replyOf(again), 'yes, ship it')
  asks(again, need(5))
  assert.equal(replyOf(again), 'yes, ship it')
})

test('the next question on a ticket starts with no reply', () => {
  const { app, disk } = replying(async () => null)
  asks(app, need(9))
  assert.equal(replyOf(app), undefined)
  assert.deepEqual(start(new Drafts(disk.kept)).store.read().ui.replies, {})
})

const failing = error => async () => { throw Object.assign(new Error(error.message), error) }
// The Enter between turns passes tmux's own error on (ov-2209).
const timedOut = { message: 'refused', code: 'tmux-timed-out', what: '' }
const gone = { message: 'refused', code: 'tmux-unavailable', what: '' }

test('a reply nothing said the outcome of stays marked; one the runner refused does not', async () => {
  const lost = replying(failing({ message: 'closed' }))
  assert.equal(await lost.app.actions.answer('decision:t1', decide('yes, ship it')), false)
  assert.equal(markOf(lost.app), 'unsure')
  const again = start(new Drafts(lost.disk.kept))
  asks(again, need(5))
  assert.equal(markOf(again), 'unsure')

  for (const error of [{ message: 'refused', code: 'resource-conflict', what: 'unconfirmed' }, { message: 'refused', code: 'operation-failed' }, timedOut, gone]) {
    const sent = replying(failing(error))
    await sent.app.actions.answer('decision:t1', decide('yes, ship it'))
    assert.equal(markOf(sent.app), 'unsure')
  }

  const refused = replying(failing({ message: 'refused', code: 'resource-conflict' }))
  await refused.app.actions.answer('decision:t1', decide('yes, ship it'))
  assert.equal(markOf(refused.app), undefined)
  assert.equal(replyOf(refused.app), 'yes, ship it')
})

/// What `useCompose` writes to the store around a send, over the real store and actions.
for (const [what, error, unsure] of [
  ['the runner refused', { message: 'refused', what: 'not_running' }, false],
  ['nothing answered', { message: 'closed' }, true],
  ['the runner sent but never saw taken', { message: 'refused', code: 'resource-conflict', what: 'unconfirmed' }, true],
  ['whose Enter failed', { message: 'refused', code: 'operation-failed' }, true],
  ['whose Enter timed out in tmux', timedOut, true],
  ['whose Enter tmux failed', gone, true],
]) {
  test(`say tells apart a send ${what}`, async () => {
    const app = start(new Drafts(phone().kept), 'r1', { write: failing(error) })
    let lost = false
    await app.actions.say('term', 'hello', [], [], () => { lost = true })
    assert.equal(lost, unsure)
  })
}

test("another message going doesn't mark the box's words", () => {
  const disk = phone()
  const app = start(new Drafts(disk.kept))
  type(app, 'w1', 'mine, unsent')
  app.actions.draft('w1', { sending: true, aside: true })
  assert.equal(start(new Drafts(disk.kept)).box('w1').unsure, undefined)
})

/// The composer's own `send` and `submit` under `key`, delivering through the runner's `say`.
function composer(app, key) {
  let compose
  const Box = () => {
    compose = useCompose(key, (text, pasted, files, unheard) => app.actions.say('term', text, pasted, files, unheard))
    return null
  }
  renderToStaticMarkup(createElement(GlacierContext.Provider, { value: app }, createElement(Box)))
  return compose
}

const closed = { message: 'closed' }, refusal = { message: 'refused', what: 'not_running' }

for (const [what, error] of [['refuses it', refusal], ['never answers', closed]]) {
  test(`a restored message sent again keeps its mark and names when the runner ${what}`, async () => {
    const disk = phone()
    const app = start(new Drafts(disk.kept))
    app.actions.draft('w1', { text: 'look', files: [shot('shot.png')] })
    app.actions.draft('w1', { sending: true })
    const again = start(new Drafts(disk.kept), 'r1', { write: failing(error) })
    composer(again, 'w1').submit()
    await new Promise(done => setImmediate(done))
    assert.equal(again.box('w1').notSent, true)
    const third = start(new Drafts(disk.kept))
    assert.equal(third.box('w1').unsure, true)
    assert.deepEqual(third.box('w1').dropped, ['shot.png'])
  })
}

const unconfirmed = { message: 'refused', code: 'resource-conflict', what: 'unconfirmed' }

test('words that may have arrived come back marked; refused words do not', async () => {
  for (const [error, unsure] of [[closed, true], [unconfirmed, true], [timedOut, true], [gone, true], [refusal, undefined]]) {
    const disk = phone()
    const app = start(new Drafts(disk.kept), 'r1', { write: failing(error) })
    type(app, 'w1', 'hello')
    await composer(app, 'w1').send('hello', [])
    assert.equal(start(new Drafts(disk.kept)).box('w1').unsure, unsure)
  }
})

test('a first-run ask that goes leaves the mark and names of the words still in the box', async () => {
  const disk = phone()
  const app = start(new Drafts(disk.kept), 'r1', { write: async () => null })
  app.actions.draft('w1', { text: 'restored', unsure: true, dropped: ['shot.png'] })
  await composer(app, 'w1').send('what is next?', [])
  assert.equal(app.box('w1').text, 'restored')
  assert.equal(app.box('w1').unsure, true)
  assert.deepEqual(app.box('w1').dropped, ['shot.png'])
  // And the box's own words going take them.
  await composer(app, 'w1').send('restored', [])
  assert.equal(app.box('w1').unsure, false)
  assert.equal(app.box('w1').dropped, undefined)
})

test('a first-run ask that may have arrived comes back marked in an empty box', async () => {
  for (const [error, unsure] of [[closed, true], [unconfirmed, true], [refusal, undefined]]) {
    const disk = phone()
    const app = start(new Drafts(disk.kept), 'r1', { write: failing(error) })
    // The box is empty, so these words are not its own.
    await composer(app, 'w1').send('what is next?', [])
    assert.equal(app.box('w1').text, 'what is next?')
    assert.equal(app.box('w1').unsure, unsure)
    assert.equal(start(new Drafts(disk.kept)).box('w1').unsure, unsure)
  }
})

test('the oldest replies are what a full list loses', () => {
  const disk = phone()
  const app = start(new Drafts(disk.kept))
  for (let i = 0; i <= MOST_REPLIES; i++) app.actions.reply(`need-${i}`, 'x')
  app.tick()
  const { replies } = start(new Drafts(disk.kept)).store.read().ui
  assert.equal(Object.keys(replies).length, MOST_REPLIES)
  assert.equal(replies['need-0'], undefined)
})
