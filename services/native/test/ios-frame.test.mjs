// The Simulator run's check of turning the device (ov-2060), with no Mac:
// scripts/ios-shell-shots.sh and scripts/ios-frame on the stand-ins in
// frame-check. It passes a pane that keeps its place and what is typed, and
// fails one that doesn't. The stand-ins are ours, so this says that the check
// can tell the two apart, and nothing about iOS.
//
// FC_SWIFTC names a Swift compiler; without it the words are checked, and the time
// limits (ov-2137) on a stand-in for the UI test too.
// native.yml gives one on a `shell_shots` run and on no other.

import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { CLOSING, DONE_BY, LIMITS, PICTURES_SECONDS, SET_SECONDS } from '../scripts/ios-shoot.mjs'
import { needsList, orchestratorThread } from '../src/fixture.ts'
import { blocks } from '../src/prose.ts'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC
const SIZES = ['duo', 'phone', 'ipad-mini', 'ipad-13']

/// Each row's pieces of text, as the pane draws them.
const thread = orchestratorThread().map(row => row.kind === 'turn' ? [row.text]
  : blocks(row.text).flatMap(block => [...block.kind === 'item' ? [block.mark] : [], block.spans.map(span => span.text).join('')]))
/// The open questions, the newest last: a card each, and the one line each has beside Needs you.
const items = needsList(0).items.toReversed()
const who = item => item.terminal ? `${item.terminal.label} agent asks` : `${item.task.key} needs your decision`
/// As the app words a question (src/shared/coded.tsx, ov-2217): a command without its backticks.
const worded = text => text.replace(/`([^`\n]+)`/g, '$1')
const said = {
  thread,
  cards: items.map(item => [who(item), ...item.question.split('\n\n').map(worded), ...item.detail ? [worded(item.detail)] : [], item.actions.map(action => action.title).join(' ')]),
  lines: items.map(item => [`${who(item)}: ${worded(item.question.split('\n\n')[0])}`]),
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
      ['switched', all.slice(0, 1), /error: back from tab 1: the conversation is gone, was row \d.*is at its newest line and shows [1-9]\d* of the \d+ texts in it.*: ".+" at \d+.*Two seconds later: still none.*The pane: made 1/],
      ['pixel', [], /back from tab 2: row/],
      ['two', all.slice(0, 1), /back from tab 1, the thread moved: its lines moved by 2\.0 to 2\.0 pt, and a pixel is 1\.0/],
      ['uneven', all.slice(0, 1), /back from tab 1, the thread moved: its lines moved by 0\.0 to 1\.0 pt/],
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
    // The rows are swiped in their own column (ov-2222): on an iPad mini the middle of the screen is left of it. A list
    // that takes no swipe fails at each size. Only the rows are judged: `parts` is run on a phone, and on a Duo the
    // tabs' tests find it can't be turned upright.
    for (const size of ['duo', 'ipad-mini']) {
      for (const [fault, words] of [['none', /testRowsStayFew\]' passed/], ['still', /error: .*rows-list scrolled only to ticket 20/]]) {
        const out = join(scratch, `${size}-${fault}`)
        const ran = spawnSync(script, ['parts', size, tests, out], { env: { ...env, FC_PANE: fault }, encoding: 'utf8' })
        assert.match(readFileSync(join(out, 'parts.log'), 'utf8'), words, `${size}, ${fault}: ${ran.stdout}${ran.stderr}`)
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

/// Runs the script on stand-ins that hang where `hang` says, in a folder of its own.
function shoot(tests, scratch, hang, sizes, env = {}) {
  const out = mkdtempSync(join(scratch, 'out-'))
  return new Promise(done => {
    const child = spawn(join(app, 'scripts/ios-shell-shots.sh'), ['shoot', 'App.app', tests, out, ...sizes], {
      env: { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_SAID: join(scratch, 'said.json'), FC_HANG: hang, FC_LIMITS: 'boot=3,turn=3,picture=3', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let said = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { said += data })
    child.on('close', status => done({ status, said, out, taken: size => readdirSync(out).filter(name => name.startsWith(`ios-${size}-`) && name.endsWith('.png')).length }))
  })
}

for (const [kind, skip] of [['a stand-in for the UI test', false], ['the UI test itself', !swiftc && 'FC_SWIFTC names no Swift compiler']]) {
  test(`a Simulator that hangs is stopped, and said, and costs no other size its pictures, on ${kind} (ov-2137)`, { skip }, async () => {
    const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-hang-'))
    try {
      const tests = join(scratch, 'tests')
      writeFileSync(join(scratch, 'said.json'), JSON.stringify(said))
      if (kind === 'the UI test itself') execFileSync(join(app, 'scripts/ios-shell-shots.sh'), ['build', tests], { env: { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}` }, stdio: ['ignore', 'ignore', 'inherit'] })
      else {
        mkdirSync(join(tests, 'Build/Products'), { recursive: true })
        writeFileSync(join(tests, 'Build/Products/Frame.xctestrun'), '')
      }
      const late = String(Math.floor(Date.now() / 1000) - DONE_BY.duo)
      const [boot, turn, picture, out] = await Promise.all([
        shoot(tests, scratch, 'boot:duo', ['duo', 'phone']),
        shoot(tests, scratch, 'turn:duo', ['duo', 'phone']),
        shoot(tests, scratch, 'picture:ipad-13:5', ['ipad-13', 'ipad-mini']),
        shoot(tests, scratch, '', ['duo', 'phone'], { FC_SET_STARTED: late }),
      ])

      assert.match(boot.said, /duo: STUCK: 'boot' passed its limit of 3 s/)
      assert.match(readFileSync(join(boot.out, 'duo-boot.log'), 'utf8'), /Waiting on Data Migration/)
      assert.deepEqual([boot.taken('duo'), boot.taken('phone')], [0, 12], boot.said)

      // The three that need no turn are taken in each look.
      assert.equal(turn.said.match(/duo: STUCK: 'turn to .*' passed its limit of 3 s/g)?.length, 2, turn.said)
      assert.deepEqual([turn.taken('duo'), turn.taken('phone')], [6, 12], turn.said)

      assert.equal(picture.said.match(/ipad-13: STUCK: 'picture ipad-13-landscape board' passed its limit of 3 s/g)?.length, 2, picture.said)
      assert.deepEqual([picture.taken('ipad-13'), picture.taken('ipad-mini')], [8, 12], picture.said)

      for (const [{ status, said, out }, size] of [[boot, 'duo'], [turn, 'duo'], [picture, 'ipad-13']]) {
        assert.equal(status, 1, said)
        assert.match(said, new RegExp(`${size}: +Simulator: Booted`), said)
        assert.match(readFileSync(join(out, `stuck-${size}-1.txt`), 'utf8'), /passed its limit[\s\S]*Simulator: Booted\nrunning on it: .*dev\.farcooler\.spike\.test\nits screen: stuck-.*\.png\nthe Mac: load/)
        assert.ok(existsSync(join(out, `stuck-${size}-1.png`)))
      }

      // A size whose time was used up is said, and the next one has its own.
      assert.equal(out.status, 1)
      assert.match(out.said, /duo: NOT TAKEN: its time was up/)
      assert.equal(out.taken('phone'), 12, out.said)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
}

