// A message sent from the app's box (ov-2236): a bubble in the thread at once, until the thread's own row of it. Over
// Glacier's own store and actions, with a stand-in for the runner and the Keychain.

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

import { usePosting } from '@farcooler/glacier-core/select/compose'
import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { failedAmong, toNotes, toThread, withOutgoing } from '@farcooler/glacier-core/select/outgoing'

import { Drafts } from '../src/drafts/keep.ts'
import { saysOutgoing } from '../src/drafts/words.ts'
import { MAYBE_SENT } from '../src/shared/words.ts'
import { nativeGlacier } from '../src/glacier.ts'

const require = createRequire(import.meta.url)
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const turn = () => new Promise(done => setImmediate(done))
const disk = () => { const it = { value: null }; it.kept = { get: () => it.value, set: value => { it.value = value } }; return it }

/// The app over `disk`, its thread `t` read and empty. Each write waits for `answers.shift()`: null takes it, else it is what the runner says.
function start(on = disk(), status = 'live') {
  const written = [], waiting = []
  const glacier = nativeGlacier({ subscribe: () => () => {}, write: what => {
    written.push(what.text)
    return new Promise((done, fail) => waiting.push(error => error ? fail(Object.assign(new Error(error.message), error)) : done(null)))
  } })
  const timers = []
  const keeper = new Drafts(on.kept).keep('r1', glacier.store, run => { timers.push(run); return () => timers.splice(timers.indexOf(run), 1) })
  glacier.store.topic('thread:t', { status, cursor: 'c' })
  let ord = 0
  const app = {
    ...glacier, on, keeper, written,
    box: () => glacier.store.read().ui.drafts.w,
    /// The bubbles that are drawn: one whose row is in the thread already isn't.
    drawn: () => withOutgoing([], app.box()?.out, 'thread:t').length,
    out: () => (app.box()?.out ?? []).map(({ text, state, unsure }) => [text, state, ...(unsure ? ['unsure'] : [])]),
    answer: async error => { waiting.shift()(error); await turn() },
    row: (text, more = {}) => { ord += 1; const id = more.id ?? `r${ord}`; glacier.store.apply({ row: { put: [{ v: 1, thread: 't', ord, kind: 'turn', text, ...more, id }] } }, 'thread:t'); return id },
    /// A row that waits in a busy agent's own queue, and what it becomes: the turn, in the same change.
    waiting: text => app.row(text, { id: `queued:${ord + 1}`, note: 'Waiting to send' }),
    /// One the runner holds. It goes by itself, and the agent's own row comes from its log.
    held: text => app.row(text, { id: `held:${ord + 1}`, note: 'Waiting to send' }),
    /// The runner reads the thread again: what it holds is the newest line there, under the id it had.
    moves: row => { ord += 1; glacier.store.apply({ row: { put: [{ ...glacier.store.read().server.row.byId.get(row), v: ord, ord }] } }, 'thread:t') },
    /// The thread is read anew, as after a runner's restart: `rows` are all there is, numbered from 0. Each is an id that was there, or a row.
    again: (...rows) => {
      const had = glacier.store.read().server.row.byId
      ord = rows.length - 1
      glacier.store.replace('thread:t', { row: { put: rows.map((row, i) => typeof row === 'string' ? { ...had.get(row), v: `again ${i}`, ord: i } : { v: `again ${i}`, thread: 't', kind: 'turn', ...row, ord: i }) } })
    },
    goes: row => glacier.store.apply({ row: { drop: [row] } }, 'thread:t'),
    becomes: (row, text) => { ord += 1; glacier.store.apply({ row: { put: [{ id: `r${ord}`, v: 1, thread: 't', ord, kind: 'turn', text }], drop: [row] } }, 'thread:t') },
    type: text => glacier.actions.draft('w', { text }),
    /// The box's own hook.
    get compose() {
      let compose
      const Box = () => { compose = usePosting('w', toThread('t'), (text, files, unheard) => glacier.actions.say('t', text, [], files, unheard)); return null }
      renderToStaticMarkup(createElement(GlacierContext.Provider, { value: glacier }, createElement(Box)))
      return compose
    },
    send: text => { app.type(text); app.compose.submit() },
  }
  return app
}
const refused = { message: 'refused', what: 'not_running' }, lost = { message: 'closed' }

