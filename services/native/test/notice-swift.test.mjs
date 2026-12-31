// The notification extension's own Swift (modules/fc-device/notify/Notice.swift,
// ov-2075) opens what the runner's Rust sealed, in the fixture the daemon's,
// the relay's and the web worker's tests read, and says it in the worker's
// words. Needs a Swift compiler with CryptoKit, so it runs on a Mac:
// native.yml's ios-simulator job. FC_NOTICE_CHECK names one already built.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const app = resolve(import.meta.dirname, '..')
const built = process.env.FC_NOTICE_CHECK
const fixture = JSON.parse(readFileSync(resolve(app, '../../test/fixtures/notice-seal.json'), 'utf8'))
const compiles = process.platform === 'darwin' && (!!process.env.CI || spawnSync('swiftc', ['--version']).status === 0)

test('the extension opens a runner\'s notice and says it as the web worker does', { skip: !built && !compiles && 'needs a Mac\'s Swift' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-notice-'))
  try {
    const check = built ?? join(scratch, 'check')
    if (!built) execFileSync('swiftc', ['-o', check, join(app, 'modules/fc-device/notify/Notice.swift'), join(app, 'test/notice-check/main.swift')], { stdio: 'inherit' })
    const say = asked => JSON.parse(execFileSync(check, { input: JSON.stringify(asked), encoding: 'utf8' }))
    const summary = JSON.parse(fixture.plain)
    const plain = (kind, lines, more = {}) => ({ plain: JSON.stringify({ v: 1, kind, count: lines.length, lines, ...more }) })
    const line = (id, words, about = '', more = {}) => ({ id, line: words, about, ...more })
    const T = '6f1c0d1e-0000-4000-8000-000000001899'

    const [opened, ...refused] = say([
      { sealed: fixture.sealed, d: fixture.d },
      { sealed: fixture.sealed, d: Buffer.alloc(32, 8).toString('base64url') },
      { sealed: `${fixture.sealed.slice(0, -4)}AAAA`, d: fixture.d },
      { sealed: `C${fixture.sealed.slice(1)}`, d: fixture.d },
      { sealed: 'BB4Y', d: fixture.d },
      { sealed: 'not base64!', d: fixture.d },
    ])
    assert.deepEqual(opened, {
      title: '3 things need you',
      body: 'ov-1899 needs your decision: 7-day session keys\nov-1903 is ready for your review: iPhone passkey fix\nOvernight orchestrator is waiting for you: Approve the next batch?',
      data: { kind: 'needs', runner: 'r1', count: 3, items: summary.lines.map(({ line: _, about: __, ...item }) => item) },
      badge: 3,
    })
    assert.deepEqual(refused, [null, null, null, null, null], 'another phone\'s key, or bytes changed on the way')

    // Only what needs you has the icon's number: the whole count, though fewer are named.
    assert.deepEqual(say([plain('needs', [line('a', 'A')], { count: 7 }), plain('landed', [line('b', 'B')]), plain('login', [line('c', 'C')])]).map(said => said.badge), [7, null, null])

    const words = asked => say(asked).map(said => said && [said.title, said.body])
    assert.deepEqual(words([
      plain('needs', [line('a', 'ov-1 needs your decision', 'Keys')]),
      plain('needs', [line('a', 'ov-1 needs your decision')]),
      plain('needs', [line('a', 'One'), line('b', 'Two', 'B')], { count: 9 }),
      plain('finished', [line('a', 'Overnight is waiting for you')]),
      plain('landed', [line('a', 'ov-1', 'Keys')]),
      plain('landed', [line('a', 'ov-1', 'Keys'), line('b', 'ov-2')]),
      plain('main_red', [line('a', 'Main is red', 'CI failed at abc.')]),
      plain('resumed', [line('a', 'Work resumed', 'Claude'), line('b', 'x', 'Codex')]),
      plain('device_added', [line('device_added', 'A device was added to studio', 'Not yours?')]),
      plain('session_key_added', [line('session_key_added', 'A new key can open studio')]),
      plain('login', [line('login', 'Your Claude login on studio stopped working', 'Sign in again.')]),
      plain('approval', [line('approval', 'Approve a change on studio', 'Open it.')]),
    ]), [
      ['ov-1 needs your decision', 'Keys'],
      ['ov-1 needs your decision', 'Open Far Cooler to answer it.'],
      ['9 things need you', 'One\nTwo: B\nand 7 more'],
      ['Overnight is waiting for you', null],
      ['Landed: ov-1', 'Keys'],
      ['2 landed', 'ov-1: Keys\nov-2'],
      ['Main is red', 'CI failed at abc.'],
      ['Work resumed', 'Claude\nCodex'],
      ['A device was added to studio', 'Not yours?'],
      ['A new key can open studio', null],
      ['Your Claude login on studio stopped working', 'Sign in again.'],
      ['Approve a change on studio', 'Open it.'],
    ])

    // A summary it doesn't know says nothing, and no more is taken from one than the worker takes.
    assert.deepEqual(words([{ plain: 'x' }, { plain: '[]' }, plain('needs', []), plain('needs', [line('a', '')]), plain('other', [line('a', 'x')]), plain('needs', [line('a', 'x')], { v: 2 }), plain('needs', [line('a', 'x')], { count: 'many' })]), Array(7).fill(null))
    const [long] = say([plain('needs', [line('a', 'x'.repeat(500), 'y'.repeat(500), { ticket: T, terminal: '../../x', workspace: 7 }), ...Array.from({ length: 9 }, (_, i) => line(`b${i}`, 'z'))])])
    assert.equal(long.data.items.length, 5)
    assert.deepEqual(long.data.items[0], { id: 'a', ticket: T })
    assert.ok(long.body.startsWith(`${'x'.repeat(120)}: ${'y'.repeat(160)}\n`))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
