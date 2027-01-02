// The Simulator run's check of turning the device (ov-2060), with no Mac:
// scripts/ios-shell-shots.sh and scripts/ios-frame on the stand-ins in
// frame-check. It passes a pane that keeps its place and what is typed, and
// fails one that doesn't. The stand-ins are ours, so this says that the check
// can tell the two apart, and nothing about iOS.
//
// FC_SWIFTC names a Swift compiler, and native.yml gives one on every run. Without it the words are checked, and the
// time limits (ov-2137) and the picture run's own steps (ov-2230) on a stand-in for the UI test.

import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { biggest, busiest, CLOSING, DONE_BY, fileOf, LIMITS, PICTURES_SECONDS, processesOf, SCREENS, SET_SECONDS, shotsOf, UNNEEDED } from '../scripts/ios-shoot.mjs'
import { needsList, orchestratorThread } from '../src/fixture.ts'
import { blocks } from '../src/prose.ts'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC
// There the walk says each failure twice, the second time for the run's own page. What it says is counted here (ov-2285).
delete process.env.GITHUB_ACTIONS
// And with CI set, each walk looks at the Mac once more after the boot and stops services, which only ov-2349's test is
// about: it sets CI itself.
delete process.env.CI
const SIZES = ['duo', 'phone', 'ipad-mini', 'ipad-13']

/// Each row's pieces of text, as the pane draws them.
const thread = orchestratorThread().map(row => row.kind === 'turn' ? [row.text]
  : blocks(row.text).flatMap(block => [...block.kind === 'item' ? [block.mark] : [], block.spans.map(span => span.text).join('')]))