test('a message is in the thread and out of the box in the same change, before the runner has said anything', async () => {
  const app = start()
  app.type('look at this')
  const seen = []
  const stop = app.store.subscribe(() => { const { text, out = [] } = app.box(); seen.push([text, out.length]) })
  app.compose.submit()
  stop()
  assert.deepEqual(seen, [['', 1]], 'never in both, nor in neither')
  assert.deepEqual(app.out(), [['look at this', 'sending']])
  await app.answer(null)
  assert.deepEqual(app.out(), [['look at this', 'sent']])
  const row = app.row('look at this')
  assert.deepEqual(app.out(), [], 'its own row takes its place')
  assert.equal(app.box().delivered, row)
  assert.deepEqual(app.written, ['look at this'])
})

test('an empty box sends nothing', () => {
  const app = start()
  app.send('  \n')
  assert.deepEqual([app.written, app.out()], [[], []])
})

test('a row that comes before the runner\'s answer is that message, and it is not sent or said again', async () => {
  const app = start()
  app.send('early')
  const row = app.row('early')
  assert.deepEqual([app.drawn(), app.out()], [0, [['early', 'sending']]], 'its row is drawn, and it is held until the answer')
  await app.answer(lost)
  assert.equal(app.box().delivered, row)
  assert.deepEqual([app.out(), app.written], [[], ['early']])
})

test('messages go one at a time, in order, and two that say the same are two', async () => {
  const app = start()
  for (const text of ['yes', 'yes', 'and']) app.send(text)
  assert.deepEqual(app.written, ['yes'])
  await app.answer(null)
  assert.deepEqual(app.written, ['yes', 'yes'])
  app.row('yes')
  assert.deepEqual([app.out(), app.drawn()], [[['yes', 'sending'], ['and', 'sending']], 2], 'one row is one message')
  await app.answer(null)
  await app.answer(null)
  assert.equal(app.out().length, 2)
  app.row('yes')
  app.row('and')
  assert.deepEqual([app.out(), app.written.length], [[], 3])
})

test('a refused message stays in the thread with why, whatever comes after it, until it is sent again', async () => {
  const app = start()
  app.send('do it')
  await app.answer(refused)
  assert.deepEqual(app.out(), [['do it', 'failed']])
  app.row('do it')
  assert.equal(app.out().length, 1, 'it surely isn\'t that row')
  app.compose.again(app.box().out[0].id)
  app.compose.again(app.box().out[0].id)
  assert.deepEqual([app.written.length, app.out()], [2, [['do it', 'sending']]], 'two taps are one send')
  await app.answer(null)
  app.row('do it')
  assert.deepEqual(app.out(), [])
})

test('one nobody answered for may have arrived: its row clears it, and other words do not', async () => {
  const app = start()
  app.send('ship it')
  await app.answer(lost)
  assert.deepEqual(app.out(), [['ship it', 'failed', 'unsure']])
  app.row('something else')
  assert.equal(app.out().length, 1)
  app.row('ship  it\n')
  assert.deepEqual(app.out(), [])
  // Refused on a second try, it may still have arrived the first time.
  app.send('again')
  await app.answer(lost)
  app.compose.again(app.box().out[0].id)
  await app.answer(refused)
  assert.deepEqual(app.out(), [['again', 'failed', 'unsure']])
})

