// The core over the DOM bridge (src/core/bridge.ts, ov-1963): calls wait for the
// wasm, each answer finds its call, and each call's cost is split into the wasm's
// part and the bridge's. Then the stand-in runner's lists (src/fixture.ts)
// through the real fc-web, as the hidden component runs it, when
// scripts/core-module.mjs has written .fc-web/ (else those tests skip).

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { makeBridge, summarize } from '../src/core/bridge.ts'
import { boardRead, landingsRead, needsList } from '../src/fixture.ts'

/// A bridge whose component is `answer(id, call, arg)`, on a clock the test moves.
function fake(answer, options = {}) {
  let t = 0
  const sent = []
  const bridge = makeBridge((id, call, arg) => { sent.push({ id, call, arg }); answer?.(bridge, id, call, arg, () => (t += 5)) }, { now: () => t, ...options })
  return { bridge, sent, tick: ms => (t += ms) }
}

test('calls made before the core is up wait for it, then go in order', async () => {
  const { bridge, sent } = fake()
  const words = bridge.words()
  const needs = bridge.needs('{"items":[]}')
  assert.equal(sent.length, 0)
  bridge.ready(120)
  assert.deepEqual(sent.map(s => [s.call, s.arg]), [['glacierWords', ''], ['glacierNeeds', '{"items":[]}']])
  bridge.answer({ id: sent[1].id, out: 'N', computeMs: 1 })
  bridge.answer({ id: sent[0].id, out: 'W', computeMs: 1 })
  assert.equal(await words, 'W')
  assert.equal(await needs, 'N')
  assert.equal(bridge.loadMs, 120)
})

test('a cost is the round trip, the wasm\'s part, and the rest as the bridge\'s', async () => {
  const { bridge, sent, tick } = fake()
  bridge.ready(1)
  const board = bridge.board('{"summaries":[]}')
  tick(9)
  bridge.answer({ id: sent[0].id, out: '{"changes":{}}', computeMs: 2 })
  await board
  assert.deepEqual(bridge.costs, [{ call: 'glacierBoard', roundMs: 9, computeMs: 2, bridgeMs: 7, inBytes: 16, outBytes: 14 }])
  // A WebView clock ahead of the native one never makes the bridge's part negative.
  const again = bridge.board('{}')
  tick(1)
  bridge.answer({ id: sent[1].id, out: '{}', computeMs: 4 })
  await again
  assert.equal(bridge.costs[1].bridgeMs, 0)
})

