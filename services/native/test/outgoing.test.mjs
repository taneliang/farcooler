// A message sent from the app's box (ov-2236): a bubble in the thread at once, until the thread's own row of it. Over
// Glacier's own store and actions, with a stand-in for the runner and the Keychain.

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

import { usePosting, waysPast } from '@farcooler/glacier-core/select/compose'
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
  const overs = [], agent = { box: '' }
  const glacier = nativeGlacier({ subscribe: () => () => {}, limits: () => ({ over: true }), boxDraft: async () => { if (agent.box instanceof Error) throw agent.box; return agent.box }, write: what => {
    written.push(what.text)
    overs.push(what.over?.expected)
    return new Promise((done, fail) => waiting.push(error => error ? fail(Object.assign(new Error(error.message), error)) : done(null)))
  } })
  const timers = []
  const keeper = new Drafts(on.kept).keep('r1', glacier.store, run => { timers.push(run); return () => timers.splice(timers.indexOf(run), 1) })
  glacier.store.topic('thread:t', { status, cursor: 'c' })
  let ord = 0
  const app = {
    ...glacier, on, keeper, written, overs, agent,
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
      const Box = () => { compose = usePosting('w', toThread('t'), (text, files, unheard, waiting, over) => glacier.actions.say('t', text, [], files, unheard, waiting, over), 't'); return null }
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
  await app.answer(null)
  assert.equal(app.box().delivered, row)
  assert.deepEqual([app.out(), app.written], [[], ['early']])
  // With no answer the row may be another's, so the message is back.
  app.send('early')
  app.row('early')
  assert.equal(app.drawn(), 0)
  await app.answer(lost)
  assert.deepEqual([app.drawn(), app.out()], [1, [['early', 'failed', 'unsure']]])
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

test('one nobody answered for stays, whatever comes, until the person sends it again, takes it back or removes it', async () => {
  const unsure = [['ship it', 'failed', 'unsure']]
  const app = start()
  app.send('ship it')
  await app.answer(lost)
  app.row('something else')
  app.row('ship it')
  assert.deepEqual([app.out(), app.box().delivered], [unsure, undefined])
  // Refused on a second try, it may still have arrived the first time.
  app.compose.again(app.box().out[0].id)
  await app.answer(refused)
  assert.deepEqual(app.out(), unsure)
  app.compose.again(app.box().out[0].id)
  await app.answer(null)
  const row = app.row('ship it')
  assert.deepEqual([app.out(), app.box().delivered], [[], row], 'this one was taken')

  app.send('ship it')
  await app.answer(lost)
  app.compose.remove(app.box().out[0].id)
  assert.deepEqual([app.out(), app.box().text, start(app.on).out()], [[], '', []])
  app.send('on its way')
  app.compose.remove(app.box().out[0].id)
  assert.equal(app.out().length, 1, 'only one that failed can go')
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

/// What can come after a message, 'continue', that never arrived: each has a line with its words that isn't its own, and says what
/// came before it was sent, and after. The first two are as ov-2236 was sent back.
const NEVER_ARRIVED = {
  // The phone slept, its thread still `live`: what was typed on the desktop meanwhile is read once it is connected again.
  'an older line, which the thread was behind on': {
    before: async app => { app.first = app.row('go', { at: 1000 }) },
    after: app => { app.store.topic('thread:t', { status: 'resyncing' }); app.again(app.first, { id: 'desktop', text: 'continue', at: 2000 }); app.store.topic('thread:t', { status: 'live' }) },
  },
  'the row of one before it, which had gone for another line': {
    before: async app => { app.send('continue'); await app.answer(null) },
    after: app => { app.row('from the desktop'); app.row('continue') },
  },
  // It waited with the runner, unseen here, so its turn is newer by any clock.
  'one that was sent elsewhere before it, and began after it': { after: app => app.row('continue', { at: Date.now() + 60_000 }) },
  'the turn of one that waited in the agent\'s queue': {
    before: async app => { app.send('continue'); await app.answer(null); app.held1 = app.waiting('continue') },
    after: app => app.becomes(app.held1, 'continue'),
  },
  'the turn of one the runner held': {
    before: async app => { app.held1 = app.held('continue') },
    after: app => { app.goes(app.held1); app.row('continue') },
  },
  'and that turn first': {
    before: async app => { app.held1 = app.held('continue') },
    after: app => { app.row('continue'); app.goes(app.held1) },
  },
  'and that one through the agent\'s queue': {
    before: async app => { app.held1 = app.held('continue') },
    after: app => { app.goes(app.held1); app.becomes(app.waiting('continue'), 'continue') },
  },
  'one the runner held, put last by a new reading': {
    before: async app => { app.held1 = app.held('continue'); app.row('working', { kind: 'prose' }) },
    after: app => app.moves(app.held1),
  },
  'the turn of what had gone as it was sent': {
    before: async app => { app.goes(app.held('continue')) },
    after: app => app.row('continue'),
  },
}
for (const [what, { before = async () => {}, after }] of Object.entries(NEVER_ARRIVED)) {
  test(`one that never arrived keeps its words: ${what}`, async () => {
    const unsure = [['continue', 'failed', 'unsure']]
    for (const when of ['answered', 'on its way']) {
      const app = start()
      await before(app)
      app.send('continue')
      if (when === 'answered') await app.answer(lost)
      after(app)
      if (when === 'on its way') await app.answer(lost)
      assert.deepEqual([app.out().at(-1), app.drawn() > 0], [unsure[0], true], when)
      assert.notEqual(app.box().delivered, 'desktop')
      app.row('another line')
      app.row('continue')
      assert.deepEqual(app.out(), unsure, when)
      // Kept on the phone, and there when the app is opened again.
      const again = start(app.on, 'opening')
      again.row('continue')
      again.store.topic('thread:t', { status: 'live' })
      again.row('continue')
      assert.deepEqual(again.out(), unsure, when)
    }
  })
}

test('a message the runner took isn\'t gone for a line that waited before it, wherever a new reading puts that', async () => {
  const app = start(), held = app.held('continue')
  app.row('still on the first thing', { kind: 'prose' })
  app.send('continue')
  app.moves(held)
  assert.equal(app.drawn(), 1, 'the old row isn\'t drawn for it')
  await app.answer(null)
  app.moves(held)
  assert.deepEqual(app.out(), [['continue', 'sent']])
  app.held('continue')
  assert.deepEqual(app.out(), [])
})

test('a message the runner took is found in a thread that was read anew, where every row is lower than it was', async () => {
  for (const when of ['answered', 'on its way']) for (const seen of ['by the new reading', 'before it']) {
    const app = start(), said = `${when}, ${seen}`
    const first = app.row('look around'), held = app.held('and the tests')
    app.goes(held)
    const tests = app.row('and the tests'), prose = app.row('They pass.', { kind: 'prose' })
    // What an agent's hook said first, which its log then has.
    const copies = ['a', 'b', 'c'].map(id => app.row('Done.', { id: `hprose:${id}`, kind: 'prose' }))
    copies.forEach(app.goes)
    app.send('deploy it')
    if (when === 'answered') await app.answer(null)
    if (seen === 'before it') app.row('deploy it', { id: 'own' })
    app.again(first, tests, prose)
    if (when === 'answered' && seen !== 'before it') assert.deepEqual(app.out(), [['deploy it', 'sent']], said)
    app.again(first, tests, prose, { id: 'own', text: 'deploy it' })
    assert.equal(app.drawn(), 0, said)
    if (when === 'on its way') await app.answer(null)
    assert.deepEqual([app.out(), app.box().delivered], [[], 'own'], said)
  }
})

test('the first message of a thread is found again, with nothing before it but what was held', async () => {
  const app = start(), held = app.held('hello')
  app.goes(held)
  app.row('That wasn\'t sent.', { id: 'notice:3', kind: 'notice' })
  app.send('deploy it')
  await app.answer(null)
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

test('one that waits to go again, as a line with its words comes, isn\'t sent: the person is asked anew', async () => {
  const app = start()
  app.send('ship it')
  await app.answer(lost)
  // Its row may be there already as the person says to send it: that they have seen.
  app.row('ship it')
  app.send('and')
  app.compose.again(app.box().out[0].id)
  app.row('ship it')
  await app.answer(null)
  assert.deepEqual([app.written, app.out(), app.drawn()], [['ship it', 'and'], [['ship it', 'failed', 'unsure'], ['and', 'sent']], 2])
  app.compose.again(app.box().out[0].id)
  assert.deepEqual(app.written, ['ship it', 'and', 'ship it'])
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

// Words left in the agent's own box (ov-2235).

const drafted = { message: 'refused', code: 'resource-conflict', what: 'draft' }
const kept = async (box, what = drafted) => {
  const app = start()
  app.agent.box = box
  app.send('mine')
  await app.answer(what)
  return { app, id: app.box().out[0].id }
}

test('a message a draft kept out can go in its place, once, with the words that were asked about', async () => {
  const { app, id } = await kept('theirs')
  const asked = await app.compose.past.look(id, 'aside')
  assert.deepEqual([asked, app.written], [{ how: 'aside', words: 'theirs' }, ['mine']], 'nothing goes before the answer')
  app.compose.past.go(id, asked)
  app.compose.past.go(id, asked)
  await turn()
  assert.deepEqual([app.written, app.overs], [['mine', 'mine'], [undefined, 'theirs']])
  await app.answer(null)
  assert.deepEqual(app.out(), [['mine', 'sent']])
})

test('the draft goes first, then the message; a draft that is refused keeps the message back', async () => {
  const { app, id } = await kept('theirs')
  app.compose.past.go(id, await app.compose.past.look(id, 'first'))
  await turn()
  assert.deepEqual([app.written, app.overs], [['mine', 'theirs'], [undefined, 'theirs']])
  await app.answer({ ...drafted, what: 'changed' })
  assert.deepEqual([app.out(), app.box().out[0].why, app.written.length], [[['mine', 'failed']], 'changed', 2])
  app.compose.past.go(id, await app.compose.past.look(id, 'first'))
  await turn()
  await app.answer(null)
  assert.deepEqual([app.written.slice(2), app.overs.slice(2)], [['theirs', 'mine'], ['theirs', undefined]])
  await app.answer(null)
  assert.deepEqual(app.out(), [['mine', 'sent']])
})

test('with no answer to the draft that goes first, the message surely wasn\'t sent', async () => {
  const { app, id } = await kept('theirs')
  app.compose.past.go(id, await app.compose.past.look(id, 'first'))
  await turn()
  await app.answer(lost)
  assert.deepEqual([app.out(), app.written.length], [[['mine', 'failed']], 2])
})

test('a draft that can\'t be shown is only put aside, and one that is gone asks nothing', async () => {
  const { app, id } = await kept(Object.assign(new Error('refused'), { what: 'too_tall' }))
  assert.equal(await app.compose.past.look(id, 'first'), null)
  assert.equal(app.box().out[0].why, 'too_tall:box')
  assert.deepEqual([[...waysPast('too_tall:box')], [...waysPast('leftover')], [...waysPast('draft')], [...waysPast('not_running')]], [['aside'], ['aside'], ['first', 'aside'], []])
  const asked = await app.compose.past.look(id, 'aside')
  assert.deepEqual(asked, { how: 'aside', words: null })
  app.compose.past.go(id, asked)
  await turn()
  assert.deepEqual(app.overs, [undefined, null])
  await app.answer(drafted)
  app.agent.box = ''
  assert.equal(await app.compose.past.look(id, 'aside'), 'clear')
  assert.deepEqual(app.written.length, 2)
})
