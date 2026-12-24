// The Simulator run's check of turning the device (ov-2060), with no Mac:
// scripts/ios-shell-shots.sh and scripts/ios-frame on the stand-ins in
// frame-check. It passes a pane that keeps its place and what is typed, and
// fails one that doesn't. The stand-ins are ours, so this says that the check
// can tell the two apart, and nothing about iOS.
//
// FC_SWIFTC names a Swift compiler; without it only the words are checked.
// native.yml gives one on a `shell_shots` run and on no other.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { needsList, orchestratorThread } from '../src/fixture.ts'
import { blocks } from '../src/prose.ts'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC
const SIZES = ['phone', 'duo', 'ipad-mini', 'ipad-13']

/// Each row's pieces of text, as the pane draws them.
const thread = orchestratorThread().map(row => row.kind === 'turn' ? [row.text]
  : blocks(row.text).flatMap(block => [...block.kind === 'item' ? [block.mark] : [], block.spans.map(span => span.text).join('')]))
/// The open questions, the newest last: a card each, and the one line each has beside Needs you.
const items = needsList(0).items.toReversed()
const who = item => item.terminal ? `${item.terminal.label} agent asks` : `${item.task.key} needs your decision`
const said = {
  thread,
  cards: items.map(item => [who(item), ...item.question.split('\n\n'), ...item.detail ? [item.detail] : [], item.actions.map(action => action.title).join(' ')]),
  lines: items.map(item => [`${who(item)}: ${item.question.split('\n\n')[0]}`]),
}

test('the UI test knows every row of the stand-in\'s thread by its words', () => {
  const swift = readFileSync(join(app, 'scripts/ios-frame/Reading.swift'), 'utf8')
  const starts = swift.match(/let rowStarts: \[\[String\]\] = \[\n([\s\S]*?)\n\]/)[1].split('\n').map(line => JSON.parse(line.trim().replace(/,$/, '')))
  const rowOf = text => starts.findIndex(row => row.some(start => text.startsWith(start)))
  thread.forEach((pieces, i) => {
    const words = pieces.filter(text => /\w/.test(text)) // a list item's mark is a piece too
    assert.deepEqual(words.map(rowOf), words.map(() => i % starts.length), pieces.join(' / '))
  })
  assert.ok(items.at(-1).detail.startsWith('The command reads and writes only'), 'the newest question, which atNewest looks for')
  assert.ok(items.at(-1).question.startsWith('Allow `cargo test'))
})

test('the builds refuse an SDK that leaves iPhone Duo\'s display unfilled', () => {
  const run = sdk => spawnSync(join(app, 'scripts/ios-sdk.sh'), { env: { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_SDK: sdk }, encoding: 'utf8' })
  for (const sdk of ['27.1', '27.3', '28.0', '28']) assert.equal(run(sdk).status, 0, sdk)
  for (const sdk of ['26.5', '27.0', '27', '9.3', '']) assert.equal(run(sdk).status, 1, sdk)
})

