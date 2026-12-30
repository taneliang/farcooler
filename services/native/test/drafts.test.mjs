// An unfinished message kept past the app's end (ov-2209, src/drafts/keep.ts):
// over Glacier's own store and actions, with a stand-in for the Keychain. A
// "restart" is a new store over the same one.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Drafts, MOST_REPLIES } from '../src/drafts/keep.ts'
import { nativeGlacier } from '../src/glacier.ts'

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

test('the oldest replies are what a full list loses', () => {
  const disk = phone()
  const app = start(new Drafts(disk.kept))
  for (let i = 0; i <= MOST_REPLIES; i++) app.actions.reply(`need-${i}`, 'x')
  app.tick()
  const { replies } = start(new Drafts(disk.kept)).store.read().ui
  assert.equal(Object.keys(replies).length, MOST_REPLIES)
  assert.equal(replies['need-0'], undefined)
})