test('a Simulator that has to be made is, inside its own limit, and leaves no file name that the upload refuses (ov-2137)', async () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-made-'))
  try {
    const tests = join(scratch, 'tests')
    mkdirSync(join(tests, 'Build/Products'), { recursive: true })
    writeFileSync(join(tests, 'Build/Products/Frame.xctestrun'), '')
    // Each kind of file is in the folder: the pictures and logs of a size, and the state of one that hung.
    const [made, hung] = await Promise.all([
      shoot(tests, scratch, '', ['duo'], { FC_UNLISTED: '1', FC_LIMITS: '' }),
      shoot(tests, scratch, 'boot:duo', ['duo'], { FC_UNLISTED: '1' }),
    ])
    assert.deepEqual([made.status, made.taken('duo')], [0, 12], made.said)
    const steps = readFileSync(join(made.out, 'steps.tsv'), 'utf8').split('\n').map(line => line.split('\t'))
    assert.deepEqual(steps.filter(([, name]) => name === 'find or make one').map(([size, , , limit]) => [size, Number(limit)]), [['duo', LIMITS.find]], made.said)
    assert.match(hung.said, /duo: STUCK: 'boot' passed/)
    // actions/upload-artifact fails the whole upload for one of these.
    for (const { out } of [made, hung]) assert.deepEqual(readdirSync(out, { recursive: true }).filter(name => /[":<>|*?\r\n]/.test(name)), [])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

/// A Mac this slow, on a clock 60 times as fast: 30 s for xcodebuild to begin and 8 s a launch are assumed, not measured.
const SLOW = 60
const slowly = (tests, scratch, boot, sizes, env) => shoot(tests, scratch, '', sizes, {
  FC_CLOCK: String(SLOW), FC_BOOT_SECONDS: String(boot / SLOW), FC_START_SECONDS: String(30 / SLOW), FC_LAUNCH_SECONDS: String(8 / SLOW),
  // Not tried here, and a busy computer's half second is 30 s of them. The sizes' times are as they are.
  // But the wait for a usable Mac has its own, and those it leaves time for.
  FC_LIMITS: Object.keys(LIMITS).filter(name => !['settle', 'install', 'state'].includes(name)).map(name => `${name}=900`).join(),
  ...env,
})

test('the app is installed when the Mac is usable, or when that wait has had its time, and a failed install is tried once more (ov-2139)', async () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-busy-'))
  try {
    const tests = join(scratch, 'tests')
    mkdirSync(join(tests, 'Build/Products'), { recursive: true })
    writeFileSync(join(tests, 'Build/Products/Frame.xctestrun'), '')
    const mac = (name, ...looks) => {
      writeFileSync(join(scratch, name), looks.map(look => `${look}\n`).join(''))
      return { FC_MAC: join(scratch, name) }
    }
    const failsOnce = join(scratch, 'fails-once')
    writeFileSync(failsOnce, '')
    const [settles, busy, hangs, fails, slowest] = await Promise.all([
      shoot(tests, scratch, '', ['duo'], { ...mac('settles', '9364.20 91', '9100.00 4000', '2.00 91', '2.00 4000'), FC_CLOCK: '10', FC_LIMITS: Object.keys(LIMITS).map(name => `${name}=900`).join(), FC_SET_STARTED: String(Date.now() / 1000 + 9000) }),
      shoot(tests, scratch, '', ['duo'], { ...mac('busy', '9364.20 91'), FC_LIMITS: 'settle=2' }),
      shoot(tests, scratch, 'install:duo', ['duo', 'phone'], { ...mac('hangs', '9364.20 91'), FC_LIMITS: 'settle=2,install=2' }),
      shoot(tests, scratch, '', ['duo'], { FC_INSTALL_FAILS: failsOnce, FC_LIMITS: '' }),
      // The slowest boot, and then a Mac that is never usable.
      slowly(tests, scratch, LIMITS.boot, ['duo'], mac('slowest', '9364.20 91')),
    ])
    const steps = ({ out }) => readFileSync(join(out, 'steps.tsv'), 'utf8').split('\n').map(line => line.split('\t')[1]).filter(name => ['boot', 'settle', 'install', 'look light'].includes(name))
    const once = ['boot', 'settle', 'install', 'look light']

    // Load and memory are each waited for, alone too.
    assert.deepEqual([settles.status, settles.taken('duo')], [0, 12], settles.said)
    assert.match(settles.said, /duo: waiting up to \d+ s for load at \d+ or less and 500 MB of memory: load 9364\.2 168\.4 73\.6 on \d+ cores, 91 MB of memory to be had/)
    assert.match(settles.said, /duo: the Mac is usable after \d+ s: load 2\.0 .* 4000 MB/)
    assert.equal(readFileSync(join(scratch, 'settles'), 'utf8'), '2.00 4000\n', 'it looked until the Mac was usable')
    assert.deepEqual(steps(settles), once)

    // One that is never usable is tried all the same.
    assert.deepEqual([busy.status, busy.taken('duo')], [0, 12], busy.said)
    assert.match(busy.said, /duo: the Mac is STILL BUSY after \d+ s of 2, going on: load 9364\.2 .*, not load at \d+ or less and 500 MB of memory/)
    assert.deepEqual(steps(busy), once)

    assert.equal(hangs.status, 1, hangs.said)
    assert.deepEqual(hangs.said.match(/duo: STUCK: 'install' passed its limit of 2 s.*/g), ["duo: STUCK: 'install' passed its limit of 2 s; trying once more", "duo: STUCK: 'install' passed its limit of 2 s"], hangs.said)
    assert.equal(hangs.said.match(/duo: the Mac is STILL BUSY/g).length, 2, 'it waits again before the second')
    assert.match(readFileSync(join(hangs.out, 'stuck-duo-2.txt'), 'utf8'), /the Mac: load 9364\.2 .* 91 MB/)
    assert.deepEqual([hangs.taken('duo'), hangs.taken('phone')], [0, 12], hangs.said)

    // The size hasn't failed when the second goes well.
    assert.deepEqual([fails.status, fails.taken('duo')], [0, 12], fails.said)
    assert.match(fails.said, /duo: install failed \(1\): Failed to install; trying once more/)

    assert.deepEqual([slowest.status, slowest.taken('duo')], [0, 12], slowest.said)
    assert.match(slowest.said, /duo: the Mac is STILL BUSY after/)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('a boot as slow as its limit allows still gets iPhone Duo its 12 pictures, and a size out of time is not called stuck (ov-2137)', async () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-slow-'))
  try {
    const tests = join(scratch, 'tests')
    mkdirSync(join(tests, 'Build/Products'), { recursive: true })
    writeFileSync(join(tests, 'Build/Products/Frame.xctestrun'), '')
    const [slow, late] = await Promise.all([
      slowly(tests, scratch, LIMITS.boot, ['duo']),
      // Duo has 4 s left, and its second picture never comes.
      shoot(tests, scratch, 'picture:duo:2', ['duo', 'phone'], { FC_LIMITS: '', FC_SET_STARTED: String(Date.now() / 1000 - DONE_BY.duo + CLOSING + 4) }),
    ])
    assert.deepEqual([slow.status, slow.taken('duo')], [0, 12], slow.said)

    assert.equal(late.status, 1, late.said)
    assert.match(late.said, /duo: OUT OF TIME: \d+ s into 'picture duo board', whose own limit is 30 s/)
    assert.match(late.said, /duo: dark: NOT TAKEN: its time was up before it began/)
    assert.doesNotMatch(late.said, /STUCK|duo: look dark/)
    assert.deepEqual(readdirSync(late.out).filter(name => /^(stuck|out-of-time)-.*\.txt$/.test(name)), ['out-of-time-duo-1.txt'])
    assert.deepEqual([late.taken('duo'), late.taken('phone')], [1, 12], late.said)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('the set, iPhone Duo first, is planned inside 30 minutes with its uploads (ov-2137)', () => {
  const job = /^  ios-frame:\n[\s\S]*?(?=^  \w)/m.exec(readFileSync(join(app, '../../.github/workflows/native.yml'), 'utf8'))[0]
  const uploads = [...job.matchAll(/uses: actions\/upload-artifact.*\n(?: {8}.*\n)*?/g)].length
  const limits = [...job.matchAll(/upload-artifact.*\n {8}if: always\(\)\n {8}timeout-minutes: (\d+)/g)].map(found => Number(found[1]) * 60)
  assert.equal(limits.length, uploads, 'every upload has a limit')
  assert.deepEqual(Object.keys(DONE_BY), SIZES)
  assert.ok(job.indexOf('" duo') > 0 && job.indexOf('" duo') < job.indexOf('shell-shots-duo') && job.indexOf('shell-shots-duo') < job.indexOf('phone ipad-mini ipad-13'), 'Duo is uploaded before the next size')
  assert.ok(Math.max(...Object.values(DONE_BY)) <= SET_SECONDS)
  assert.ok(SET_SECONDS + limits.at(-1) <= 30 * 60)
  // A step's own limit is for when the script can't hold its time, so it comes after.
  const step = Number(/name: iPhone Duo's pictures\n {8}timeout-minutes: (\d+)/.exec(job)[1]) * 60
  assert.ok(step > DONE_BY.duo && step <= DONE_BY.duo + 180, `${step} s`)
  // The slowest boot and two installs at their limit leave the pictures their time, and the Mac 2 minutes to settle.
  assert.ok(DONE_BY.duo - CLOSING - (2 * LIMITS.find + LIMITS.boot + 2 * LIMITS.install + LIMITS.state + 5) - PICTURES_SECONDS >= 120)
  // A boot like run 51572124906's has the whole wait, before each install.
  assert.ok(DONE_BY.duo - CLOSING - (10 + 103 + 2 * LIMITS.settle + 2 * LIMITS.install + LIMITS.state + 5) >= PICTURES_SECONDS)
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
      const pictures = spawnSync(script, ['shoot', 'App.app', tests, out], { env: { ...env, FC_PANE: fault }, encoding: 'utf8' })
      assert.equal(pictures.status, 0, pictures.stdout + pictures.stderr)
      const { status, stdout, stderr } = spawnSync(script, ['turn', 'App.app', tests, out], { env: { ...env, FC_PANE: fault }, encoding: 'utf8' })
      const files = readdirSync(out)
      // Taken first, so a failed check loses none.
      assert.deepEqual(files.filter(name => /^ios-.*\.png$/.test(name)).sort(), SIZES.flatMap(size => ['', '-landscape'].flatMap(side =>
        ['needs', 'board', 'orchestrator'].flatMap(screen => ['light', 'dark'].map(look => `ios-${size}${side}-${screen}-${look}.png`)))).sort(), stdout + stderr)
      for (const name of files.filter(name => /^ios-.*\.png$/.test(name))) {
        const [wide, tall] = readFileSync(join(out, name), 'utf8').split(' ').map(Number)
        assert.equal(wide > tall, name.includes('-landscape-'), `${name} is ${wide} by ${tall}`)
      }
      assert.deepEqual(files.filter(name => /-(light|dark|turning)\.log$/.test(name)).sort(), SIZES.flatMap(size => ['light', 'dark', 'turning'].map(part => `${size}-${part}.log`)).sort())
      return { status, log: size => readFileSync(join(out, `${size}-turning.log`), 'utf8') }
    }

    // A Duo that a test can't turn: a picture of each screen as it is, and the turning checks fail and say why.
    {
      const out = join(scratch, 'stuck')
      const [{ status, stdout }, turned] = ['shoot', 'turn'].map(mode => spawnSync(script, [mode, 'App.app', tests, out, 'duo'], { env: { ...env, FC_PANE: 'none', FC_STUCK: '1' }, encoding: 'utf8' }))
      assert.deepEqual([status, turned.status], [0, 1], stdout + turned.stdout)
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
      ['offset', place, typed, /error: (?:XCTAssertEqual failed: .*|)turned to 3/],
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