test('a message behind another is not taken for a row before the runner is given it', async () => {
  const app = start()
  app.actions.draft('w', { text: 'look', files: [{ id: 1, name: 'shot.png' }] })
  app.compose.submit()
  app.send('yes')
  // Another device's, or an older message's turn.
  app.row('yes')
  assert.deepEqual([app.written, app.out(), app.drawn()], [['look'], [['look', 'sending'], ['yes', 'sending']], 2])
  await app.answer(null)
  assert.deepEqual(app.written, ['look', 'yes'], 'it goes')
  await app.answer(refused)
  assert.deepEqual(app.out().at(-1), ['yes', 'failed'])
})

test('a row that waits and the turn it becomes are one message', async () => {
  const app = start()
  app.send('continue')
  await app.answer(null)
  const first = app.waiting('continue')
  assert.deepEqual(app.out(), [])
  app.send('continue')
  await app.answer(lost)
  app.becomes(first, 'continue')
  assert.deepEqual(app.out(), [['continue', 'failed', 'unsure']], 'only the first arrived')
  // The second's own.
  const second = app.waiting('continue')
  assert.deepEqual(app.out(), [])
  // Nor is that one's turn a third's, sent meanwhile.
  app.send('continue')
  app.becomes(second, 'continue')
  assert.equal(app.drawn(), 1)
  await app.answer(refused)
  assert.deepEqual(app.out(), [['continue', 'failed']])
})

test('nor are they two where the second was on its way before the first had a row, where another device sent it, or after the app is opened again', async () => {
  const long = 'word '.repeat(60).trim(), cut = `${long.slice(0, 200)}\u2026`
  for (const [words, shown] of [['continue', 'continue'], [long, cut]]) {
    const on = disk(), app = start(on)
    app.send(words)
    await app.answer(null)
    app.send(words)
    const first = app.waiting(shown)
    await app.answer(lost)
    assert.deepEqual(app.out(), [[words, 'failed', 'unsure']])
    // The app ends here, or doesn't.
    const then = disk()
    then.kept.set(on.kept.get())
    app.becomes(first, words)
    assert.deepEqual(app.out(), [[words, 'failed', 'unsure']])
    const again = start(then, 'opening')
    // A thread is live once it is read, whole.
    again.row('from before')
    again.row(words)
    again.store.topic('thread:t', { status: 'live' })
    assert.deepEqual(again.out(), [[words, 'failed', 'unsure']], 'the first one\'s turn')
    again.row(words)
    assert.deepEqual(again.out(), [])
  }
  const app = start(), theirs = app.waiting('ok')
  app.send('ok')
  await app.answer(lost)
  app.becomes(theirs, 'ok')
  assert.deepEqual(app.out(), [['ok', 'failed', 'unsure']])
})

test('what waited and was taken into a turn under way becomes nothing, and the next message has its own line', async () => {
  const app = start(), first = app.waiting('ok')
  app.send('ok')
  await app.answer(lost)
  app.goes(first)
  assert.equal(app.out().length, 1)
  app.row('ok')
  assert.deepEqual(app.out(), [])
})

/// What the runner held, and the agent's own row of it, in every order they come.
const ORDERS = {
  'it goes, then its turn comes': (app, held, text) => { app.goes(held); app.row(text) },
  'its turn comes, then it goes': (app, held, text) => { app.row(text); app.goes(held) },
  'it goes, then waits in the agent\'s queue': (app, held, text) => { app.goes(held); app.becomes(app.waiting(text), text) },
  'it waits in the agent\'s queue, then goes': (app, held, text) => { const row = app.waiting(text); app.goes(held); app.becomes(row, text) },
  'it waits in the agent\'s queue, is its turn, then goes': (app, held, text) => { app.becomes(app.waiting(text), text); app.goes(held) },
}
for (const [order, comes] of Object.entries(ORDERS)) {
  const unsure = [['continue', 'failed', 'unsure']]
  test(`what the runner held is one message with what it becomes: ${order}`, async () => {
    const app = start()
    app.send('continue')
    await app.answer(null)
    const held = app.held('continue')
    assert.deepEqual(app.out(), [])
    app.send('continue')
    await app.answer(lost)
    comes(app, held, 'continue')
    assert.deepEqual(app.out(), unsure, 'only the first arrived')
    app.row('continue')
    assert.deepEqual(app.out(), [], 'the second\'s own')
  })

  test(`and so while the second is on its way: ${order}`, async () => {
    for (const [answer, left] of [[lost, unsure], [refused, [['continue', 'failed']]]]) {
      const app = start(), held = app.held('continue')
      app.send('continue')
      comes(app, held, 'continue')
      await app.answer(answer)
      assert.deepEqual(app.out(), left)
      if (answer === lost) { app.row('continue'); assert.deepEqual(app.out(), []) }
    }
  })
}

