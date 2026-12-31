// The orchestrator pane's rules (src/pane.ts, ov-1981): where its thread is
// after a turn (ov-2025), what it says from the thread and the draft, an agent's reply
// in blocks (src/prose.ts), and the pane's reads and writes over a real
// runner's path: Glacier's own store, sync and push transport, through the
// runner source (src/runner/source.ts), over a stand-in for the hidden
// component. The pane against a real runner is scripts/runner-walk.mjs.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { boxPad, inCard, localLine, paneSays, tallestBox } from '../src/pane.ts'
import { blocks, spans } from '../src/prose.ts'
import { runnerSource } from '../src/runner/source.ts'
import { nativeGlacier } from '../src/glacier.ts'
import { NAV_WIDTH } from '@farcooler/glacier-core/select/layout'
import { orchestratorTerminal, sameThread, threadView } from '@farcooler/glacier-core/select/thread'
import { NO_DRAFT } from '@farcooler/glacier-core/store/store'

const settle = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise(done => setTimeout(done, 0)) }

test("the app's rail and sidebar are as wide as the web's (tokens.css)", () => {
  const tokens = readFileSync(new URL('../../web/src/client/tokens.css', import.meta.url), 'utf8')
  assert.ok(tokens.includes(`--sidebar-rail-w: ${NAV_WIDTH.rail}px;`))
  assert.ok(tokens.includes(`--sidebar-w: ${NAV_WIDTH.full}px;`))
})

test('the message box is a touch tall, and grows to eight lines, or to four tenths of the room over the keyboard, by whole lines', () => {
  for (const [touch, line, aside] of [[44, 22, 2], [48, 24, 2]]) {
    const pad = boxPad(touch, line)
    assert.equal(line + 2 * pad, touch)
    assert.equal(tallestBox(844 - 336, 450, line, pad), Math.floor((508 * 0.4 - 2 * pad) / line) * line, 'a phone upright, over its keyboard')
    assert.equal(tallestBox(844, 700, line, pad), 8 * line, 'with none')
    assert.equal(tallestBox(390 - 200, 130, line, pad), aside * line, 'on its side')
    assert.equal(tallestBox(384, 200, line, pad), (100 - 2 * pad - (100 - 2 * pad) % line), 'on a ticket, half of what its title and tabs leave')
    assert.equal(tallestBox(390, 300, line * 4, pad), 2 * line * 4, 'with the largest text: two lines at least')
  }
})

test('lines that open something share a card with the ones like them next to it, newest first', () => {
  const lines = ['need:b', 'need:a', 'agent:2', 'agent:1', 'landing:2', 'row', 'landing:1']
  const parts = shrunk => lines.map((_, at) => { const part = inCard(lines, at, new Set(shrunk)); return part && `${part.first ? 'first' : ''}${part.last ? 'last' : ''}` })
  assert.deepEqual(parts(['need:a', 'need:b']), ['last', 'first', 'last', 'first', 'firstlast', null, 'firstlast'])
  assert.deepEqual(parts(['need:a']), [null, 'firstlast', 'last', 'first', 'firstlast', null, 'firstlast'], 'a question with its own card is in no other')
})

test('on a launch address the pane says it is a local runner, and which', () => {
  assert.equal(localLine('http://127.0.0.1:41234'), 'Local runner at http://127.0.0.1:41234')
})

const WORDS = {
  thread: 'Thread', composer: 'Message the orchestrator', send: 'Send', stop: 'Stop', older: '', quiet: { one: '{what}, {time}', many: '{n} {what}, {time}', mixed: 'updates' }, reply: 'Reply', openOnNeeds: '', openLanding: '',
  notSent: 'Not sent.', retry: 'Retry', attach: '', attachFrom: { photos: '', camera: '', files: '' }, attached: '', remove: '', drop: '',
  refused: { too_long: 'Too long to send.', 'too_long:command': 'A command can\'t be that long.' },
  files: {}, noOrchestrator: 'No orchestrator yet.', firstRun: { intro: 'i', prompt: 'p', asks: ['a', 'b', 'c'] },
}
const VIEW = { lines: [], quiet: {}, working: false, turn: null, doing: null, empty: true }