test('the native parts: a tab bar and lists that keep to it pass, and ones that don\'t fail (ov-2088)', { skip: !swiftc && 'FC_SWIFTC names no Swift compiler' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-parts-'))
  try {
    const script = join(app, 'scripts/ios-shell-shots.sh'), tests = join(scratch, 'tests')
    writeFileSync(join(scratch, 'said.json'), JSON.stringify(said))
    const env = { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_SAID: join(scratch, 'said.json') }
    execFileSync(script, ['build', tests], { env, stdio: ['ignore', 'ignore', 'inherit'] })
    const all = ['testTabsKeepThePlace', 'testTabsKeepWhatIsTyped', 'testRowsStayFew']
    for (const [fault, failing, words] of [
      ['none', [], /rows-native: \{/],
      ['switched', all.slice(0, 1), /error: XCTUnwrap failed - back from tab 1: the conversation is gone/],
      ['forgotten', all.slice(1, 2), /error: XCTAssertEqual failed: Optional\(""\) is not Optional\("half a thought"\) - back from tab 2/],
      ['untyped', all.slice(1, 2), /error: XCTAssertEqual failed: Optional\(""\) is not Optional\("half a thought"\) - the tabs turned to 3/],
      ['remade', all.slice(1, 2), /error: XCTAssertEqual failed: made 2 is not made 1 - the tabs turned to 3, the pane was made again/],
      ['over', all.slice(0, 2), /tab 1, and the pane is still over it/],
      ['many', all.slice(2), /600 rows at once, more than 120/],
      ['redraws', all.slice(2), /one ticket's change drew 1 to 88 rows/],
      ['bare', all.slice(0, 2), /no thread in the pane: 1 with that name, the first has 1 elements in it: .*'pane-box' "Message the orchestrator"/],
      ['outside', all.slice(0, 2), /the thread is at .*, not in the pane: /],
    ]) {
      const { status, stdout, stderr } = spawnSync(script, ['parts', 'phone', tests, join(scratch, fault)], { env: { ...env, FC_PANE: fault }, encoding: 'utf8' })
      const log = readFileSync(join(scratch, fault, 'parts.log'), 'utf8')
      assert.equal(status, failing.length ? 1 : 0, `${fault}: ${stdout}${stderr}${log}`)
      for (const name of all) assert.equal(log.includes(`${name}]' passed`), !failing.includes(name), `${fault}, ${name}: ${log}`)
      assert.match(log, words, fault)
      // What fails keeps the screen, and the run's own log says where.
      const kept = readdirSync(join(scratch, fault)).filter(file => file.startsWith('failed-')).sort()
      assert.deepEqual(kept, failing.flatMap(name => [`failed-${name}.png`, `failed-${name}.txt`]).sort(), `${fault}: ${stdout}`)
      for (const name of failing) assert.match(stdout, new RegExp(`^kept .*/failed-${name}\\.png and \\.txt$`, 'm'))
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('turning the device: a pane that keeps its place passes, and one that doesn\'t fails', { skip: !swiftc && 'FC_SWIFTC names no Swift compiler' }, t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-frame-'))
  try {
    const script = join(app, 'scripts/ios-shell-shots.sh'), tests = join(scratch, 'tests')
    writeFileSync(join(scratch, 'said.json'), JSON.stringify(said))
    const env = { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_SAID: join(scratch, 'said.json'), FC_TURN_SECONDS: '0.1' }
    execFileSync(script, ['build', tests], { env, stdio: ['ignore', 'ignore', 'inherit'] })

    const run = fault => {
      const out = join(scratch, fault)
      const { status, stdout, stderr } = spawnSync(script, ['shoot', 'App.app', tests, out], { env: { ...env, FC_PANE: fault }, encoding: 'utf8' })
      const files = readdirSync(out)
      // Taken first, so a failed check loses none.
      assert.deepEqual(files.filter(name => /^ios-.*\.png$/.test(name)).sort(), SIZES.flatMap(size => ['', '-landscape'].flatMap(side =>
        ['needs', 'board', 'orchestrator'].flatMap(screen => ['light', 'dark'].map(look => `ios-${size}${side}-${screen}-${look}.png`)))).sort(), stdout + stderr)
      for (const name of files.filter(name => /^ios-.*\.png$/.test(name))) {
        const [wide, tall] = readFileSync(join(out, name), 'utf8').split(' ').map(Number)
        assert.equal(wide > tall, name.includes('-landscape-'), `${name} is ${wide} by ${tall}`)
      }
      assert.deepEqual(files.filter(name => name.endsWith('.log')).sort(), SIZES.flatMap(size => ['light', 'dark', 'turning'].map(part => `${size}-${part}.log`)).sort())
      return { status, log: size => readFileSync(join(out, `${size}-turning.log`), 'utf8') }
    }

    // A Duo that a test can't turn: a picture of each screen as it is, and the turning checks fail and say why.
    {
      const out = join(scratch, 'stuck')
      const { status, stdout } = spawnSync(script, ['shoot', 'App.app', tests, out, 'duo'], { env: { ...env, FC_PANE: 'none', FC_STUCK: '1' }, encoding: 'utf8' })
      assert.equal(status, 1)
      assert.match(stdout, /duo: 6 of 12 pictures, the Simulator did not turn/)
      assert.equal(readdirSync(out).filter(name => /^ios-.*\.png$/.test(name)).length, 6)
      assert.match(readFileSync(join(out, 'duo-turning.log'), 'utf8'), /error: .*the app did not turn/)
    }

    const kept = run('none')
    for (const size of SIZES) {
      const log = kept.log(size)
      assert.match(log, /testTurningKeepsThePlace\]' passed[\s\S]*testTurningKeepsWhatIsTyped\]' passed/, log)
      t.diagnostic(`${size}: ${log.match(/^turned to 3: .*/m)[0]}`)
    }
    assert.equal(kept.status, 0)

    const place = 'testTurningKeepsThePlace', typed = 'testTurningKeepsWhatIsTyped'
    for (const [fault, failing, other, words] of [
      ['newest', place, typed, /turned to 3: the conversation is gone, was row/],
      ['adrift', place, typed, /error: XCTAssertEqual failed: .*turned to 3/],
      ['offset', place, typed, /error: XCT.*turned to 3/],
      ['gone', place, typed, /error: XCTAssertTrue failed - turned to [13], not at the newest line/],
      ['untyped', typed, place, /error: XCTAssertEqual failed: Optional\(""\) is not Optional\("half a thought"\) - turned to 3/],
    ]) {
      const { status, log } = run(fault)
      assert.equal(status, 1, `a pane with the fault '${fault}' passed`)
      for (const size of SIZES) {
        const said = log(size)
        assert.match(said, words, `${fault}, ${size}: ${said}`)
        assert.ok(!said.includes(`${failing}]' passed`), `${fault}, ${size}: ${said}`)
        assert.ok(said.includes(`${other}]' passed`), `${fault}, ${size}: ${said}`)
        t.diagnostic(`${fault}, ${size}: ${said.match(/error: .*/)[0]}`)
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