test('what the runner held is never a later message, wherever a new reading of the thread puts it', async () => {
  // Each: what the runner says of the second message, and what is left of it.
  for (const [answer, left] of [[lost, [['continue', 'failed', 'unsure']]], [refused, [['continue', 'failed']]], [null, [['continue', 'sent']]]]) {
    for (const when of ['on its way', 'answered']) {
      const app = start()
      app.send('continue')
      await app.answer(null)
      const held = app.held('continue')
      app.row('still on the first thing', { kind: 'prose' })
      app.send('continue')
      if (when === 'on its way') app.moves(held)
      assert.equal(app.drawn(), 1, 'the old row isn\'t drawn for it')
      await app.answer(answer)
      app.moves(held)
      assert.deepEqual(app.out(), left, when)
      if (answer !== lost) continue
      // Its words are kept, and are there when the app is opened again.
      const again = start(app.on, 'opening')
      for (const text of ['one', 'two', 'three']) again.row(text, { kind: 'prose' })
      again.row('continue', { id: held, note: 'Waiting to send' })
      again.store.topic('thread:t', { status: 'live' })
      for (const each of [app, again]) {
        assert.deepEqual(each.out(), left)
        // The held one's turn comes, it is put last once more, and it goes.
        each.row('continue')
        each.moves(held)
        assert.deepEqual(each.out(), left)
        each.goes(held)
        assert.deepEqual(each.out(), left, 'only the first arrived')
        each.held('continue')
        assert.deepEqual(each.out(), [], 'the second\'s own')
      }
    }
  }
})

test('a message sent after what the runner held has gone, and before its turn has come, isn\'t that turn', async () => {
  const app = start(), held = app.held('continue')
  app.goes(held)
  app.send('continue')
  await app.answer(lost)
  // The app ends here, or doesn't.
  const then = disk()
  then.kept.set(app.on.kept.get())
  app.row('continue')
  assert.deepEqual(app.out(), [['continue', 'failed', 'unsure']])
  const again = start(then, 'opening')
  again.row('from before')
  again.row('continue')
  again.store.topic('thread:t', { status: 'live' })
  assert.deepEqual(again.out(), [['continue', 'failed', 'unsure']])
  for (const each of [app, again]) { each.row('continue'); assert.deepEqual(each.out(), []) }
  // Once its turn is there, nothing is waited for.
  app.send('continue')
  await app.answer(lost)
  app.row('continue')
  assert.deepEqual(app.out(), [])
})

test('of two sent after what the runner held, its turn is neither\'s that may not have arrived', async () => {
  const app = start(), held = app.held('ok')
  app.send('ok')
  await app.answer(null)
  app.send('ok')
  await app.answer(lost)
  app.goes(held)
  app.row('ok')
  app.row('ok')
  assert.deepEqual(app.out(), [['ok', 'failed', 'unsure']], 'the held one\'s, and the one\'s the runner took')
  app.row('ok')
  assert.deepEqual(app.out(), [])
})