test('the pane says first run, Stop, what it is doing and why a file was not attached', () => {
  // First run only once the Agents list is read, and not while an ended orchestrator's thread stays.
  assert.equal(paneSays(VIEW, NO_DRAFT, undefined, null, true, WORDS).firstRun, false)
  assert.equal(paneSays(VIEW, NO_DRAFT, undefined, null, false, WORDS).firstRun, true)
  assert.equal(paneSays(VIEW, NO_DRAFT, { id: 'w', v: 1, state: 'ended', line: '' }, 't', false, WORDS).firstRun, false)
  // Working: Send is Stop while the box is empty; a message typed meanwhile still sends.
  const working = { ...VIEW, lines: ['r1'], empty: false, working: true, turn: 'r1', doing: 'Reading the gate log' }
  const says = paneSays(working, NO_DRAFT, undefined, 't', false, WORDS)
  assert.deepEqual({ stopping: says.stopping, doing: says.doing, live: says.live, notAttached: says.notAttached }, { stopping: true, doing: 'Reading the gate log', live: true, notAttached: null })
  assert.equal(paneSays(working, { ...NO_DRAFT, text: 'and then?' }, undefined, 't', false, WORDS).stopping, false)
  // Nothing running in the orchestrator's place: nothing to send to, nothing to stop.
  const seat = { id: 'w', v: 1, state: 'none', line: 'No orchestrator runs here.' }
  assert.deepEqual(paneSays(working, NO_DRAFT, seat, 't', false, WORDS), { firstRun: false, stopping: false, doing: null, notAttached: null, live: false })
  // A message says why it didn't go itself (outgoing.test.mjs), and one in the thread is no first run.
  assert.equal(paneSays(working, { ...NO_DRAFT, notSent: true, why: 'too_long' }, undefined, 't', false, WORDS).notAttached, null)
  assert.equal(paneSays(VIEW, { ...NO_DRAFT, out: [{ id: 'a', text: 'hi', state: 'sending', to: 'thread:t', after: -1 }] }, undefined, null, false, WORDS).firstRun, false)
  // A file that wasn't attached says why, and files alone are a message: Send, not Stop.
  assert.equal(paneSays(working, { ...NO_DRAFT, notAttached: 'too_long' }, undefined, 't', false, WORDS).notAttached, 'Too long to send.')
  assert.equal(paneSays(working, { ...NO_DRAFT, files: [{ id: 1, name: 'a.png' }] }, undefined, 't', false, WORDS).stopping, false)
})

test('a reply is drawn in blocks: paragraphs, heads, items, quotes and fenced code, with its inline marks', () => {
  const text = '# Landed\n\nFour tickets landed: **ov-1745** and `ov-1731`.\nMain is green.\n\n- one\n2. two\n> quoted\n\n```\nfarcooler gate retry *x*\n```'
  assert.deepEqual(blocks(text).map(b => b.kind), ['head', 'para', 'item', 'item', 'quote', 'code'])
  assert.equal(blocks(text)[5].text, 'farcooler gate retry *x*')
  assert.deepEqual(blocks(text)[1].spans, [
    { text: 'Four tickets landed: ' }, { text: 'ov-1745', strong: true }, { text: ' and ' }, { text: 'ov-1731', code: true }, { text: '.\nMain is green.' },
  ])
  assert.deepEqual(spans('see [the log](https://example.com/l) or *this*'), [{ text: 'see ' }, { text: 'the log', href: 'https://example.com/l' }, { text: ' or ' }, { text: 'this', em: true }])
  // Nothing the agent wrote is lost: a lone mark is text.
  assert.deepEqual(spans('2 * 3 = 6'), [{ text: '2 * 3 = 6' }])
})

/// A stand-in for the hidden component (dom/GlacierCore.tsx): each `link*` call answered by `answers`.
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

