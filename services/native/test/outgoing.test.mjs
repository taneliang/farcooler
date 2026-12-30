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
    row: (text, more = {}) => { ord += 1; glacier.store.apply({ row: { put: [{ id: `r${ord}`, v: 1, thread: 't', ord, kind: 'turn', text, ...more }] } }, 'thread:t'); return `r${ord}` },
    /// A row that waits for a busy agent, and what it becomes: the turn, in the same change.
    waiting: text => app.row(text, { note: 'Waiting to send' }),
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
  app.store.apply({ row: { drop: [first] } }, 'thread:t')
  assert.equal(app.out().length, 1)
  app.row('ok')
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