test('another that the runner holds is another message, and one it gave up keeps no bubble there', async () => {
  const app = start(), first = app.held('ok')
  app.send('ok')
  await app.answer(lost)
  app.goes(first)
  app.held('ok')
  assert.deepEqual(app.out(), [], 'the second\'s own')
  const next = start(), gone = next.held('push it')
  next.goes(gone)
  next.row('That wasn\'t sent.', { kind: 'notice' })
  next.send('push it')
  next.row('push it')
  await next.answer(null)
  assert.deepEqual(next.out(), [])
})

/// Each: what the runner says, and what is left of the message before its row is there.
const ANSWERS = [[lost, [['deploy it', 'failed', 'unsure']]], [null, [['deploy it', 'sent']]]]

test('a message is found in a thread that was read anew, where every row is lower than it was', async () => {
  for (const [answer, left] of ANSWERS) for (const when of ['answered', 'on its way']) for (const seen of ['by the new reading', 'before it']) {
    const app = start(), said = [when, seen, String(answer?.message)].join(', ')
    const first = app.row('look around'), held = app.held('and the tests')
    app.goes(held)
    const tests = app.row('and the tests'), prose = app.row('They pass.', { kind: 'prose' })
    // What an agent's hook said first, which its log then has.
    const copies = ['a', 'b', 'c'].map(id => app.row('Done.', { id: `hprose:${id}`, kind: 'prose' }))
    copies.forEach(app.goes)
    app.send('deploy it')
    if (when === 'answered') await app.answer(answer)
    const then = disk()
    then.kept.set(app.on.kept.get())
    if (seen === 'before it') app.row('deploy it', { id: 'own' })
    app.again(first, tests, prose)
    if (when === 'answered' && seen !== 'before it') assert.deepEqual(app.out(), left, said)
    app.again(first, tests, prose, { id: 'own', text: 'deploy it' })
    assert.equal(app.drawn(), 0, said)
    if (when === 'on its way') await app.answer(answer)
    assert.deepEqual([app.out(), app.box().delivered], [[], 'own'], said)

    if (when === 'answered' && answer === null) continue
    // The app was closed meanwhile.
    const opened = start(then, 'opening')
    opened.again({ id: first, text: 'look around' }, { id: tests, text: 'and the tests' }, { id: prose, kind: 'prose', text: 'They pass.' }, { id: 'own', text: 'deploy it' })
    assert.equal(opened.out().length, 1)
    opened.store.topic('thread:t', { status: 'live' })
    assert.deepEqual(opened.out(), [], said)
  }
})

test('nor does a new reading give it an older line, or one that waited, whatever number that has now', async () => {
  const unsure = [['ok', 'failed', 'unsure']]
  const app = start(), old = app.row('ok'), notice = app.row('Asked', { id: 'perm:1', kind: 'notice' })
  app.row('ok', { id: 'queued:7', note: 'Waiting to send' })
  const prose = app.row('on it', { kind: 'prose' })
  app.goes(notice)
  app.send('ok')
  await app.answer(lost)
  const queued = { id: 'queued:4', text: 'ok', note: 'Waiting to send' }
  app.again(old, queued, prose)
  assert.deepEqual(app.out(), unsure, 'it is the one that waited')
  app.again(old, prose, { id: 'first', text: 'ok' })
  assert.deepEqual(app.out(), unsure, 'and that one\'s turn')
  app.again(old, prose, 'first', { id: 'own', text: 'ok' })
  assert.deepEqual(app.out(), [])

  // Its own waits too.
  const both = start(), before = both.row('hi')
  both.row('ok', { id: 'queued:7', note: 'Waiting to send' })
  both.send('ok')
  await both.answer(lost)
  both.again(before, queued, { ...queued, id: 'queued:5' })
  assert.deepEqual(both.out(), [])
})

