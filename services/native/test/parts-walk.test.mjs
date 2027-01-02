// The native parts' check (ov-2088): the counts a list keeps of its rows
// (src/test-setup/rows-board.ts), and Android's walk (scripts/parts-walk.mjs)
// against a stand-in phone and the real local test setup. The walk passes parts
// that work and fails each that doesn't, saying why. Whether the app's do is
// native.yml's run.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, test } from 'node:test'

import { crashOf, FRAMES_SAY, lostBy, MOST_ROWS, paneOf, rowProblems, samePlace, slideProblems, stripAt, UNREAD } from '../scripts/parts-walk.mjs'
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

test('what is said of a file that couldn\'t be read is the core\'s', () => {
  const core = readFileSync(join(app, '../../crates/client/src/glacier_thread.rs'), 'utf8')
  for (const said of [UNREAD, /found\("(That file[^"]*)"\)/.exec(readFileSync(join(app, 'scripts/ios-frame/FrameTests.swift'), 'utf8'))[1]]) assert.ok(core.includes(`"unreadable": "${said}"`), said)
})

test('a crash is the app\'s own, the last one, in Java or below it', () => {
  const java = (pkg, why) => `FATAL EXCEPTION: main\nProcess: ${pkg}, PID: 1\n${why}\n\tat a.B.c(B.kt:1)\n`
  assert.equal(crashOf(java('a.b', 'E: old') + java('a.b', 'E: new') + java('a.b.c', 'E: another app\'s'), 'a.b'), 'E: new at a.B.c(B.kt:1)')
  assert.equal(crashOf('*** *** ***\npid: 1, tid: 1, name: x  >>> a.b <<<\nsignal 11 (SIGSEGV), code 1\nAbort message: \'gone\'\n', 'a.b'), "signal 11 (SIGSEGV), code 1, Abort message: 'gone'")
  assert.equal(crashOf('', 'a.b'), null)
})

test('a line one pixel off is rounding, and two, or other lines, are not', () => {
  const seen = spots => ({ spots, lines: spots.map(({ text, box }) => `${text} @ ${box}`) })
  // Native run 52040564164's phone (ov-2192): the header stays, and so does the top of the lowest line.
  const was = seen([
    { text: 'Orchestrator', box: [42, 101, 341, 172] }, { text: 'What landed overnight?', box: [559, 1895, 996, 1923] },
    { text: 'Nothing new', box: [42, 1734, 1038, 1860] }, { text: 'Anything else?', box: [726, 1608, 996, 1671] },
  ])
  const now = seen([
    { text: 'Orchestrator', box: [42, 101, 341, 172] }, { text: 'What landed overnight?', box: [559, 1895, 996, 1924] },
    { text: 'Nothing new', box: [42, 1735, 1038, 1861] }, { text: 'Anything else?', box: [726, 1609, 996, 1672] },
  ])
  assert.equal(samePlace(was, now), true)
  const moved = (by, side, only) => seen(was.spots.map(({ text, box }, i) => ({ text, box: box.map((edge, s) => (only ?? i) === i && (side ?? s) === s ? edge + by : edge) })))
  for (const side of [0, 1, 2, 3]) {
    for (const by of [1, -1]) assert.equal(samePlace(was, moved(by, side, 2)), true, `edge ${side} by ${by}`)
    for (const by of [2, -2]) assert.equal(samePlace(was, moved(by, side, 2)), false, `edge ${side} by ${by}`)
  }
  for (const by of [0, 1, -1]) assert.equal(samePlace(was, moved(by)), true, `all by ${by}`)
  for (const by of [2, -2, 7]) assert.equal(samePlace(was, moved(by)), false, `all by ${by}`)
  const [first, second, ...rest] = was.spots
  assert.equal(samePlace(was, seen([first, { ...second, text: 'What landed today?' }, ...rest])), false, 'a line that changed')
  assert.equal(samePlace(was, seen([first, ...rest])), false, 'a line that is gone')
  assert.equal(samePlace(was, seen([...was.spots, { text: 'made 1', box: [0, 0, 80, 33] }])), false, 'a line that is new')
})

test('what adb can\'t reach is the emulator\'s, and nothing else is (ov-2327)', () => {
  // As run 53095801718 had it.
  assert.equal(lostBy({ status: 1, stderr: "adb: device 'emulator-5560' not found\n" }), "device 'emulator-5560' not found")
  assert.equal(lostBy({ status: 1, stderr: 'error: closed\n' }), 'closed')
  assert.equal(lostBy({ code: 'ETIMEDOUT', path: 'adb', spawnargs: ['shell', 'input tap 1 2'] }), 'no answer to "adb shell input tap 1 2" in time')
  for (const error of [new Error("the strip: no such 'parts: tabs' in 120 s"), { status: 1, stderr: 'the app isn\'t responding: Android says so of dev.farcooler.spike.test\n' }, { status: 1, stderr: 'Error: Activity class not found\n' }]) assert.equal(lostBy(error), null)
})

const view = (id, text, [a, b, c, d], inside = '') => `<node text="${text}" resource-id="${id}" bounds="[${a},${b}][${c},${d}]" ${inside ? `>${inside}</node>` : '/>'}`

test('the page behind the chat is none of the chat\'s (ov-2327)', () => {
  const screen = (behind, over = '') => `<hierarchy>${view('work', '', [0, 0, 400, 900], view('', behind, [10, 10, 90, 40]))}${view('chat', '', [0, 0, 400, 900], view('', '', [0, 0, 400, 800], view('', 'a line', [5, 100, 90, 130])) + view('pane-box', 'Message', [5, 850, 300, 890]))}${over}</hierarchy>`
  const was = paneOf(screen('Needs you')), now = paneOf(screen('Board', view('', 'made 1', [0, 0, 80, 33])))
  assert.deepEqual(was.lines, ['a line @ 5,100,90,130'])
  assert.deepEqual(now.lines, was.lines)
})

test('a strip under the system\'s tab bar is not pressed (ov-2327)', () => {
  const screen = (strip, bar) => view('strip-chat', '', strip) + bar + view('', 'Board', [168, 80, 306, 180])
  const system = view('', 'Board', [362, 2190, 448, 2230])
  assert.deepEqual(stripAt(screen([42, 1900, 840, 2026], system), 'Board'), [441, 1963])
  assert.throws(() => stripAt(screen([42, 2253, 840, 2379], system), 'Board'), /behind the tab bar: it ends at 2379, and the bar's "Board" starts at 2190/)
  // Ours is beside it, as on a tablet.
  assert.deepEqual(stripAt(screen([210, 2340, 640, 2420], view('nav-Board', '', [0, 188, 160, 268], view('', 'Board', [39, 236, 103, 268]))), 'Board'), [425, 2380])
  assert.equal(stripAt(system, 'Board'), null)
})

test('a slide with no frame is none, and its missed frames judge nothing', () => {
  const ways = frames => ({ 'open by tap': [{ drawn: 0, frames: 9, missed: 40 }, { drawn: 0, frames, missed: 0 }] })
  assert.deepEqual(slideProblems(ways(4)), [])
  assert.deepEqual(slideProblems(ways(0)), ['open by tap: it was there at once, with no frame of its way'])
})

const bin = join(scratch, 'bin')
mkdirSync(bin)
writeFileSync(join(bin, 'adb'), `#!/bin/sh\nexec "${process.execPath}" --no-warnings "${join(app, 'test/stand-in-parts-phone.mjs')}" "$@"\n`)
chmodSync(join(bin, 'adb'), 0o755)
const freePort = () => new Promise(done => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)) }) })

