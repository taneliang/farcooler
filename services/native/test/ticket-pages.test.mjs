// A ticket's embedded pages (ov-2072), without React Native: what a page may ask (src/runner/pages.ts), what the hidden
// component does with it over a stand-in session (src/dom/page-sessions.ts), and the terminal's table of the core's
// decisions (src/core/terminal-rules.ts) against the core.

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

import { writerFeed } from '@farcooler/web-client/runner-events'
import { INPUTS, readRules, rulesOf } from '../src/core/terminal-rules.ts'
import { pageSession } from '../src/dom/page-sessions.ts'
import { bridgedPages, CHANGES_CALLS, pagePort, TERMINAL_CALLS } from '../src/runner/pages.ts'
import { fromBase64, toBase64 } from '../src/runner/wire.ts'

const settle = () => new Promise(done => setTimeout(done, 0))
const glue = new URL('../.fc-web/farcooler_web.js', import.meta.url)

test('the terminal\'s table is the core\'s own decisions', { skip: !existsSync(glue) && 'no .fc-web (scripts/core-module.mjs)' }, async () => {
  const fc = await import(glue)
  const { default: wasm } = await import(new URL('../.fc-web/bytes.js', import.meta.url))
  await fc.default({ module_or_path: Buffer.from(wasm, 'base64') })
  const core = { inputChange: fc.terminalInputChange, keyAction: fc.terminalKeyAction }
  const table = JSON.parse(JSON.stringify(readRules(core, name => fc.workFailure(name, '', ''))))
  const rules = rulesOf(table)
  assert.equal(table.limit, 64 * 1024)
  for (const from of INPUTS) {
    for (const to of INPUTS) for (const held of [false, true]) assert.equal(rules.inputChange(from, to, held), core.inputChange(from, to, held))
    for (const attaching of [false, true]) for (const [held, bytes] of [[0, 1], [0, 65_536], [0, 65_537], [65_535, 1], [65_535, 2], [70_000, 1]]) {
      assert.equal(rules.keyAction(from, attaching, held, bytes), core.keyAction(from, attaching, held, bytes), `${from} ${attaching} ${held} ${bytes}`)
    }
  }
  for (const [name, words] of Object.entries(table.said)) assert.ok(words && words !== name, `${name} is a sentence: ${words}`)
})