test('what the runner held is still one message with its turn when the thread is read anew', async () => {
  const unsure = [['continue', 'failed', 'unsure']]
  // Held as the second is sent, and gone after the thread is read anew.
  const app = start(), first = app.row('go')
  app.held('continue')
  app.send('continue')
  await app.answer(lost)
  app.again(first, { id: 'theirs', text: 'continue' })
  assert.deepEqual(app.out(), unsure)
  app.again(first, 'theirs', { id: 'own', text: 'continue' })
  assert.deepEqual(app.out(), [])
  // Gone, with its turn there, before the next is sent: nothing is waited for.
  const next = start(), top = next.row('go'), was = next.held('continue')
  next.goes(was)
  next.row('continue', { id: 'theirs' })
  next.again(top, 'theirs')
  next.send('continue')
  await next.answer(lost)
  assert.deepEqual(next.out(), unsure)
  next.row('continue')
  assert.deepEqual(next.out(), [])
})

test('the first message of a thread is found again, with nothing before it but what was held', async () => {
  const app = start(), held = app.held('hello')
  app.goes(held)
  app.row('That wasn\'t sent.', { id: 'notice:3', kind: 'notice' })
  app.send('deploy it')
  await app.answer(lost)
  app.again({ id: 'own', text: 'deploy it' })
  assert.deepEqual(app.out(), [])
})

test('a message that is refused after a row with its words came is back, with its words', async () => {
  const app = start()
  app.send('yes')
  app.row('yes')
  assert.equal(app.drawn(), 0)
  await app.answer(refused)
  assert.deepEqual([app.out(), app.drawn()], [[['yes', 'failed']], 1])
  app.compose.takeBack(app.box().out[0].id)
  assert.equal(app.box().text, 'yes')
})

test('one that waits to be tried again is not sent when its first try turns out to have arrived', async () => {
  const app = start()
  app.send('ship it')
  await app.answer(lost)
  app.send('and')
  app.compose.again(app.box().out[0].id)
  app.row('ship it')
  await app.answer(null)
  assert.deepEqual([app.written, app.out()], [['ship it', 'and'], [['and', 'sent']]])
})

test('of two that say the same, a row is the one\'s that surely arrived', async () => {
  const app = start()
  app.send('yes')
  await app.answer(lost)
  app.send('yes')
  await app.answer(null)
  app.row('yes')
  assert.deepEqual(app.out(), [['yes', 'failed', 'unsure']])
})

test('one that was taken goes for the next line a person wrote, however the agent\'s log words it', async () => {
  const app = start()
  app.send('/compact now')
  await app.answer(null)
  app.row('nobody typed this', { kind: 'notice' })
  app.row('an answer', { kind: 'prose' })
  assert.equal(app.out().length, 1)
  app.row('compact: now')
  assert.deepEqual(app.out(), [])
})

test('a message is not taken for a line from before it, nor for one of an older page', async () => {
  const app = start()
  app.row('ok')
  app.send('ok')
  await app.answer(null)
  assert.equal(app.out().length, 1)
  app.store.page('thread:t', { row: { put: [{ id: 'old', v: 1, thread: 't', ord: 0, kind: 'turn', text: 'ok' }] } })
  assert.equal(app.out().length, 1)
})

test('Edit puts a failed message back before what is typed there now, files and all', async () => {
  const app = start()
  app.actions.draft('w', { text: 'first', files: [{ id: 1, name: 'a.png' }] })
  app.compose.submit()
  await app.answer(refused)
  app.actions.draft('w', { text: 'typed since', files: [{ id: 1, name: 'b.png' }] })
  app.compose.takeBack(app.box().out[0].id)
  assert.deepEqual([app.box().text, app.box().files.map(({ id, name }) => [id, name]), app.out()], ['first\ntyped since', [[1, 'a.png'], [2, 'b.png']], []])
})