async function walk(is, wait = '15') {
  const out = mkdtempSync(join(scratch, 'run-'))
  const LOCAL_PORT = String(await freePort())
  const server = spawn(process.execPath, ['local/server.mjs', '--port', LOCAL_PORT], { cwd: app, stdio: 'ignore' })
  try {
    // A minute: a busy computer takes more than ten seconds to start it.
    for (let n = 0; n < 600 && !await fetch(`http://127.0.0.1:${LOCAL_PORT}/log`).then(r => r.ok, () => false); n++) await new Promise(done => setTimeout(done, 100))
    const form = is.tablet ? 'tablet' : 'phone'
    const child = spawn(process.execPath, ['scripts/parts-walk.mjs', out, form], {
      cwd: app, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOCAL_PORT, PHONE_STATE: join(out, 'phone.json'), PHONE_IS: JSON.stringify(is), PARTS_WAIT: wait, PARTS_SETTLE: '0' },
    })
    let said = ''
    for (const from of [child.stdout, child.stderr]) from.on('data', d => { said += d })
    const code = await new Promise((done, fail) => { child.once('error', fail); child.once('close', done) })
    return { code, said, files: readdirSync(out), ...JSON.parse(readFileSync(join(out, `parts-${form}.json`), 'utf8')) }
  } finally { server.kill() }
}

