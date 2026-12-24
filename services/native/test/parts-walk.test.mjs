// The native parts' check (ov-2088): the counts a list keeps of its rows
// (src/test-setup/rows-board.ts), and Android's walk (scripts/parts-walk.mjs)
// against a stand-in phone and the real local test setup. The walk passes parts
// that work and fails each that doesn't, saying why. Whether the app's do is
// native.yml's run.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, test } from 'node:test'

import { MOST_ROWS, rowProblems } from '../scripts/parts-walk.mjs'
import { manyTickets, RowCounts } from '../src/test-setup/rows-board.ts'

const app = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-parts-walk-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const board = {
  group: { put: [{ id: 'later', order: 2, tab: 'backlog' }, { id: 'now', order: 0, tab: 'board' }, { id: 'next', order: 1, tab: 'board' }] },
  ticket: { put: [{ id: 'a', group: 'now', title: 'A', v: 1 }, { id: 'b', group: 'next', title: 'B', v: 1 }, { id: 'c', group: 'later', title: 'C', v: 1 }] },
}

test('the list check has 600 tickets on the first tab, each with a time of its own', () => {
  const { tickets, changes } = manyTickets(board, 600, 1e12)
  assert.equal(changes.ticket.put, tickets)
  assert.deepEqual([...new Set(tickets.map(ticket => ticket.group))], ['now', 'next'])
  for (const key of ['id', 'since', 'key', 'rank']) assert.equal(new Set(tickets.map(ticket => ticket[key])).size, 600, key)
  assert.throws(() => manyTickets({}, 600, 0), /no board to copy/)
})

test('the counts are of the rows made, and of the rows one change draws', () => {
  let now = 0
  const { tickets } = manyTickets(board, 600, 1e12)
  const counts = new RowCounts('list', tickets, () => now)
  assert.equal(counts.change(() => assert.fail('nothing has a row yet')), null)
  now = 30
  const gone = tickets.slice(0, 10).map(ticket => counts.made(`ticket:${ticket.id}`))
  counts.made('head:now')
  let done = counts.change(ticket => { now += 2; counts.drawn(ticket.since) })
  done()
  assert.deepEqual(counts.said(), { kit: 'list', tickets: 600, mounted: 11, mostMounted: 11, deepest: 10, changes: 1, mostDrawn: 1, leastDrawn: 1, firstRowMs: 30, changeMs: 2, longestFrameMs: 0 })
  // Every row drew: seen. One that drew none: seen too.
  counts.change(() => { for (const ticket of tickets.slice(0, 10)) counts.drawn(ticket.since) })()
  counts.change(() => {})()
  assert.deepEqual([counts.said().leastDrawn, counts.said().mostDrawn], [0, 10])
  // A change while a row goes counts nothing.
  done = counts.change(() => {})
  gone[0]()
  done()
  assert.deepEqual([counts.said().changes, counts.said().mounted, counts.said().mostMounted], [3, 10, 11])
})

test('the limit is the web Board\'s own, in both walks', () => {
  const budget = readFileSync(join(app, '../web/test/browser/budget.json'), 'utf8')
  assert.match(budget, new RegExp(`"domRowsMax": ${MOST_ROWS}\\b`))
  assert.ok(readFileSync(join(app, 'scripts/ios-frame/FrameTests.swift'), 'utf8').includes(`mostMounted <= ${MOST_ROWS}`))
  assert.deepEqual(rowProblems({ tickets: 600, deepest: 300, mostMounted: 120, changes: 9, mostDrawn: 1, leastDrawn: 1 }), [])
  assert.equal(rowProblems({ tickets: 60, deepest: 20, mostMounted: 121, changes: 0, mostDrawn: 0, leastDrawn: 0 }).length, 5)
})

const bin = join(scratch, 'bin')
mkdirSync(bin)
writeFileSync(join(bin, 'adb'), `#!/bin/sh\nexec "${process.execPath}" --no-warnings "${join(app, 'test/stand-in-parts-phone.mjs')}" "$@"\n`)
chmodSync(join(bin, 'adb'), 0o755)
const freePort = () => new Promise(done => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)) }) })

async function walk(is) {
  const out = mkdtempSync(join(scratch, 'run-'))
  const LOCAL_PORT = String(await freePort())
  const server = spawn(process.execPath, ['local/server.mjs', '--port', LOCAL_PORT], { cwd: app, stdio: 'ignore' })
  try {
    // A minute: a busy computer takes more than ten seconds to start it.
    for (let n = 0; n < 600 && !await fetch(`http://127.0.0.1:${LOCAL_PORT}/log`).then(r => r.ok, () => false); n++) await new Promise(done => setTimeout(done, 100))
    const form = is.tablet ? 'tablet' : 'phone'
    const child = spawn(process.execPath, ['scripts/parts-walk.mjs', out, form], {
      cwd: app, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOCAL_PORT, PHONE_STATE: join(out, 'phone.json'), PHONE_IS: JSON.stringify(is), PARTS_WAIT: '15', PARTS_SETTLE: '0' },
    })
    let said = ''
    for (const from of [child.stdout, child.stderr]) from.on('data', d => { said += d })
    const code = await new Promise((done, fail) => { child.once('error', fail); child.once('close', done) })
    return { code, said, ...JSON.parse(readFileSync(join(out, `parts-${form}.json`), 'utf8')) }
  } finally { server.kill() }
}

describe('Android\'s walk', { concurrency: 3 }, () => {
  for (const tablet of [false, true]) {
    test(`passes parts that work, on a ${tablet ? 'tablet' : 'phone'}`, async () => {
      const { code, said, results, failures } = await walk({ tablet })
      assert.equal(code, 0, said)
      assert.deepEqual(failures, [])
      assert.deepEqual(Object.keys(results), ['tabs', 'rows-list', 'rows-native'])
      assert.equal(results.tabs.made, 1)
      assert.equal(results['rows-native'].jankyPercent, 2)
    })
  }
  for (const [fault, why] of [
    ['moved', /^tabs: back from the Board, the thread moved/], ['forgot', /^tabs: back from the Board, the box says ""/], ['remade', /^tabs: on its side, the box says ""/],
    ['over', /^tabs: the pane is still over the Board/], ['stuck', /^tabs: the thread did not scroll/],
    ['many', /^rows-native: 600 rows at once, more than 120/], ['redraws', /^rows-native: one ticket's change drew 1 to 90 rows/],
  ]) {
    test(`fails one that is ${fault}`, async () => {
      const { code, said, failures } = await walk({ fault })
      assert.equal(code, 1, said)
      assert.equal(failures.length, 1, said)
      assert.match(failures[0], why)
    })
  }
})