test('one on its way or failed as the app ended is there again, and nothing is sent', async () => {
  const on = disk()
  const app = start(on)
  app.send('refused')
  await app.answer(refused)
  app.send('taken')
  await app.answer(null)
  app.actions.draft('w', { text: 'look', files: [{ id: 1, name: 'shot.png' }] })
  app.compose.submit()
  app.type('in the box')
  app.keeper.flush()
  const again = start(on)
  assert.equal(again.box().text, 'in the box')
  assert.deepEqual(again.out(), [['refused', 'failed'], ['look', 'failed', 'unsure']], 'the thread has the taken one')
  assert.deepEqual(again.written, [])
  const [, look] = again.box().out
  assert.deepEqual(look.dropped, ['shot.png'])
  // Its file isn't here any more, so it can only go back to the box.
  again.compose.again(look.id)
  assert.deepEqual(again.written, [])
  again.compose.takeBack(look.id)
  assert.deepEqual([again.box().text, again.box().dropped, again.box().unsure], ['look\nin the box', ['shot.png'], true])
})

test('a message is kept the moment it is sent, not after a wait', () => {
  const on = disk()
  start(on).send('gone in a second')
  assert.deepEqual(start(on).out(), [['gone in a second', 'failed', 'unsure']])
})

test('a note on a ticket goes for the note it became', async () => {
  const app = start()
  app.store.topic('ticket:x', { status: 'live', cursor: 'c' })
  app.actions.post('w', { text: 'remember' }, toNotes('x'), async () => null)
  await turn()
  assert.deepEqual(app.out(), [['remember', 'sent']])
  app.store.apply({ note: { put: [{ id: 'n0', v: 1, ticket: 'x', at: 5, text: 'moved to Doing', quiet: true }] } }, 'ticket:x')
  assert.equal(app.out().length, 1)
  app.store.apply({ note: { put: [{ id: 'n1', v: 1, ticket: 'x', at: 6, text: 'remember' }] } }, 'ticket:x')
  assert.deepEqual(app.out(), [])
})

test('bubbles are last, beside the box, and those that failed are known', () => {
  const each = (id, state, to = 'thread:t') => ({ id, text: id, state, to, after: 0 })
  const all = withOutgoing(['r1', 'landing:1', 'agent:a', 'need:n'], [each('a', 'failed'), each('b', 'sending'), { ...each('c', 'sending'), row: 'r1' }], 'thread:t')
  assert.deepEqual(all, ['r1', 'landing:1', 'agent:a', 'need:n', 'out:a', 'out:b'])
  assert.equal(failedAmong(all)({ ui: { drafts: { w: { out: [each('a', 'failed'), each('b', 'sending')] }, x: { out: [each('z', 'failed')] } } } }), 'out:a')
  // One another terminal took has its row there.
  assert.deepEqual(withOutgoing(['r1'], [each('a', 'sent', 'thread:old'), each('b', 'failed', 'thread:old')], 'thread:t'), ['r1', 'out:b'])
  const lines = ['r1']
  assert.equal(withOutgoing(lines, undefined, 'thread:t'), lines)
})

test('what is said under a failed one: surely or not, why, and what a tap does', () => {
  const words = { not_running: 'It is not running.', 'too_long:command': 'A command can\'t be that long.', too_long: 'Too long to send.' }
  assert.deepEqual(saysOutgoing({ text: 'a', why: 'not_running' }, words), { state: 'Not Delivered', why: 'It is not running.', hint: 'Tap to try again.' })
  assert.equal(saysOutgoing({ text: '/a', why: 'too_long' }, words).why, 'A command can\'t be that long.')
  assert.equal(saysOutgoing({ text: 'a', why: 'too_long' }, words).why, 'Too long to send.')
  assert.equal(saysOutgoing({ text: 'a', why: 'who knows' }, words).why, null)
  assert.deepEqual([saysOutgoing({ text: 'a', why: 'not_running', unsure: true }, words).state, saysOutgoing({ text: 'a', unsure: true }, words).why], ['May Not Be Delivered', null])
  assert.equal(saysOutgoing({ text: 'a', dropped: ['a.png'] }).hint, 'Tap to put it back in the box.')
  assert.ok(MAYBE_SENT)
})