describe('Android\'s walk', { concurrency: 3 }, () => {
  for (const [on, is] of [['a phone', {}], ['a tablet', { tablet: true }], ['a window of iPhone Duo\'s size', { tablet: true, duo: true }]]) {
    test(`passes parts that work, on ${on}`, async () => {
      const { code, said, results, failures } = await walk(is)
      assert.equal(code, 0, said)
      assert.deepEqual(failures, [])
      assert.deepEqual(Object.keys(results), ['tabs', 'paste', 'slide', 'slide-writing', 'rows-list', 'rows-native'])
      assert.equal(results['slide-writing']['open by drag'], '24 frames at 60, 1 missed, longest 33.4 ms')
      assert.equal(results.slide['open by tap'], '24 frames at 60, 1 missed, longest 33.4 ms')
      assert.ok(said.includes(FRAMES_SAY), said)
      assert.equal(results.tabs.made, 1)
      assert.deepEqual(results.paste, { tall: { 'one line': 40, 'an emoji': 40, '200 lines': 160 }, waits: 2 })
      assert.equal(results['rows-native'].jankyPercent, 2)
    })
  }
  for (const [fault, why] of [
    ['moved', /^tabs: back from the Board, the thread moved/], ['two', /^tabs: back from the Board, the thread moved/], ['forgot', /^tabs: back from the Board, the box says "Message the orchestrator"/], ['remade', /^tabs: on its side, the box says "Message the orchestrator"/],
    ['over', /^tabs: the chat is still over the Board/], ['stuck', /^tabs: the thread did not scroll/],
    ['roomless', /^paste: one line by the padding: Paste: not on the screen/], ['addressed', /^paste: a picture by the words: the box says "content:\/\/picture\.png"/],
    ['unsaid', /^paste: a picture that can't be read: nothing says so: not on the screen/], ['cut', /^paste: 200 lines by the words: all of it in the box, and Send: not on the screen/],
    ['many', /^rows-native: 600 rows at once, more than 120/], ['redraws', /^rows-native: one ticket's change drew 1 to 90 rows/],
  ]) {
    test(`fails one that is ${fault}`, async () => {
      const { code, said, failures } = await walk({ fault })
      assert.equal(code, 1, said)
      assert.equal(failures.length, 1, said)
      assert.match(failures[0], why)
      // A list whose tickets are changing gives uiautomator no screen, as on the emulator.
      const screen = why.source.startsWith('^rows-') ? 'not known: uiautomator had no screen to give: ERROR: could not get idle state\\.' : 'dev\\.farcooler\\.spike\\.test: .*'
      assert.match(failures[0], new RegExp(`\\n  on the screen, ${screen}\\n  in front, mCurrentFocus=.*\\n  picture, parts-phone-`))
    })
  }

  test('fails a conversation that is drawn as it slides (ov-2271)', async () => {
    const { failures, said } = await walk({ fault: 'jerks' })
    assert.equal(failures.length, 2, said)
    for (const failure of failures) assert.match(failure, /^slide(-writing)?: close by tap: 2 rows of the conversation drawn as it moved; open by tap: .*; close by drag: .*; open by drag: /)
  })

  test('fails a tap that has the chat there at once, with the phone\'s animations on (ov-2327)', async () => {
    const { failures, said } = await walk({ fault: 'instant' })
    assert.equal(failures.length, 2, said)
    for (const failure of failures) assert.match(failure, /^slide(-writing)?: close by tap: it was there at once, with no frame of its way; open by tap: it was/)
  })

  test('fails a strip that is behind the tab bar, and says so at once (ov-2327)', async () => {
    const { failures, said, lost } = await walk({ fault: 'low' })
    assert.deepEqual(failures.map(failure => failure.split(': it ends')[0]), ['tabs', 'slide', 'slide-writing'].map(name => `${name}: the strip is behind the tab bar`), said)
    assert.deepEqual(lost, [])
  })

  const GONE = "device 'emulator-5560' not found"
  test('tries once more what the emulator lost, and names it (ov-2327)', async () => {
    const { code, said, failures, lost } = await walk({ fault: 'gone' })
    assert.equal(code, 0, said)
    assert.deepEqual([failures, lost], [[], [`tabs: ${GONE}`]])
    assert.ok(said.includes(`lost to the emulator, tried once more: tabs: ${GONE}`), said)
  })
  test('fails what it lost twice, and says that it was the emulator', async () => {
    const { code, failures, results } = await walk({ fault: 'lost' })
    assert.equal(code, 1)
    assert.deepEqual(failures, [`tabs: lost to the emulator twice, which says nothing of the app: ${GONE}`])
    assert.ok(results.slide && results['rows-native'])
  })
  test('keeps what it found when the emulator goes at the very end', async () => {
    const { code, said, results, lost } = await walk({ fault: 'end' })
    assert.equal(code, 0, said)
    assert.deepEqual([Object.keys(results).length, lost], [6, [`the phone upright again: ${GONE}`]])
  })

  test('fails lists that take no swipe', async () => {
    const { failures, said } = await walk({ tablet: true, fault: 'still' })
    assert.equal(failures.length, 2, said)
    for (const failure of failures) assert.match(failure, /^rows-(list|native): scrolled only to ticket 20:/)
  })

  for (const fault of ['pixel', 'uneven']) {
    test(`passes a thread that comes back ${fault === 'pixel' ? 'one pixel off' : 'with one line one pixel off'}`, async () => {
      const { code, said } = await walk({ fault })
      assert.equal(code, 0, said)
    })
  }

  test('passes parts that work when adb is slow', async () => {
    const { code, said } = await walk({ fault: 'slow' })
    assert.equal(code, 0, said)
  })

  // The first run on an emulator (ov-2120): the walk waited two minutes for a pane, and said no more than that.
  test('says that the app stopped, and why, with what was on the screen', async () => {
    const { said, failures, files } = await walk({ fault: 'crashed' })
    assert.equal(failures.length, 1, said)
    assert.equal(failures[0], [
      'tabs: on its side, the chat: the app stopped; the app\'s crash: java.lang.IllegalStateException: [RNScreens] No selected tab present '
        + 'at com.swmansion.rnscreens.gamma.tabs.container.TabsContainer.getSelectedTab(TabsContainer.kt:105) at com.swmansion.rnscreens.gamma.tabs.container.TabsContainer.onMenuItemSelected(TabsContainer.kt:629)',
      '  on the screen, com.android.launcher3: Clock', '  in front, mCurrentFocus=Window{1 u0 com.android.launcher3/.Launcher}', '  picture, parts-phone-tabs-failed.png'].join('\n'))
    assert.ok(files.includes('parts-phone-tabs-failed.png') && files.includes('parts-phone-tabs-failed.xml'), files.join())
  })
  test('says what covers an app that still runs', async () => {
    const { said, failures } = await walk({ fault: 'covered' }, '2')
    assert.match(failures.join(), /^tabs: on its side, the chat: not on the screen in 2 s\n  on the screen, com\.android\.launcher3: Clock\n/, said)
  })
  test('fails a thread that moved on a tablet', async () => {
    const { said, failures } = await walk({ tablet: true, fault: 'moved' })
    assert.match(failures.join(), /^tabs: back from the Board, the thread moved/, said)
  })
  test('says that a box under the system\'s bar never had the tap', async () => {
    const { said, failures } = await walk({ tablet: true, fault: 'under' })
    assert.equal(failures.length, 1, said)
    assert.match(failures[0], /^tabs: typed, and the box says "Message the orchestrator", tapped at 375,1250; it has no focus, so something over it may have had the tap\n/)
  })
})