/// The open questions, the newest last: the one line each has in the chat.
const items = needsList(0).items.toReversed()
const who = item => item.terminal ? `${item.terminal.label} agent asks` : `${item.task.key} needs your decision`
/// As the app words a question (src/shared/coded.tsx, ov-2217): a command without its backticks.
const worded = text => text.replace(/`([^`\n]+)`/g, '$1')
const said = {
  thread,
  lines: items.map(item => [`${who(item)}: ${worded(item.question.split('\n\n')[0])}`]),
  // How many there are of Needs you's questions, by the answer each has, and the first question's line.
  answers: items.toReversed().map(item => item.actions[0].title),
  question: worded(items.at(-1).question.split('\n\n')[0]),
}

/// Whether each picture there is shows what its name says, on the display and the way up that it says, and how many there are.
function taken(out, size) {
  const shots = shotsOf(size).filter(shot => existsSync(join(out, fileOf(size, shot))))
  for (const shot of shots) {
    const [screen, pose, look] = shot.split('/')
    const [wide, tall, opened, items, shown] = readFileSync(join(out, fileOf(size, shot)), 'utf8').trim().split(' ')
    assert.equal(Number(wide) > Number(tall), pose.endsWith('side'), `${shot} is ${wide} by ${tall}`)
    if (size === 'duo') assert.equal(Math.max(wide, tall), pose.startsWith('folded') ? 678 : 951, shot)
    assert.deepEqual([opened, Number(items), shown], [{ nothing: 'needs', ticket: 'ticket/t-1951' }[screen] ?? screen, screen === 'nothing' ? 0 : 28, look], shot)
  }
  return shots.length
}

test('the UI test knows every row of the stand-in\'s thread by its words', () => {
  const swift = readFileSync(join(app, 'scripts/ios-frame/Reading.swift'), 'utf8')
  const starts = swift.match(/let rowStarts: \[\[String\]\] = \[\n([\s\S]*?)\n\]/)[1].split('\n').map(line => JSON.parse(line.trim().replace(/,$/, '')))
  const rowOf = text => starts.findIndex(row => row.some(start => text.startsWith(start)))
  thread.forEach((pieces, i) => {
    const words = pieces.filter(text => /\w/.test(text)) // a list item's mark is a piece too
    assert.deepEqual(words.map(rowOf), words.map(() => i % starts.length), pieces.join(' / '))
  })
  assert.ok(said.question.startsWith('Allow cargo test'))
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
    const all = ['testTabsKeepThePlace', 'testTabsKeepWhatIsTyped', 'testRowsStayFew', 'testTheChatSlides', 'testTheBoxGrows', 'testTheBoxRises', 'testTheBoxPastes']
    for (const [fault, failing, words] of [
      ['none', [], /rows-native: \{/],
      ['switched', all.slice(0, 1), /error: back from tab 1: the conversation is gone, was row \d.*is at its newest line and shows [1-9]\d* of the \d+ texts in it.*: ".+" at \d+.*Two seconds later: still none.*The chat: made 1/],
      ['pixel', [], /back from tab 2: row/],
      ['two', all.slice(0, 2), /back from tab 1, the thread moved: its lines moved by 2\.0 to 2\.0 pt, and a pixel is 1\.0/],
      ['uneven', all.slice(0, 1), /back from tab 1, the thread moved: its lines moved by 0\.0 to 1\.0 pt/],
      ['forgotten', all.slice(1, 2), /error: XCTAssertEqual failed: Optional\(""\) is not Optional\("half a thought"\) - back from tab 2/],
      ['untyped', all.slice(1, 2), /error: XCTAssertEqual failed: Optional\(""\) is not Optional\("half a thought"\) - the tabs turned to 3/],
      ['remade', all.slice(1, 2), /error: XCTAssertEqual failed: made 2 is not made 1 - the tabs turned to 3, the chat was made again/],
      ['over', all.slice(0, 2), /tab 1, and the chat is still over it/],
      ['many', all.slice(2, 3), /600 rows at once, more than 120/],
      ['redraws', all.slice(2, 3), /one ticket's change drew 1 to 88 rows/],
      // Late frames are said and judge nothing (ov-2287).
      ['slow', [], /slides, slide, close by drag: 30 frames at 60, 2 missed \(6%\), longest 50\.1 ms, 0 rows drawn/],
      ['drawn', all.slice(3, 4), /error: .*the chat draws rows as it slides: slide, close by drag: .*longest 16\.7 ms, 3 rows drawn; .*slide-writing, open by tap: /],
      ['busy', [], /slides, slide, close by tap: 30 frames at 60, 0 missed/],
      ['stiff', all.slice(3, 4), /error: .*the chat didn't go by a drag/],
      ['short', [all[4], all[6]], /error: XCTAssertTrue failed - pane, upright: line 2 made the box 20\.3\d* tall, from 20\.3\d*, and one line is 20\.3/],
      ['unpasted', [all[4], all[6]], /error: .*pane, upright: the box with four lines pasted, and one line is 20\.3/],
      ['endless', all.slice(4, 5), /error: .*pane, upright: the box has no limit/],
      ['left', [all[4], all[6]], /error: .*pane, upright: the box with its words sent/],
      // What is pasted, and where the finger is for it (ov-2385).
      ['roomless', all.slice(6), /error: pane, one line by the padding: no Paste in the box's menu/],
      ['wordsonly', all.slice(6), /error: pane, a picture by the words: no Paste in the box's menu/],
      ['keyless', all.slice(6), /error: .*2 is not 3 - pane, a picture by the keyboard: the pictures that wait/],
      ['unsaid', all.slice(6), /error: .*pane: nothing says that the picture wasn't taken/],
      ['named', all.slice(6), /error: .*picture\.png.*pane, a picture by the words: the words/],
      ['cramped', all.slice(4, 5), /error: .*ticket, side: no message box is in sight: the app is .*852.*, and ticket-field .*, ticket-head .*, ticket-activity /],
      // A box slow to shrink is waited for, and how long it took is said (ov-2321). Half a second is the most (ov-2322), by the
      // app's own clock, from the last key it was given: XCTest can have typed them all long before that (ov-2333).
      ['tardy', all.slice(4, 5), /the box, pane, upright, deleted: 20\.3\d* tall after [1-4]\.\d s\nthe box, pane, upright, deleted: 49 keys in 0\.80 s, and still 1\.0\d s after the last, and typeText was \d+\.\d s\n.*error: .*pane, upright, deleted: the box wasn't one line yet half a second after the last key/],
      ['trickles', [], /the box, pane, upright, deleted: 20\.3\d* tall after [1-4]\.\d s\nthe box, pane, upright, deleted: 49 keys in 0\.80 s, and still 0\.2\d s after the last/],
      // One that only begins to shrink long after the last key, when it has been still for a while, or that never does (ov-2333).
      ['dawdles', all.slice(4, 5), /deleted: 49 keys in 0\.80 s, and still 1\.8\d s after the last.*\n.*error: .*pane, upright, deleted: the box wasn't one line yet half a second after the last key/],
      ['stays', all.slice(4, 5), /deleted: 49 keys in 0\.80 s, and still 5\.0\d s after the last.*\n.*error: .*pane, upright: the box with its words deleted/],
      // The keyboard takes the conversation up, past the chat's head, and lets it down again (ov-2314).
      ['emptied', all.slice(1, 2), /error: .*with the keyboard up, the newest line is gone: .*shows 1 of the 2 texts/],
      ['stranded', all.slice(1, 2), /error: .*(with the keyboard gone, the thread isn't in its place|the thread is at .*, not in the chat)/],
      // The message box goes with the keyboard (ov-2314): late, back, up once more at the end, or without the conversation.
      ['lags', all.slice(5, 6), /error: .*the box and the keyboard part: chat, up by a tap: 50\.\d pt off at most, [^;]*, 0\.0 back.*chat, writing, up by a tap: .*ticket, down by a drag: /],
      ['early', all.slice(5, 6), /part: chat, up by a tap: 23\.4 pt off at most, 31\.4 from the keyboard, 0\.0 back, the conversation 0\.0 apart.*ticket, down by a drag: 23\.4 pt off/],
      ['wavers', all.slice(5, 6), /part: chat, up by a tap: 25\.0 pt off at most, [^;]*, 8\.\d back/],
      ['leaps', all.slice(5, 6), /part: chat, up by a tap: 40\.0 pt off at most, 48\.0 from the keyboard, 40\.0 back/],
      ['parts', all.slice(5, 6), /part: chat, up by a tap: 0\.0 pt off at most, 8\.0 from the keyboard, 0\.0 back, the conversation 12\.0 apart/],
      ['hardware', all.slice(5, 6), /chat, up by a tap: it went 0 pt, so no keyboard came or went/],
      // A point off is the screen's rounding, though it reads more than 8.5 from the keyboard. Three are late (ov-2356).
      ['jitter', [], /the box, chat, down by a tap: 0\.6 pt off at most, 8\.6 from the keyboard, 0\.0 back/],
      ['drifts', all.slice(5, 6), /part: chat, up by a tap: 3\.0 pt off at most, 11\.0 from the keyboard, 0\.0 back/],
      // It keeps to its place the whole way, and its place is behind the keyboard, or far over it.
      ['sunk', all.slice(5, 6), /part: chat, up by a tap: the box rests behind the keyboard: 0\.0 pt off at most, 50\.0 from the keyboard, 0\.0 back, .*-50\.0 over the keyboard; .*ticket, down by a drag: the box rests behind/],
      ['high', all.slice(5, 6), /part: chat, up by a tap: the box rests high over the keyboard: 0\.0 pt off at most, 200\.0 from the keyboard, 0\.0 back, .* 200\.0 over the keyboard; .*ticket, down by a drag: the box rests high/],
      // Put back only a while after the turn, it is waited for. One that ends up elsewhere fails, by however much (ov-2300).
      ['settling', [], /turned to 3: row/],
      ['adrift', all.slice(0, 1), /error: XCTAssertEqual failed: .*turned to 3/],
      ['newest', all.slice(0, 1), /turned to 3: the conversation is gone, was row/],
      ['bare', all.slice(0, 2), /no thread in the chat: 1 with that name, the first has 2 elements in it: .*'pane-box' "Message the orchestrator"/],
      ['outside', all.slice(0, 2), /the thread is at .*, not in the chat: /],
      // An app that XCTest can't quit is ended from outside, and asked twice; one that stays is the Simulator's fault (ov-2330).
      ['lingers', [], /testTheBoxRises\]' passed/],
      ['stubborn', [], /testTheBoxRises\]' passed/],
      ['unkillable', all, /error: the Simulator was at fault: it did not end dev\.farcooler\.spike\.test, asked twice/],
    ]) {
      const { status, stdout, stderr } = spawnSync(script, ['parts', 'phone', tests, join(scratch, fault)], { env: { ...env, FC_PANE: fault, FC_RUNNING: join(scratch, `${fault}.running`) }, encoding: 'utf8' })
      const log = readFileSync(join(scratch, fault, 'parts.log'), 'utf8')
      // The message box's three are run before the others, so a Mac that tires loses those (ov-2330).
      if (fault === 'none') assert.deepEqual([...log.matchAll(/Test Case .*?(\w+)\]' passed/g)].slice(0, 3).map(([, name]) => name), ['testTheBoxGrows', 'testTheBoxPastes', 'testTheBoxRises'])
      // All eight moves' times are said, and of those made while a reply is written, what the main thread did (ov-2287).
      // The other parts say what they found whatever the slide did.
      if (fault === 'slow' || fault === 'drawn') {
        assert.match(stdout, /rows-native: \{/)
        for (const move of ['close by tap', 'open by tap', 'close by drag', 'open by drag']) {
          for (const screen of ['slide', 'slide-writing']) assert.match(stdout, new RegExp(`^slides, ${screen}, ${move}: 30 frames`, 'm'))
          assert.match(stdout, new RegExp(`^main thread, slide-writing, ${move}: 50\\.1 ms: 25 samples; 20 of CTLineDraw`, 'm'))
        }
        assert.doesNotMatch(stdout, /^main thread, slide, /m)
      }
      // Of a move that parts, each frame that does is said: where the two were, and what moved them where that isn't as before (ov-2333).
      if (fault === 'early') {
        assert.match(stdout, /^the box, chat, up by a tap, parted at 0\.\d{3} s, read in 0\.00 ms, the keyboard's top is at \d+\.\d and the box's foot at \d+\.\d, -\d+\.\d off and 0\.0 back: KeyboardFollow \[CAKeyframeAnimation from 0 s\]\n.* back\n/m)
        assert.match(stdout, /^the box, chat, up by a tap, parted .* back: KeyboardFollow \[CAKeyframeAnimation from 1 s\]$/m)
      }
      if (fault === 'none') assert.doesNotMatch(stdout, /parted/)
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

/// What `build` leaves, without its compiled UI test.
function standIn(tests) {
  mkdirSync(join(tests, 'Build/Products'), { recursive: true })
  for (const name of ['Frame.xctestrun', 'duo-pose']) writeFileSync(join(tests, 'Build/Products', name), '')
}

/// Runs the script on stand-ins that hang where `hang` says, in a folder of its own.
function shoot(tests, scratch, hang, sizes, env = {}) {
  const out = mkdtempSync(join(scratch, 'out-')), poses = mkdtempSync(join(scratch, 'poses-'))
  return new Promise(done => {
    const child = spawn(join(app, 'scripts/ios-shell-shots.sh'), ['shoot', 'App.app', tests, out, ...sizes], {
      env: { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_SAID: join(scratch, 'said.json'), FC_HANG: hang, FC_POSES: poses, FC_TURN_SECONDS: '0.2', FC_LIMITS: 'boot=5,turn=5,picture=5,hold=5', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let said = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { said += data })
    child.on('close', status => done({ status, said, out, taken: size => taken(out, size) }))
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
        standIn(tests)
      }
      const late = String(Math.floor(Date.now() / 1000) - DONE_BY.duo)
      const [boot, hold, turn, picture, out] = await Promise.all([
        shoot(tests, scratch, 'boot:duo', ['duo', 'phone']),
        shoot(tests, scratch, 'hold:duo', ['duo', 'phone']),
        shoot(tests, scratch, 'turn:phone', ['phone', 'ipad-mini']),
        shoot(tests, scratch, 'picture:ipad-13:5', ['ipad-13', 'ipad-mini']),
        shoot(tests, scratch, '', ['duo', 'phone'], { FC_SET_STARTED: late }),
      ])

      assert.match(boot.said, /duo: STUCK: 'boot' passed its limit of 5 s/)
      assert.match(readFileSync(join(boot.out, 'duo-boot.log'), 'utf8'), /Waiting on Data Migration/)
      assert.deepEqual([boot.taken('duo'), boot.taken('phone')], [0, 20], boot.said)

      // iPhone Duo that isn't turned has its pictures in the pose each display has unturned.
      assert.match(hold.said, /duo: 'hold .*' failed \(no answer\)/)
      assert.deepEqual([hold.status, hold.taken('duo'), hold.taken('phone')], [1, 20, 20], hold.said)
      assert.match(hold.said, /duo: 20 of 40 pictures; missing: needs\/folded-side\/dark /)

      // A turn that hangs costs each screen its own, and no other one's.
      assert.equal(turn.said.match(/phone: STUCK: 'turn to .*' passed its limit of 5 s/g)?.length, 5, turn.said)
      assert.deepEqual([turn.taken('phone'), turn.taken('ipad-mini')], [10, 20], turn.said)

      assert.match(picture.said, /ipad-13: STUCK: 'picture ipad-13-upright-nothing-light' passed its limit of 5 s/)
      assert.ok(picture.taken('ipad-13') >= 10, picture.said)
      assert.equal(picture.taken('ipad-mini'), 20, picture.said)

      for (const [{ status, said, out }, size] of [[boot, 'duo'], [turn, 'phone'], [picture, 'ipad-13']]) {
        assert.equal(status, 1, said)
        assert.match(said, new RegExp(`${size}: +Simulator: Booted`), said)
        assert.match(readFileSync(join(out, `stuck-${size}-1.txt`), 'utf8'), /passed its limit[\s\S]*Simulator: Booted\nrunning on it: .*dev\.farcooler\.spike\.test\nits screen: stuck-.*\.png\nthe Mac: load/)
        assert.ok(existsSync(join(out, `stuck-${size}-1.png`)))
      }

      // A size whose time was used up is said, and the next one has its own.
      assert.equal(out.status, 1)
      assert.match(out.said, /duo: NOT TAKEN: its time was up/)
      assert.equal(out.taken('phone'), 20, out.said)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
}

test('an app that takes the Mac\'s memory is ended and named, and the run goes on (ov-2285)', async () => {
  assert.deepEqual(biggest(' PID RSS COMM\n 12 300000 /x/App.app/App\n 13 512000 /y/Frame-Runner.app/Frame-Runner\n 14 9000000 /z/Other.app/Other\n', 'App.app'), { who: 'the UI test', pid: 13, mb: 500 })
  assert.equal(biggest(' PID RSS COMM\n 14 9000000 /z/MyApp.app/MyApp\n', 'App.app'), undefined)
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-big-')), big = spawn('sleep', ['100'])
  try {
    const tests = join(scratch, 'tests'), bin = join(scratch, 'bin')
    standIn(tests)
    mkdirSync(bin)
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\nkill -0 ${big.pid} 2>/dev/null && echo ' ${big.pid} 3072000 /x/App.app/App'\necho ' 1 100 /sbin/launchd'\n`, { mode: 0o755 })
    const ended = new Promise(done => big.on('exit', (_, signal) => done(signal)))
    const ran = await shoot(tests, scratch, 'picture:phone:5', ['phone'], { PATH: `${bin}:${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_LIMITS: 'picture=8', GITHUB_ACTIONS: 'true' })
    assert.equal(await ended, 'SIGKILL')
    assert.equal(ran.status, 1)
    assert.match(ran.said, /phone: TOO BIG: in '.*' the app had 3000 MB of memory, and was ended/)
    assert.equal(ran.said.match(/^::error::phone: TOO BIG: /gm)?.length, 1, ran.said)
    assert.match(ran.said, /phone: pictures-1: the app had 3000 MB of memory at most/)
    assert.ok(ran.taken('phone') > 0, ran.said)
  } finally {
    big.kill()
    rmSync(scratch, { recursive: true, force: true })
  }
})

const freePort = () => new Promise(done => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)) }) })

test('an iPad that hangs leaves the last picture of its screen, and one that takes the Mac\'s memory is ended by its processes (ov-2310)', async () => {
  const listed = ' 1 0 /sbin/launchd\n 20 1 launchd_sim /Users/r/Library/Developer/CoreSimulator/Devices/ipad-13/data/var/run/launchd_bootstrap.plist\n 21 20 /x/SpringBoard\n 22 21 /x/its own\n 30 1 launchd_sim /Users/r/Devices/phone/data/x.plist\n 31 30 /x/SpringBoard\n 40 1 grep launchd_sim /Devices/ipad-13/\n'
  assert.deepEqual(processesOf(listed, 'ipad-13'), [20, 21, 22])
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-seen-'))
  const [sim, child] = [spawn('sleep', ['100']), spawn('sleep', ['100'])]
  try {
    const tests = join(scratch, 'tests'), bin = join(scratch, 'bin')
    standIn(tests)
    mkdirSync(bin)
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\ncase $2 in\npid,ppid,command) echo ' ${sim.pid} 1 launchd_sim /Devices/ipad-13/data/a.plist'; echo ' ${child.pid} ${sim.pid} /x/SpringBoard' ;;\nrss,comm) echo ' 3072000 /x/App.app/App' ;;\nesac\n`, { mode: 0o755 })
    const PATH = `${bin}:${join(app, 'test/frame-check/bin')}:${process.env.PATH}`
    const signals = Promise.all([sim, child].map(each => new Promise(done => each.on('exit', (_, signal) => done(signal)))))
    const walk = (name, port, env) => new Promise(done => {
      const out = join(scratch, name)
      const child = spawn(join(app, 'scripts/ios-shell-shots.sh'), ['split', 'App.app', tests, out, 'ipad-13'], {
        env: { ...process.env, PATH, FC_SAID: join(scratch, 'said.json'), FC_POSES: scratch, FC_BARS: 'boot', FC_SEEN: '0.2', FC_LOCAL_PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'inherit'],
      })
      let said = ''
      child.stdout.on('data', data => { said += data })
      child.on('close', status => done({ status, said, out }))
    })
    // `launch` is the limit of the wait for the app to draw too.
    const [opened, hung, cut, spent] = await Promise.all([
      walk('opened', await freePort(), { FC_LIMITS: 'launch=1', FC_KEEP: 'sound' }),
      walk('hung', await freePort(), { FC_LIMITS: 'boot=3', FC_HANG: 'boot:ipad-13', FC_KEEP: '1' }),
      walk('cut', await freePort(), { FC_LIMITS: 'boot=3', FC_HANG: 'boot:ipad-13', FC_KEEP: 'sound' }),
      shoot(tests, scratch, 'picture:ipad-13:3', ['ipad-13'], { PATH, FC_SEEN: '5', FC_CLOCK: '20', FC_PRESSURE: '4', FC_LIMITS: Object.keys(LIMITS).map(name => `${name}=900`).join() }),
    ])
    assert.equal(opened.status, 0, opened.said)
    assert.ok(existsSync(join(opened.out, 'split-ipad-13-boot.png')))
    assert.match(readFileSync(join(opened.out, 'split.md'), 'utf8'), /its picture is split-ipad-13-boot\.png/)

    assert.equal(hung.status, 1, hung.said)
    assert.match(hung.said, /ipad-13: STUCK: 'boot' passed its limit of 3 s/)
    assert.ok(existsSync(join(hung.out, 'seen-ipad-13.png')))
    assert.match(readFileSync(join(hung.out, 'stuck-ipad-13-1.txt'), 'utf8'), /^seen \d+ s before, in 'boot': seen-ipad-13\.png$/m)
    assert.match(readFileSync(join(hung.out, 'seen-ipad-13.tsv'), 'utf8'), /\tboot\t1\.00\t\d+\t1\tApp 3000 MB\n/)
    assert.match(hung.said, /ipad-13: in 'boot', load 1\.00, \d+ MB to be had, memory pressure 1; App 3000 MB/)

    // `sound` leaves the next walk a Simulator that did all it was asked, and none that hung. Shutting it down has this log.
    const shut = ({ out }) => existsSync(join(out, 'ipad-13-stop.log'))
    assert.deepEqual([opened, hung, cut].map(shut), [false, false, true])

    assert.deepEqual(await signals, ['SIGKILL', 'SIGKILL'], spent.said)
    assert.equal(spent.status, 1)
    assert.match(spent.said, /ipad-13: the Simulator was ended by its 2 processes\n/)
    assert.match(spent.said, /ipad-13: STUCK: '.*' left the Mac with no memory, or no answer, for 60 s, and the Simulator was ended/)
  } finally {
    for (const each of [sim, child]) each.kill()
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('a CI Mac says what is busy and stops what no walk needs, and a walk stuck while it is over its load starts again (ov-2349)', async () => {
  assert.equal(busiest('  %CPU COMM\n 40.5 /usr/libexec/mds_stores\n 30.0 /a/diagnosticd\n 30.0 /b/diagnosticd\n 0.0 /sbin/launchd\n 12 300000 /x/App\n'), 'diagnosticd 60%, mds_stores 41%')
  for (const kept of ['apsd', 'assetsd', 'assistantd', 'gamed', 'liveactivitiesd', 'mobileassetd', 'sharingd']) assert.ok(!UNNEEDED.includes(`com.apple.${kept}`), kept)
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-hush-'))
  try {
    const tests = join(scratch, 'tests')
    standIn(tests)
    const walk = async (name, load, env) => {
      const out = join(scratch, name), file = part => join(scratch, `${name}-${part}`)
      writeFileSync(file('mac'), `${load} 4000\n`)
      writeFileSync(file('hangs'), '')
      writeFileSync(file('services'), env.FC_LOADED ?? 'com.apple.searchd\ncom.apple.chronod\ncom.apple.apsd\n')
      if (env.FC_OFF) writeFileSync(file('services.off'), env.FC_OFF)
      const port = await freePort()
      return new Promise(done => {
        const child = spawn(join(app, 'scripts/ios-shell-shots.sh'), ['split', 'App.app', tests, out, 'duo'], {
          env: { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_POSES: scratch, FC_BARS: 'app', FC_LOCAL_PORT: String(port), FC_MAC: file('mac'), FC_WALK_HANGS: file('hangs'), FC_SERVICES: file('services'), FC_LIMITS: 'start=2,settle=2', FC_SEEN: '', CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: '', ...env },
          stdio: ['ignore', 'pipe', 'inherit'],
        })
        let said = ''
        child.stdout.on('data', data => { said += data })
        child.on('close', status => done({ status, said, out, asked: existsSync(file('services.asked')) ? readFileSync(file('services.asked'), 'utf8').trim().split('\n').sort() : [] }))
      })
    }
    const [busy, idle, dev, kept, unlisted, slow] = await Promise.all([
      walk('busy', '600.00', { FC_REFUSES: 'com.apple.chronod' }),
      walk('idle', '2.00', {}),
      walk('dev', '2.00', { CI: '', GITHUB_ACTIONS: '', FC_WALK_HANGS: '' }),
      walk('kept', '2.00', { FC_WALK_HANGS: '', FC_LOADED: 'com.apple.apsd\n', FC_OFF: 'com.apple.searchd\ncom.apple.chronod\n' }),
      walk('unlisted', '2.00', { FC_WALK_HANGS: '', FC_UNLISTABLE: '1' }),
      walk('slow', '2.00', { FC_WALK_HANGS: '', FC_SLOW: 'com.apple.chronod', FC_LIMITS: 'start=2,settle=2,hush=3' }),
    ])

    // What is off from before, what couldn't be listed and what there was no time for are not taken for absent or refused.
    assert.match(kept.said, /duo: 0 services stopped; refused: none; off already: searchd chronod; not there: searchtoold /)
    assert.deepEqual([kept.status, kept.asked], [0, []], kept.said)
    assert.match(unlisted.said, /duo: no service stopped: the Simulator's services weren't listed \(exit 1\)/)
    assert.deepEqual([unlisted.status, unlisted.asked], [0, []], unlisted.said)
    assert.match(slow.said, /duo: 1 services stopped; refused: none; not done in 3 s: chronod; not there: /)
    assert.equal(slow.status, 0, slow.said)

    assert.deepEqual(busy.asked, ['bootout system/com.apple.chronod', 'bootout system/com.apple.searchd', 'disable system/com.apple.chronod', 'disable system/com.apple.searchd'])
    assert.match(busy.said, /duo: 1 services stopped; refused: chronod; not there: searchtoold spotlightknowledged /)
    assert.match(busy.said, /^::notice::duo: after the boot: load 600\.0 .*; busiest: /m)
    assert.match(busy.said, /^::warning::duo: the Mac is STILL BUSY after .*; busiest: /m)

    // On a busy Mac the stuck walk is not yet a failure: it waits and starts again, on the Simulator it booted.
    assert.equal(busy.status, 0, busy.said)
    assert.match(busy.said, /duo: the Mac is busy: 'start' passed its limit of 2 s; trying once more/)
    assert.doesNotMatch(busy.said, /STUCK|::error::/)
    assert.equal(busy.said.match(/duo: boot begins/g).length, 1)
    assert.equal(busy.said.match(/duo: split-app|duo: start begins/g).length, 2, busy.said)
    assert.ok(existsSync(join(busy.out, 'duo-split-app-busy.log')))

    // On an idle one it is.
    assert.equal(idle.status, 1, idle.said)
    assert.match(idle.said, /^::error::duo: STUCK: 'start' passed its limit of 2 s/m)
    assert.equal(idle.said.match(/duo: start begins/g).length, 1)

    assert.equal(dev.status, 0, dev.said)
    assert.deepEqual(dev.asked, [])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('a Simulator that has to be made is, inside its own limit, and leaves no file name that the upload refuses (ov-2137)', async () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-made-'))
  try {
    const tests = join(scratch, 'tests')
    standIn(tests)
    // Each kind of file is in the folder: the pictures and logs of a size, and the state of one that hung.
    const [made, hung] = await Promise.all([
      shoot(tests, scratch, '', ['duo'], { FC_UNLISTED: '1', FC_LIMITS: '' }),
      shoot(tests, scratch, 'boot:duo', ['duo'], { FC_UNLISTED: '1' }),
    ])
    assert.deepEqual([made.status, made.taken('duo')], [0, 40], made.said)
    const steps = readFileSync(join(made.out, 'steps.tsv'), 'utf8').split('\n').map(line => line.split('\t'))
    assert.deepEqual(steps.filter(([, name]) => name === 'find or make one').map(([size, , , limit]) => [size, Number(limit)]), [['duo', LIMITS.find]], made.said)
    assert.match(hung.said, /duo: STUCK: 'boot' passed/)
    // actions/upload-artifact fails the whole upload for one of these.
    for (const { out } of [made, hung]) assert.deepEqual(readdirSync(out, { recursive: true }).filter(name => /[":<>|*?\r\n]/.test(name)), [])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

/// A Mac this slow, on a clock 30 times as fast: 30 s for xcodebuild to begin and 8 s a launch are assumed, not measured.
const SLOW = 30
const slowly = (tests, scratch, boot, sizes, env) => shoot(tests, scratch, '', sizes, {
  FC_CLOCK: String(SLOW), FC_BOOT_SECONDS: String(boot / SLOW), FC_START_SECONDS: String(30 / SLOW), FC_LAUNCH_SECONDS: String(8 / SLOW),
  // Not tried here, and a busy computer's half second is 15 s of them. The sizes' times are as they are.
  // But the wait for a usable Mac has its own, and those it leaves time for.
  FC_LIMITS: Object.keys(LIMITS).filter(name => !['settle', 'install', 'state'].includes(name)).map(name => `${name}=900`).join(),
  ...env,
})

test('the app is installed when the Mac is usable, or when that wait has had its time, and a failed install is tried once more (ov-2139)', async () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-busy-'))
  try {
    const tests = join(scratch, 'tests')
    standIn(tests)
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
    const steps = ({ out }) => readFileSync(join(out, 'steps.tsv'), 'utf8').split('\n').map(line => line.split('\t')[1]).filter(name => ['boot', 'settle', 'install', 'start'].includes(name))
    const once = ['boot', 'settle', 'install', 'start']

    // Load and memory are each waited for, alone too.
    assert.deepEqual([settles.status, settles.taken('duo')], [0, 40], settles.said)
    assert.match(settles.said, /duo: waiting up to \d+ s for load at \d+ or less and 500 MB of memory: load 9364\.2 168\.4 73\.6 on \d+ cores, 91 MB of memory to be had/)
    assert.match(settles.said, /duo: the Mac is usable after \d+ s: load 2\.0 .* 4000 MB/)
    assert.equal(readFileSync(join(scratch, 'settles'), 'utf8'), '2.00 4000\n', 'it looked until the Mac was usable')
    assert.deepEqual(steps(settles), once)

    // One that is never usable is tried all the same.
    assert.deepEqual([busy.status, busy.taken('duo')], [0, 40], busy.said)
    assert.match(busy.said, /duo: the Mac is STILL BUSY after \d+ s of 2, going on: load 9364\.2 .*, not load at \d+ or less and 500 MB of memory/)
    assert.deepEqual(steps(busy), once)

    assert.equal(hangs.status, 1, hangs.said)
    assert.deepEqual(hangs.said.match(/duo: (STUCK|the Mac is busy): 'install' passed its limit of 2 s.*/g), ["duo: the Mac is busy: 'install' passed its limit of 2 s; trying once more", "duo: STUCK: 'install' passed its limit of 2 s"], hangs.said)
    assert.equal(hangs.said.match(/duo: the Mac is STILL BUSY/g).length, 2, 'it waits again before the second')
    assert.match(readFileSync(join(hangs.out, 'stuck-duo-2.txt'), 'utf8'), /the Mac: load 9364\.2 .* 91 MB/)
    assert.deepEqual([hangs.taken('duo'), hangs.taken('phone')], [0, 20], hangs.said)

    // The size hasn't failed when the second goes well.
    assert.deepEqual([fails.status, fails.taken('duo')], [0, 40], fails.said)
    assert.match(fails.said, /duo: install failed \(1\): Failed to install; trying once more/)

    assert.deepEqual([slowest.status, slowest.taken('duo')], [0, 40], slowest.said)
    assert.match(slowest.said, /duo: the Mac is STILL BUSY after/)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('a boot as slow as its limit allows still gets iPhone Duo its 40 pictures, and a size out of time is not called stuck (ov-2137)', async () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-slow-'))
  try {
    const tests = join(scratch, 'tests')
    standIn(tests)
    const [slow, late] = await Promise.all([
      slowly(tests, scratch, LIMITS.boot, ['duo']),
      // Duo has 8 s left, and its fifth picture never comes.
      shoot(tests, scratch, 'picture:duo:5', ['duo', 'phone'], { FC_LIMITS: '', FC_SET_STARTED: String(Date.now() / 1000 - DONE_BY.duo + CLOSING + 8) }),
    ])
    assert.deepEqual([slow.status, slow.taken('duo')], [0, 40], slow.said)

    assert.equal(late.status, 1, late.said)
    assert.match(late.said, /duo: OUT OF TIME: \d+ s into 'picture duo-open-side-needs-light', whose own limit is 30 s/)
    assert.match(late.said, /duo: NOT TAKEN: its time was up before 34 of its pictures/)
    assert.doesNotMatch(late.said, /STUCK|pictures-2/)
    assert.deepEqual(readdirSync(late.out).filter(name => /^(stuck|out-of-time)-.*\.txt$/.test(name)), ['out-of-time-duo-1.txt'])
    assert.deepEqual([late.taken('duo'), late.taken('phone')], [4, 20], late.said)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

/// native.yml's steps, in order: each one's lines, its `if` and what it runs.
const workflow = readFileSync(join(app, '../../.github/workflows/native.yml'), 'utf8')
const jobs = [...workflow.slice(workflow.indexOf('\njobs:\n')).matchAll(/^  ([\w-]+):\n((?: {4}.*\n|\n| {2}#.*\n)*)/gm)].map(([, name, body]) => {
  const [head, ...steps] = body.split(/^      - /m)
  return { name, head, steps: steps.map(text => ({
    text,
    if: /^(?: {8})?if: (.*)$/m.exec(text)?.[1] ?? '',
    run: /^(?: {8})?run: \|\n((?: {10}.*\n|\n)*)/m.exec(text)?.[1].replace(/^ {10}/gm, '') ?? /^(?: {8})?run: (.*)$/m.exec(text)?.[1],
    uses: /^(?: {8})?uses: ([^@\n]*)/m.exec(text)?.[1],
    path: /^ {10}path: (.*)$/m.exec(text)?.[1], artifact: /^ {10}name: (.*)$/m.exec(text)?.[1],
  })) }
})
const job = name => jobs.find(each => each.name === name)

test('the picture run is planned inside its job, and an upload has what was taken whatever fails', () => {
  const { head, steps } = job('ios-frame'), minutes = text => Number(/timeout-minutes: (\d+)/.exec(text)?.[1])
  assert.deepEqual(Object.keys(DONE_BY), SIZES)
  assert.ok(Math.max(...Object.values(DONE_BY)) <= SET_SECONDS)
  const take = steps.find(({ run }) => run), upload = steps.at(-1)
  assert.deepEqual(steps.filter(({ run }) => run).length, 1, 'one step takes them all')
  assert.deepEqual([upload.uses, upload.if], ['actions/upload-artifact', 'always()'])
  // A step's own limit is for when the script can't hold its time, so it comes after.
  assert.ok(minutes(take.text) * 60 > DONE_BY.duo && minutes(take.text) * 60 <= DONE_BY.duo + 180)
  assert.ok(steps.reduce((sum, { text }) => sum + (minutes(text) || 2), 0) <= minutes(head))
  // The slowest boot and two installs at their limit leave the pictures their time, and the Mac 2 minutes to settle.
  assert.ok(DONE_BY.duo - CLOSING - (2 * LIMITS.find + LIMITS.boot + 2 * LIMITS.install + LIMITS.state + 5) - PICTURES_SECONDS >= 120)
  // A boot like run 51572124906's has the whole wait, before each install.
  assert.ok(DONE_BY.duo - CLOSING - (10 + 103 + 2 * LIMITS.settle + 2 * LIMITS.install + LIMITS.state + 5) >= PICTURES_SECONDS)
  // The app is packed before anything that may fail is asked of it.
  const packing = job('ios-simulator').steps, at = packing.findIndex(({ text }) => text.startsWith('id: packed') || /^ {8}id: packed$/m.test(text))
  assert.ok(at > 0 && packing[at - 2].text.startsWith('name: Build for the Simulator'), 'right after the build')
})

/// Every step that only a picture run has, in any job, as the workflow words it (ov-2230): each run here, with the
/// artifacts copied. One that this can't run is a failure, so that a new one is thought of.
for (const [kind, skip] of [['a stand-in for the UI test', false], ['the UI test itself', !swiftc && 'FC_SWIFTC names no Swift compiler']]) {
  test(`the steps of a picture run take all 40 pictures of iPhone Duo, and what is missing costs no other, on ${kind}`, { skip }, async () => {
    const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-run-'))
    try {
      writeFileSync(join(scratch, 'said.json'), JSON.stringify(said))
      const built = join(scratch, 'built')
      if (swiftc && !skip && kind === 'the UI test itself') execFileSync(join(app, 'scripts/ios-shell-shots.sh'), ['build', built], { env: { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}` }, stdio: ['ignore', 'ignore', 'inherit'] })
      else standIn(built)

      const gated = jobs.flatMap(({ name, head, steps }) => steps.filter(step => /shell_shots/.test(head) || /shell_shots/.test(step.if)).map(step => ({ ...step, job: name })))
      assert.equal(gated.filter(({ run }) => run).length, 2)
      const go = async (name, env, change = () => {}) => {
        const artifacts = join(scratch, name, 'artifacts'), poses = join(scratch, name, 'poses')
        mkdirSync(poses, { recursive: true })
        let log = ''
        const codes = []
        for (const step of gated) {
          const temp = join(scratch, name, step.job)
          if (!existsSync(temp)) {
            mkdirSync(join(temp, 'made.app'), { recursive: true })
            if (step.job === 'ios-simulator') {
              cpSync(built, join(temp, 'frame-tests'), { recursive: true })
              change(join(temp, 'frame-tests/Build/Products'))
            }
          }
          const path = step.path?.replace('${{ runner.temp }}', temp)
          if (step.run) {
            const code = await new Promise(done => {
              const child = spawn('bash', ['-e', '-c', step.run], { cwd: app, stdio: ['ignore', 'pipe', 'pipe'], env: {
                ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, RUNNER_TEMP: temp, APP: join(temp, 'made.app'),
                FC_SAID: join(scratch, 'said.json'), FC_POSES: poses, FC_TURN_SECONDS: '0.2', FC_LIMITS: 'picture=5', ...env,
              } })
              for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log += data })
              child.on('close', done)
            })
            codes.push(code)
          } else if (step.uses === 'actions/upload-artifact') {
            assert.ok(existsSync(path), `${step.artifact}: nothing at ${path}: ${log}`)
            cpSync(path, join(artifacts, step.artifact, path.endsWith('.gz') ? path.split('/').at(-1) : ''), { recursive: true })
          } else if (step.uses === 'actions/download-artifact') cpSync(join(artifacts, step.artifact), path, { recursive: true })
          else assert.ok(['actions/checkout', 'actions/setup-node'].includes(step.uses), `a step that no test runs: ${step.text}`)
        }
        return { codes, log, taken: () => taken(join(artifacts, 'shell-shots'), 'duo'), out: join(artifacts, 'shell-shots') }
      }
      const [all, unfolding, hung, setin, ragged] = await Promise.all([
        go('all', {}),
        // The helper that folds it didn't build: the inner display, unturned, is what there is.
        go('unfolding', {}, products => rmSync(join(products, 'duo-pose'))),
        // Its 30th picture never comes: another test goes on after it, with fewer than 30 to take.
        go('hung', { FC_HANG: 'picture:duo:30' }),
        // The Board's list given the system's width at its far side (ov-2284). Only the real UI test measures.
        go('setin', { FC_PANE: 'setin' }),
        // The Board's title off the edge of its search field and rows (ov-2343). Only the real UI test measures.
        go('ragged', { FC_PANE: 'ragged' }),
      ])
      assert.deepEqual([all.codes, all.taken()], [[0, 0], 40], all.log)
      assert.equal(all.taken(), SCREENS.length * 2 * 2 * 2)
      assert.match(all.log, /duo: 40 of 40 pictures/)
      assert.deepEqual([unfolding.codes, unfolding.taken()], [[0, 1], 10], unfolding.log)
      assert.match(unfolding.log, /duo: 10 of 40 pictures; missing: needs\/folded-upright\/light /)
      assert.deepEqual([hung.codes, hung.taken()], [[0, 1], 39], hung.log)
      assert.match(hung.log, /duo: STUCK: 'picture duo-open-side-board-dark' passed its limit of 5 s/)
      if (kind === 'the UI test itself') {
        assert.deepEqual([setin.codes, setin.taken()], [[0, 1], 40], setin.log)
        for (const when of ['open-side', 'back from another tab', 'partly folded', 'folded and opened']) {
          assert.match(setin.log, new RegExp(`${when}: the search field ends 100 pt short`), when)
          assert.match(setin.log, new RegExp(`${when}: the scroll bar ends 87 pt short`), when)
        }
        assert.deepEqual([ragged.codes, ragged.taken()], [[0, 1], 40], ragged.log)
        assert.match(ragged.log, /open-side: the title starts at 20\.0, the search field at 16\.0 and the rows at 16\.0/)
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
}

test('turning the device: a pane that keeps its place passes, and one that doesn\'t fails', { skip: !swiftc && 'FC_SWIFTC names no Swift compiler' }, t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-frame-'))
  try {
    const script = join(app, 'scripts/ios-shell-shots.sh'), tests = join(scratch, 'tests')
    writeFileSync(join(scratch, 'said.json'), JSON.stringify(said))
    const env = { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_SAID: join(scratch, 'said.json'), FC_TURN_SECONDS: '0.1', FC_POSES: scratch }
    execFileSync(script, ['build', tests], { env, stdio: ['ignore', 'ignore', 'inherit'] })

    const run = fault => {
      const out = join(scratch, fault)
      // The pictures are first, so a failed check loses none. What is wrong with a pane's place is nothing to them, so once.
      if (fault === 'none') {
        const pictures = spawnSync(script, ['shoot', 'App.app', tests, out], { env: { ...env, FC_PANE: fault }, encoding: 'utf8' })
        assert.equal(pictures.status, 0, pictures.stdout + pictures.stderr)
      }
      const { status, stdout, stderr } = spawnSync(script, ['turn', 'App.app', tests, out], { env: { ...env, FC_PANE: fault }, encoding: 'utf8' })
      if (fault === 'none') for (const size of SIZES) assert.equal(taken(out, size), shotsOf(size).length, stdout + stderr)
      const parts = fault === 'none' ? ['pictures-1', 'turning'] : ['turning']
      assert.deepEqual(readdirSync(out).filter(name => /-(pictures-\d|turning)\.log$/.test(name)).sort(), SIZES.flatMap(size => parts.map(part => `${size}-${part}.log`)).sort())
      return { status, log: size => readFileSync(join(out, `${size}-turning.log`), 'utf8') }
    }

    // A Duo that can't be turned: a picture of each screen as it is, and the turning checks fail and say why.
    {
      const out = join(scratch, 'stuck')
      const [{ status, stdout }, turned] = ['shoot', 'turn'].map(mode => spawnSync(script, [mode, 'App.app', tests, out, 'duo'], { env: { ...env, FC_PANE: 'none', FC_STUCK: '1' }, encoding: 'utf8' }))
      assert.deepEqual([status, turned.status], [1, 1], stdout + turned.stdout)
      assert.match(stdout, /duo: 20 of 40 pictures; missing: /)
      assert.equal(taken(out, 'duo'), 20)
      assert.match(readFileSync(join(out, 'duo-turning.log'), 'utf8'), /error: .*the app did not turn/)
    }

    // A turn the Simulator takes late, after the pose was found: no file says upright of a view on its side (ov-2234).
    {
      const out = join(scratch, 'late')
      const { status, stdout } = spawnSync(script, ['shoot', 'App.app', tests, out, 'phone'], { env: { ...env, FC_PANE: 'late' }, encoding: 'utf8' })
      assert.equal(status, 0, stdout)
      assert.equal(taken(out, 'phone'), shotsOf('phone').length)
    }

    // Turning is run by scripts/ios-shoot.mjs, which ends the app when the test asks (ov-2330).
    {
      const out = join(scratch, 'lingers'), running = join(scratch, 'lingers.running')
      const { status, stdout } = spawnSync(script, ['turn', 'App.app', tests, out, 'phone'], { env: { ...env, FC_PANE: 'lingers', FC_RUNNING: running }, encoding: 'utf8' })
      assert.equal(status, 0, stdout)
      assert.match(readFileSync(`${running}.asked`, 'utf8'), /^phone dev\.farcooler\.spike\.test$/m)
    }

    // A `simctl terminate` that hangs is given up on and asked again, inside the steps' limits; one that hangs twice
    // is the Simulator's fault, by name. A short `quit`, whose give-up and the wait after it are longer together.
    for (const [fault, wanted, words] of [
      ['hangs', 0, /testTheBoxGrows\]' passed/],
      ['wedged', 1, /error: the Simulator was at fault: it did not end dev\.farcooler\.spike\.test, asked twice/],
    ]) {
      const out = join(scratch, fault), running = join(scratch, `${fault}.running`)
      const { status, stdout } = spawnSync(script, ['turn', 'App.app', tests, out, 'phone'], { env: { ...env, FC_PANE: fault, FC_RUNNING: running, FC_LIMITS: 'quit=6' }, encoding: 'utf8' })
      assert.doesNotMatch(stdout, /STUCK/)
      assert.equal(status, wanted, stdout)
      assert.match(stdout, /phone: 'quit' failed \(no answer\)/)
      assert.match(['turning', 'growing'].map(part => readFileSync(join(out, `phone-${part}.log`), 'utf8')).join(''), words, stdout)
    }

    const kept = run('none')
    for (const size of SIZES) {
      const log = kept.log(size)
      assert.match(log, /testTurningKeepsThePlace\]' passed[\s\S]*testTurningKeepsWhatIsTyped\]' passed/, log)
      const grew = readFileSync(join(scratch, 'none', `${size}-growing.log`), 'utf8')
      assert.match(grew, /testTheBoxGrows\]' passed/, grew)
      assert.equal(grew.match(/^the box grows, (pane|ticket), /gm).length, size === 'duo' ? 8 : 4, grew)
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