test('a page asks only its own calls, for its own terminal, and hears only its own streams', async () => {
  const asked = []
  const heard = new Set()
  const runner = { link: 1, onLink: () => () => {}, ask: async (call, body) => { asked.push([call, body]); return { out: '' } }, listen: l => { heard.add(l); return () => heard.delete(l) } }
  const port = pagePort(runner, '3', TERMINAL_CALLS, { terminal: 'mine' })
  await port.ask('pageWrite', JSON.stringify({ page: '4:', terminal: 'yours', stream: '1', data: 'eA==' }))
  assert.deepEqual(asked.pop(), ['pageWrite', { page: '3:', terminal: 'mine', stream: '3:1', data: 'eA==' }])
  for (const call of ['pageReview', 'pageLeave', 'linkWrite', 'toString']) await assert.rejects(port.ask(call, '{}'), /not this page's call/)
  const review = pagePort(runner, '4', CHANGES_CALLS, { workspace: 'w', ticket: 't' })
  await assert.rejects(review.ask('pageWrite', '{}'), /not this page's call/)
  await review.ask('pageReview', JSON.stringify({ ticket: 'other', workspace: 'x', request: '{}' }))
  assert.deepEqual(asked.pop(), ['pageReview', { ticket: 't', workspace: 'w', request: '{}' }])

  const got = []
  const deaf = port.listen(each => got.push(each))
  const tell = each => { for (const listener of heard) listener(each) }
  tell({ kind: 'output', stream: '3:1', data: 'eA==' })
  tell({ kind: 'output', stream: '33:1', data: 'no' })
  tell({ kind: 'writer', terminal: 'yours' })
  tell({ kind: 'writer', terminal: 'mine' })
  tell({ kind: 'writer', terminal: null })
  assert.deepEqual(got, [{ kind: 'output', stream: '1', data: 'eA==' }, { kind: 'writer', terminal: 'mine' }, { kind: 'writer', terminal: null }])
  deaf()
  port.leave()
  assert.deepEqual(asked.pop(), ['pageLeave', { page: '3:', terminal: 'mine' }])
  const before = asked.length
  assert.deepEqual(await port.ask('pageAttach', '{"stream":"2"}'), { said: 'closed' })
  assert.equal(asked.length, before, 'what a page asks after it was let go never reaches the runner')
})

test('with no session, or a bridge that fails, a page is told the connection went', async () => {
  let link = null
  const calls = []
  const events = new Set()
  const runner = bridgedPages({ call: async (call, arg) => { calls.push([call, JSON.parse(arg)]); if (link === 9) throw new Error('timed out'); return '{"out":"x"}' }, events, link: () => link, onLink: () => () => {}, closed: 'Gone.' })
  assert.deepEqual(await runner.ask('pageTerminals', {}), { said: 'Gone.' })
  assert.equal(calls.length, 0)
  link = 2
  assert.deepEqual(await runner.ask('pageTerminals', { link: 7, terminal: 'a' }), { out: 'x' })
  assert.deepEqual(calls[0], ['pageTerminals', { link: 2, terminal: 'a' }])
  link = 9
  assert.deepEqual(await runner.ask('pageTerminals', {}), { said: 'Gone.' })
  const got = []
  runner.listen(each => got.push(each))
  for (const listener of events) { listener(2, 'old'); listener(9, 'new') }
  assert.deepEqual(got, ['new'], 'an old session\'s last bytes are not the new one\'s')
})

/// A session with one terminal: what each pane was asked, and its output on hand.
function session(options = {}) {
  const log = []
  const panes = []
  let moved
  const runner = {
    terminals: async () => JSON.stringify([{ id: 'a', columns: 120, rows: 40, title: 'x' }, { id: 'b', columns: 1, rows: 1 }]),
    async attach(terminal, output, ended) {
      if (options.attach) await options.attach
      const pane = { terminal, output, ended, write: async b => log.push(['write', [...b]]), resize: async (c, r) => log.push(['resize', c, r]), close: () => log.push(['close']), free: () => log.push(['free']) }
      panes.push(pane)
      return pane
    },
    terminal_writer_supported: () => true,
    terminal_writer: async (terminal, action) => { log.push([action, terminal]); return JSON.stringify({ writable: true, label: '', reason: '', action: null }) },
    on_terminal_writer_change: listener => { moved = listener },
    web_review: async () => { throw Object.assign(new Error('refused'), { code: 'c' }) },
  }
  const told = []
  const words = { terminal: e => `terminal: ${e.message}`, review: e => `review: ${e.message} ${e.code}`, approved: raw => raw }
  return { runner, log, panes, told, moved: t => moved?.(t), pages: pageSession(runner, h => told.push(h), words, { getItem: () => null, setItem() {} }) }
}

test('a stream carries bytes both ways, and its end', async () => {
  const { log, panes, told, pages } = session()
  assert.deepEqual(JSON.parse((await pages.ask('pageTerminals', { terminal: 'a' })).out), [{ id: 'a', columns: 120, rows: 40, title: 'x' }], 'its own terminal alone')
  assert.deepEqual(await pages.ask('pageAttach', { terminal: 'a', stream: '1:1' }), { out: '' })
  panes[0].output(new Uint8Array([0, 27, 255]))
  assert.deepEqual([...fromBase64(told[0].data)], [0, 27, 255])
  await pages.ask('pageWrite', { stream: '1:1', data: toBase64(new Uint8Array([3])) })
  assert.deepEqual(log, [['write', [3]]])
  panes[0].ended()
  assert.deepEqual(told[1], { kind: 'output', stream: '1:1', data: null })
  await pages.ask('pageDetach', { stream: '1:1' })
  panes[0].output(new Uint8Array([1]))
  assert.equal(told.length, 2, 'a stream let go says nothing more')
  assert.deepEqual(await pages.ask('pageWrite', { stream: '1:1', data: '' }), { said: 'terminal: closed' })
  assert.deepEqual(await pages.ask('pageReview', { workspace: 'w', ticket: 't', request: '{}' }), { said: 'review: refused c' })
})

test('a page that goes with its script gives back the size, the streams and the writer', async () => {
  const { log, pages } = session()
  await pages.ask('pageTerminals', { terminal: 'a' })
  await pages.ask('pageAttach', { terminal: 'a', stream: '1:1' })
  await pages.ask('pageWriter', { page: '1:', terminal: 'a', action: 'watch' })
  await pages.ask('pageResize', { stream: '1:1', columns: 40, rows: 20 })
  await pages.ask('pageAttach', { terminal: 'a', stream: '2:1' })
  log.length = 0
  await pages.ask('pageLeave', { page: '1:', terminal: 'a' })
  assert.deepEqual(log, [['resize', 120, 40], ['close'], ['free'], ['release', 'a']])
  assert.deepEqual(await pages.ask('pageWrite', { stream: '2:1', data: 'eA==' }), { out: '' }, 'another page\'s stream stands')
})

/// Two pages, `1:` and `2:`, on the one terminal, each at its own size.
async function two() {
  const it = session()
  for (const [page, columns] of [['1:', 40], ['2:', 50]]) {
    await it.pages.ask('pageTerminals', { page, terminal: 'a' })
    await it.pages.ask('pageAttach', { page, terminal: 'a', stream: `${page}1` })
    await it.pages.ask('pageWriter', { page, terminal: 'a', action: 'watch' })
    await it.pages.ask('pageResize', { page, stream: `${page}1`, columns, rows: 20 })
  }
  it.log.length = it.told.length = 0
  return it
}

test('of two pages on one terminal, the first to go takes nothing from the other', async () => {
  for (const [first, last] of [['1:', '2:'], ['2:', '1:']]) {
    const { log, told, moved, pages } = await two()
    await pages.ask('pageLeave', { page: first, terminal: 'a' })
    assert.deepEqual(log, [['close'], ['free']], `${first} went: the size and the writer stay`)
    moved('a')
    assert.deepEqual(told, [{ kind: 'writer', terminal: 'a' }], 'the other still hears who types')
    assert.deepEqual(await pages.ask('pageWrite', { page: last, stream: `${last}1`, data: 'eA==' }), { out: '' })
    log.length = told.length = 0
    await pages.ask('pageLeave', { page: last, terminal: 'a' })
    assert.deepEqual(log, [['resize', 120, 40], ['close'], ['free'], ['release', 'a']], `${last} went too: the size from before either`)
    moved('a')
    assert.deepEqual(told, [])
  }
})

test('a page gone before its terminal attached leaves nothing attached', async () => {
  let go
  const { log, pages } = session({ attach: new Promise(done => { go = done }) })
  const attaching = pages.ask('pageAttach', { terminal: 'a', stream: '1:1' })
  await pages.ask('pageLeave', { page: '1:', terminal: 'a' })
  go()
  await attaching
  assert.deepEqual(log, [['close'], ['free']])
})

test('the writer is let go only when the orchestrator\'s composer doesn\'t use it, and each hears the other', async () => {
  const { runner, log, told, moved, pages } = session()
  const composer = []
  writerFeed(runner).listen(terminal => composer.push(terminal))
  await pages.ask('pageWriter', { page: '1:', terminal: 'a', action: 'watch' })
  assert.deepEqual(composer, ['a'], 'the page took it')
  assert.deepEqual(told, [], 'and isn\'t told of its own')
  moved('a')
  assert.deepEqual(told, [{ kind: 'writer', terminal: 'a' }])
  const held = writerFeed(runner).hold('a')
  await pages.ask('pageLeave', { page: '1:', terminal: 'a' })
  assert.deepEqual(log.filter(([what]) => what === 'release'), [])
  held()
  await pages.ask('pageWriter', { page: '1:', terminal: 'a', action: 'watch' })
  await pages.ask('pageWriter', { page: '1:', terminal: 'a', action: 'release' })
  assert.deepEqual(log.at(-1), ['release', 'a'])
  await settle()
})

/// A Changes page on ticket `mine`, over the real port, session half and journal: a runner whose workspace also runs
/// `other`, and whose review of `mine` offers its Approve.
function changes() {
  const action = (kind, guard) => ({ weight: 'Primary', kind, label: kind, guard })
  const approve = action('Approve', 'mine-approve')
  const runs = [
    { item: 'mine', run: 'r1', actions: [approve, action('Cancel', 'mine-cancel')] },
    { item: 'other', run: 'r2', actions: [action('Approve', 'other-approve')] },
  ]
  const sent = []
  const review = { approval: { item: 'mine', action: approve } }
  const runner = {
    web_review: async (workspace, ticket, request) => {
      assert.deepEqual([workspace, ticket], ['w', 't-mine'])
      const { view } = JSON.parse(request)
      return JSON.stringify(view === 'changes' ? review : view === 'verify' ? null : { title: 'a file' })
    },
    workflow_call: async (method, args) => {
      if (method === 'workflow.snapshot') return JSON.stringify({ host: 'h', presentation: { schema: 2, workspace: 'w', epoch: 1, revision: 1, runs } })
      sent.push([method, JSON.parse(args)])
      return method === 'workflow.prepare_selection' ? '{"kind":"Mutation","prepared":{"p":1}}' : 'approved'
    },
  }
  const pages = pageSession(runner, () => {}, { terminal: e => e.message, review: e => e.what ?? e.message, approved: raw => raw }, { getItem: () => null, setItem() {} })
  const port = pagePort({ link: 1, onLink: () => () => {}, listen: () => () => {}, ask: (call, body) => pages.ask(call, body) }, '1', CHANGES_CALLS, { workspace: 'w', ticket: 't-mine' })
  return { review, sent, ask: (call, body) => port.ask(call, JSON.stringify(body)) }
}

test('Changes takes the approval its own ticket\'s review offers', async () => {
  const { ask, sent } = changes()
  await ask('pageReview', { request: '{"view":"changes"}' })
  // The review screen checks the candidate before it approves, and a file may be read meanwhile: neither withdraws it.
  await ask('pageReview', { request: '{"view":"verify"}' })
  await ask('pageReview', { request: '{"view":"file"}' })
  assert.deepEqual(await ask('pageApprove', { guard: 'mine-approve' }), { out: 'approved' })
  assert.deepEqual(sent.map(([method]) => method), ['workflow.prepare_selection', 'workflow.submit_action'])
  assert.deepEqual([sent[0][1].item, sent[0][1].action.kind], ['mine', 'Approve'])
})

test('Changes can\'t act on another ticket, take another action, or read the workspace\'s runs', async () => {
  const { ask, sent, review } = changes()
  const stale = { said: 'review_stale' }
  assert.deepEqual(await ask('pageApprove', { guard: 'mine-approve' }), stale, 'nothing is offered before the review is read')
  await ask('pageReview', { request: '{"view":"changes"}' })
  assert.deepEqual(await ask('pageApprove', { item: 'other', guard: 'other-approve', approval: { kind: 'Approve', guard: 'other-approve' } }), stale)
  assert.deepEqual(await ask('pageApprove', { ticket: 't-other', workspace: 'x', guard: 'other-approve' }), stale)
  assert.deepEqual(await ask('pageApprove', { item: 'mine', guard: 'mine-cancel' }), stale)
  assert.deepEqual(await ask('pageApprove', {}), stale)
  await assert.rejects(ask('pageApprovals', {}), /not this page's call/)
  review.approval = null
  await ask('pageReview', { request: '{"view":"changes"}' })
  assert.deepEqual(await ask('pageApprove', { guard: 'mine-approve' }), stale, 'an offer the review withdrew is gone')
  assert.deepEqual(sent, [], 'nothing reached the workflow')
})

test('what the page says of the item doesn\'t move its approval to another', async () => {
  const { ask, sent } = changes()
  await ask('pageReview', { request: '{"view":"changes"}' })
  await ask('pageApprove', { item: 'other', guard: 'mine-approve' })
  assert.equal(sent[0][1].item, 'mine')
})