test('a refusal, an unknown call, a lost component and silence each reject', async () => {
  const { bridge, sent } = fake(undefined, { timeoutMs: 20 })
  bridge.ready(1)
  const refused = bridge.words()
  bridge.answer({ id: sent[0].id, error: 'RuntimeError: unreachable', computeMs: 0 })
  await assert.rejects(refused, /unreachable/)
  // A runner's refusal keeps what the core words it by, as fc-web's error has it (ov-1981).
  const said = bridge.call('linkWrite', '{}')
  bridge.answer({ id: sent[1].id, error: 'refused', fault: { code: 'failed_precondition', what: 'writer', detail: 'not the writer' }, computeMs: 0 })
  await assert.rejects(said, e => e.message === 'refused' && e.code === 'failed_precondition' && e.what === 'writer' && e.detail === 'not the writer')
  await assert.rejects(bridge.call('glacierRows', ''), /not a core call/)
  await assert.rejects(bridge.words(), /didn't answer glacierWords in 20 ms/)
  const waiting = bridge.boardWords()
  bridge.fail('the core went away')
  await assert.rejects(waiting, /went away/)
  await assert.rejects(bridge.words(), /went away/)
  // An answer for a call already given up on is dropped.
  bridge.answer({ id: 999, out: 'late', computeMs: 0 })
  assert.equal(bridge.costs.length, 0)
})

test('summarize gives each call its median and 95th percentile', () => {
  const costs = Array.from({ length: 20 }, (_, i) => ({ call: 'glacierWords', roundMs: i + 1, computeMs: 0.5, bridgeMs: i + 0.5, inBytes: 0, outBytes: 10 }))
  const [words] = summarize(costs)
  assert.equal(words.n, 20)
  assert.deepEqual(words.roundMs, { p50: 11, p95: 20 })
  assert.deepEqual(words.computeMs, { p50: 0.5, p95: 0.5 })
})

// The real core, as the hidden component loads it.
const glue = fileURLToPath(new URL('../.fc-web/farcooler_web.js', import.meta.url))
const built = existsSync(glue)
let core
async function fcWeb() {
  if (core) return core
  const mod = await import(glue)
  const { default: wasm } = await import(new URL('../.fc-web/bytes.js', import.meta.url))
  await mod.default({ module_or_path: Buffer.from(wasm, 'base64') })
  return (core = mod)
}

test('the core makes the fixture\'s Needs you items, in its words', { skip: !built && 'no .fc-web (scripts/core-module.mjs)' }, async () => {
  const fc = await fcWeb()
  const words = JSON.parse(fc.glacierWords())
  assert.equal(words.screens.needs, 'Needs you')
  assert.equal(words.needs.reply, 'Reply…')
  const now = Date.UTC(2026, 11, 18, 12)
  const { changes } = JSON.parse(fc.glacierNeeds(JSON.stringify(needsList(now))))
  const rows = changes.need.put
  assert.equal(rows.length, 28)
  const byId = Object.fromEntries(rows.map(r => [r.id, r]))
  // An agent's ask: its answers press the terminal's ask; the rest of the question is the body.
  assert.equal(byId['n-permission'].title, 'Allow `cargo test -p farcooler-client`?')
  assert.deepEqual(byId['n-permission'].answers.map(a => [a.title, a.press.how]), [['Allow', 'ask'], ['Deny', 'ask']])
  assert.match(byId['n-permission'].body, /only its own target directory/)
  // A decision answers its ticket, and may be replied to; a review offers its changes, with its size.
  assert.equal(byId['n-decision'].answers[0].press.how, 'decide')
  assert.deepEqual(byId['n-decision'].reply, { task: 't-1949' })
  assert.equal(byId['n-review'].answers[0].press.how, 'changes')
  assert.equal(byId['n-review'].meta, '+212 −40')
  assert.equal(byId['n-other'].group, 'others')
  // Yours first, then everyone else's, ranked in that order.
  assert.deepEqual(rows.slice(0, 4).map(r => r.id), ['n-permission', 'n-decision', 'n-review', 'n-other'])
  assert.ok(rows.every((r, i) => r.rank === i && typeof r.v === 'number'))
})

test('the core makes the fixture\'s Board, grouped and in its words', { skip: !built && 'no .fc-web (scripts/core-module.mjs)' }, async () => {
  const fc = await fcWeb()
  assert.equal(JSON.parse(fc.glacierBoardWords()).label, 'Tickets')
  const now = new Date(2026, 11, 18, 15).getTime()
  const { changes } = JSON.parse(fc.glacierBoard(JSON.stringify(boardRead(now))))
  const count = group => changes.ticket.put.filter(t => t.group === group).length
  assert.deepEqual([count('needs'), count('progress'), count('next'), count('landed'), count('backlog')], [4, 10, 16, 10, 20])
  assert.equal(changes.ticket.drop, undefined)
  assert.ok(changes.group.put.some(g => g.id === 'landed'))
  assert.equal(changes.ticket.put.find(t => t.id === 't-1959').detail, 'Needs you · Codex')
})

test('the core makes the fixture\'s Landings: each one\'s state, reason and tickets', { skip: !built && 'no .fc-web (scripts/core-module.mjs)' }, async () => {
  const fc = await fcWeb()
  assert.equal(JSON.parse(fc.glacierLandingsWords()).retry, 'Retry')
  const { changes } = JSON.parse(fc.glacierLandings(JSON.stringify(landingsRead(new Date(2026, 11, 18, 15).getTime()))))
  const rows = changes.landingRow.put
  assert.deepEqual(rows.slice(0, 5).map(r => [r.group, r.glyph, r.note, r.meta, r.rounds]), [
    ['gate', 'run', undefined, undefined, undefined],
    ['waiting', 'ask', 'after your review', undefined, '3 review rounds'],
    ['waiting', 'todo', 'after the landing in the gate', undefined, undefined],
    ['failed', 'fail', 'The merge conflicts with main in services/web/src/client/app.tsx', undefined, '5 review rounds'],
    ['day:2026-12-18', 'done', undefined, '3 tickets', undefined],
  ])
  assert.deepEqual(rows[0].steps.map(s => [s.title, s.now]), [['Base', false], ['Rebase', false], ['Tests', true], ['Merge', false], ['CI', false]])
  assert.equal(rows.length, 44)
})

test('what the wasm takes per call in Node, beside the device\'s figure', { skip: !built && 'no .fc-web (scripts/core-module.mjs)' }, async () => {
  const fc = await fcWeb()
  const now = Date.now()
  const args = { glacierWords: '', glacierNeeds: JSON.stringify(needsList(now)), glacierBoard: JSON.stringify(boardRead(now)), glacierBoardWords: '' }
  const out = {}
  for (const [name, arg] of Object.entries(args)) {
    const times = []
    for (let i = 0; i < 200; i++) {
      const start = performance.now()
      fc[name](arg)
      times.push(performance.now() - start)
    }
    times.sort((a, b) => a - b)
    out[name] = { p50: +times[100].toFixed(3), p95: +times[190].toFixed(3) }
  }
  console.log(`node wasm ms: ${JSON.stringify(out)}`)
  assert.ok(out.glacierBoard.p50 < 50)
})