const ADDRESS = 'http://127.0.0.1:41234/#launch=0123456789abcdef0123'
const orchestrator = { id: 'a-orch', v: 1, terminal: 'seat', label: 'Orchestrator', orchestrator: true, glyph: 'run', rank: 0, workspace: 'w1' }
const row = (id, ord, kind, text, more = {}) => ({ id, v: 1, thread: 'seat', ord, kind, text, ...more })

test('the pane reads a real runner\'s orchestrator: the Agents list names it, its thread is read and followed, and a message goes to it', async () => {
  let followed = null
  const host = { at: null, events: new Set(), wires: { closeAll() {} } }
  const core = fakeCore({
    linkDial: async () => ({ link: 1, workspaces: [{ id: 'w1' }] }),
    linkRead: async ({ topic }) => {
      if (topic.kind === 'agents') return { changes: { agent: { put: [orchestrator] } }, more: null }
      if (topic.kind === 'thread') return { changes: { row: { put: [row('r1', 1, 'turn', 'What landed overnight?'), row('r2', 2, 'prose', 'Four tickets landed.')] } }, more: null, after: 'c1' }
      return { changes: {} }
    },
    // The runner holds a follow while nothing changes.
    linkFollow: ({ after }) => after === 'c1' ? new Promise(done => (followed = done)) : new Promise(() => {}),
    linkWrite: async () => null,
    linkClose: async () => null,
  })
  const source = runnerSource(ADDRESS, {
    core, host, after: (run, ms) => { const t = setTimeout(run, ms); return () => clearTimeout(t) },
    fetch: async () => ({ status: 200, json: async () => ({ session: 'tok' }) }),
  })
  const glacier = nativeGlacier(source.transport)
  const state = () => glacier.store.read()

  // What NativeOrchestrator opens: the Agents list, then its orchestrator's thread.
  const stopAgents = glacier.sync.want({ kind: 'agents', workspace: 'w1' })
  await settle()
  assert.equal(source.status.state, 'live')
  assert.equal(state().topics['agents:w1'].status, 'live')
  const terminal = orchestratorTerminal(state(), 'w1')
  assert.equal(terminal, 'seat')
  const stopThread = glacier.sync.want({ kind: 'thread', terminal })
  await settle()
  const view = threadView(terminal, 'w1')
  assert.deepEqual(view(state()).lines, ['r1', 'r2'])
  assert.equal(view(state()).empty, false)
  assert.equal(paneSays(view(state()), NO_DRAFT, undefined, terminal, false, WORDS).firstRun, false)

  // A message goes to the orchestrator's terminal, as typed.
  assert.equal(await glacier.actions.say(terminal, 'Retry ov-1736 after ov-1744', []), null)
  const write = core.calls.find(([c]) => c === 'linkWrite')[1].write
  assert.deepEqual({ action: write.action, terminal: write.terminal, text: write.text }, { action: 'say', terminal: 'seat', text: 'Retry ov-1736 after ov-1744' })

  // The runner's follow answers with the turn and the orchestrator at work: the thread grows, and Send becomes Stop.
  const before = view(state())
  followed({ changes: { row: { put: [row('r3', 3, 'turn', 'Retry ov-1736 after ov-1744', { working: true }), row('r4', 4, 'tool', 'Reading the gate log', { state: 'run' })] } }, after: 'c2' })
  await settle()
  const after = view(state())
  assert.equal(sameThread(before, after), false)
  assert.deepEqual(after.lines, ['r1', 'r2', 'r3', 'r4'])
  const says = paneSays(after, NO_DRAFT, undefined, terminal, false, WORDS)
  assert.equal(says.stopping, true)
  assert.equal(says.doing, 'Reading the gate log')
  // Stop goes to the same terminal.
  assert.equal(await glacier.actions.stop(terminal), null)
  assert.deepEqual(core.calls.filter(([c]) => c === 'linkWrite').at(-1)[1].write, { action: 'stop', terminal: 'seat' })
  // Only the two topics were read: the follow carried the rest.
  assert.deepEqual(core.calls.filter(([c]) => c === 'linkRead').map(([, a]) => a.topic.kind), ['agents', 'thread'])

  stopThread()
  stopAgents()
  source.dispose()
  glacier.dispose()
})
