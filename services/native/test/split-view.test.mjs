// The trial of the system's split view (ov-2274), with no Mac: it is in no build but its own, its native part is found by
// Expo once scripts/split.sh has put it there, and the Mac's walk tells what it saw from what it couldn't, on stand-ins.
// What UIKit does is native.yml's `split_view` run to show, and scripts/split-walk.mjs has the trial's JavaScript.

import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { promisify } from 'node:util'

import { SPLIT_SEEN } from '../scripts/ios-shoot.mjs'
import { lacks, ROW, splitTable, splitView } from '../scripts/split-mac.mjs'
import { boardRead } from '../src/fixture.ts'

const app = resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const exec = promisify(execFile)
/// Each walk's log has its own: two runs of this on one machine heard each other's.
const freePort = () => new Promise(done => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)) }) })
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-split-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

// The walk's stand-in tables are no result, so neither CI's summary nor the log of this test has them.
delete process.env.GITHUB_STEP_SUMMARY

const has = async dir => {
  const { stdout } = await exec('npx', ['expo-modules-autolinking', 'resolve', '--platform', 'apple', '--json'], { cwd: dir, maxBuffer: 1 << 26 })
  return JSON.parse(stdout).modules.find(module => module.packageName === 'fc-split')
}

test('only a checkout that split.sh prepared has the trial\'s native part, and the app\'s fingerprint has none of it', async () => {
  const dir = join(scratch, 'app')
  mkdirSync(join(dir, 'test/split'), { recursive: true })
  for (const path of ['package.json', 'scripts/split.sh', 'modules', 'test/split/module']) cpSync(join(app, path), join(dir, path), { recursive: true })
  symlinkSync(join(app, 'node_modules'), join(dir, 'node_modules'))
  assert.equal(await has(dir), undefined)
  await exec('bash', [join(dir, 'scripts/split.sh'), 'prepare'], { cwd: dir })
  const found = await has(dir)
  assert.deepEqual(found.pods.map(pod => pod.podName), ['FcSplit'])
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).expo.autolinking.ios.buildFromSource, ['RNScreens'])

  assert.equal(existsSync(join(app, 'modules/fc-split')), false, 'the trial\'s native part is in the app')
  const { sources } = await require('@expo/fingerprint').createFingerprintAsync(app, { platforms: ['ios'], silent: true })
  assert.deepEqual(sources.map(source => source.filePath ?? '').filter(file => file.includes('split') && file !== 'split-plugin.js'), [])
})

test('an iOS build that fails says its errors where anyone can read them', async () => {
  const dir = join(scratch, 'fails'), bin = join(dir, 'bin')
  for (const part of ['scripts', 'modules/fc-split', 'ios/App.xcworkspace', 'bin']) mkdirSync(join(dir, part), { recursive: true })
  cpSync(join(app, 'scripts/split.sh'), join(dir, 'scripts/split.sh'))
  // Main's: it lets the pods' scan be slow (scan-timeout.test.mjs).
  writeFileSync(join(dir, 'scripts/scan-timeout.mjs'), '')
  for (const name of ['npx', 'pod']) writeFileSync(join(bin, name), '#!/bin/sh\n', { mode: 0o755 })
  writeFileSync(join(bin, 'xcodebuild'), `#!/bin/sh\nprintf '%s\\n' "$PWD/modules/a.swift:2:3: error: no" "$PWD/modules/a.swift:2:3: error: no" 'ld: gone' '** BUILD FAILED **'\nexit 65\n`, { mode: 0o755 })
  const { code, stderr } = await exec('bash', [join(dir, 'scripts/split.sh'), 'ios', join(dir, 'out')], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }).catch(error => error)
  assert.equal(code, 1)
  assert.deepEqual(stderr.split('\n').filter(line => line.startsWith('::error::')), ['::error::modules/a.swift:2:3: error: no', '::error::ld: gone'])
})

const column = (width, shows = true, made = 1) => ({ width, height: 900, made, shows })
const said = { width: 2494, height: 1299, place: 'board', open: true, item: { kind: 'ticket', id: 't-1960' }, chat: true, native: { window: true, collapsed: false, display: 5, behavior: 1, bars: [{}, {}] },
  columns: { sidebar: column(286), list: column(416), open: column(1298), chat: column(494, false, 2) } }
/// Where UIKit has them: x, y, width and height.
const places = { sidebar: [0, 0, 286, 900], list: [286, 0, 416, 900], open: [702, 0, 1298, 900], chat: [2000, 0, 494, 900] }

test('a step says each column\'s width, which are on show, and what was made again', () => {
  assert.equal(splitTable([{ step: 'a | b', said }]).split('\n')[2],
    '| a \\| b | 2494 × 1299 | sidebar 286, list 416, item 1298, (chat 494) | columns, display 5, behavior 1 | 2 | board, t-1960 open, chat | none | chat 2 times |')
  assert.match(splitTable([{ step: 'none', said: {} }]), /sidebar \?.*not asked/)
  assert.match(splitTable([{ step: 'half open', said: { ...said, fold: { x: 465.6, y: 0, width: 20, height: 669, active: true } } }]), /chat 494\); fold 466,0 20 × 669 \|/)
})

test('the Mac\'s walk drags at a column\'s edge as it is then, goes on past a step that fails, and fails with no columns', async t => {
  t.mock.method(console, 'log', () => {})
  const run = async (name, { notes, broken, opens = true, drops = false, at = places, answers = () => true }) => {
    const out = join(scratch, name), wrong = [], asked = [], shots = []
    let now, columns, edges
    mkdirSync(out)
    /// As UIKit would: the column gets wider, the item gives way, and a column between them moves and keeps its width. Only
    /// the places say so: `said` keeps the widths it had, as nothing here reads them for a drag.
    const drag = (from, to) => {
      const by = Math.round((to - from) * 2494 / 1920), is = id => columns[id] && Math.round((columns[id][0] + columns[id][2]) * 1920 / 2494) === from
      const [x, y, width, height] = columns.open
      if (is('sidebar')) { columns = { ...columns, sidebar: [0, 0, columns.sidebar[2] + by, 900], list: [columns.list[0] + by, 0, columns.list[2], 900], open: [x + by, y, width - by, height] } }
      else if (is('list')) columns = { ...columns, list: [columns.list[0], 0, columns.list[2] + by, 900], open: [x + by, y, width - by, height] }
    }
    await splitView({
      out, sleep: async () => {}, until: async (_, look) => look(), fail: text => wrong.push(text), call: (_, args) => shots.push(args.at(-1)),
      launch: async () => {
        now = { place: 'board', open: false, chat: true }; columns = at; edges = []
        // Another second has gone by each time that the log is read.
        const second = () => { if (answers(asked)) edges.push({ what: 'split-edges', width: 2494, columns }) }
        return { pid: 7, start: { ok: true }, notes: async () => { second(); second(); return [...notes.map(note => ({ ...note, said: { ...note.said, ...now } })), ...edges] } }
      },
      ask: (...args) => { asked.push(args); if (args.includes(broken)) throw new Error(`nothing on show is ${broken}`); if (args[2] === ROW) now.open = opens; if (args[0] === 'size' && drops && args[2] < 1920) now.chat = false; if (args[2] === 'split-go-chat') now.chat = !now.chat; if (args[2] === 'split-chat-away') now.chat = false; if (args[2] === 'split-go-landings') now = { place: 'landings', open: false }; if (args[0] === 'drag') drag(args[2], args[4]); return [{ id: 3, width: 1920 }] },
    })
    return { out, wrong, asked, shots }
  }
  const good = await run('good', { notes: [{ what: 'split', said }] })
  assert.deepEqual(good.wrong, [])
  // The sidebar's edge went 60 right, and took the list along at the width it had: the list's edge is 60 on from its first 540.
  assert.deepEqual(good.asked.filter(([what]) => what === 'drag').slice(0, 3), [['drag', 7, 220, 400, 280], ['drag', 7, 600, 400, 680], ['drag', 7, 1540, 400, 1460]])
  const table = readFileSync(join(good.out, 'split.md'), 'utf8')
  assert.match(table, /- the sidebar's edge, 60 right: held at 286, then at 364\n- the list's edge, 80 right: held at 780, then at 884\n- the item's edge, 80 left: held at 2000, then at 2000\n/)
  assert.equal(new Set(good.shots).size, good.shots.length)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(good.out, 'split.json'), 'utf8'))), ['both', 'one'])

  const part = await run('part', { notes: [{ what: 'split', said }], broken: 'split-go-needs' })
  assert.deepEqual(part.wrong, ['both', 'one'].map(bars => `split ${bars}, a list from the sidebar: nothing on show is split-go-needs`))
  assert.equal(part.shots.length, good.shots.length - 2)

  // A row that opens nothing: the run fails for it, and for the narrowing that then tried no ticket.
  const shut = await run('shut', { notes: [{ what: 'split', said }], opens: false })
  assert.deepEqual(shut.wrong.slice(0, 2), [`split both, a ticket opened: a click on ${ROW} opened nothing`, 'split both: at \'the chat opened\', no ticket is open, so narrowing tried none'])

  // A chat that goes as the window narrows was never tried there, so the run fails (ov-2274's third review).
  const dropped = await run('dropped', { notes: [{ what: 'split', said }], drops: true })
  assert.deepEqual(dropped.wrong.slice(0, 2), ['split both: at \'1280 wide, with the chat\', the chat isn\'t open', 'split both: at \'520 wide, with the chat\', the chat isn\'t open'])

  // UIKit stops saying where the columns are after the first drag: nothing is dragged by where they were, and the run fails.
  const stale = await run('stale', { notes: [{ what: 'split', said }], answers: asked => !asked.some(([what]) => what === 'drag') })
  assert.equal(stale.asked.filter(([what]) => what === 'drag').length, 1)
  assert.ok(stale.wrong.includes('split both, the list\'s edge, 80 right: UIKit never said where the columns are, at rest'), stale.wrong.join('\n'))
  // Columns that never come to rest are the same.
  let ticks = 0
  const moving = await run('moving', { notes: [{ what: 'split', said }], get at() { return { ...places, get list() { return [ticks++, 0, 416, 900] } } } })
  assert.equal(moving.asked.filter(([what]) => what === 'drag').length, 0)

  // An edge that isn't on show is no drag, and no failure: that is what UIKit did.
  const { sidebar: _, ...three } = places
  const hidden = await run('hidden', { notes: [{ what: 'split', said }], at: { ...three, open: [702, 0, 1792, 900] } })
  assert.deepEqual(hidden.wrong, [])
  assert.deepEqual(hidden.asked.filter(([what]) => what === 'drag').slice(0, 1), [['drag', 7, 540, 400, 620]])
  assert.match(readFileSync(join(hidden.out, 'split.md'), 'utf8'), /- not taken: the sidebar's edge, 60 right, there is no such edge on show\n- not taken: the item's edge/)

  const none = await run('none', { notes: [] })
  assert.equal(none.wrong.length, 2)
  assert.match(none.wrong[0], /the columns never drew/)
  assert.deepEqual(readdirSync(none.out).sort(), ['split.json', 'split.md'])
})

test('the walks open the Board\'s first row, by the name the app gives it', () => {
  assert.equal(ROW, `ticket:${boardRead(0).summaries[0].id}`)
  const swift = readFileSync(join(app, 'scripts/ios-frame/FrameTests.swift'), 'utf8')
  assert.ok(swift.includes(`let row = "${ROW}"`))
  assert.match(readFileSync(join(app, 'src/shared/Board.tsx'), 'utf8'), /<Pressable testID=\{line\} onPress=\{open\}/)
  // What the script wants seen is what the UI test calls its steps.
  for (const [step] of SPLIT_SEEN) assert.ok(swift.includes(`"${step}")`), step)
})

test('a walk that never opened a ticket, had the chat over it, or missed a step is no answer', () => {
  const walk = change => SPLIT_SEEN.map(([step]) => ({ step, said: { open: true, chat: step.startsWith('the chat') } })).map(change)
  assert.deepEqual(lacks(walk(at => at), SPLIT_SEEN), [])
  assert.deepEqual(lacks(walk(at => at.step === 'a ticket opened' ? { ...at, said: { open: false } } : at), SPLIT_SEEN), ["at 'a ticket opened', no ticket is open"])
  assert.deepEqual(lacks(walk(at => at.step === 'a swipe back' ? { ...at, said: { chat: true } } : at), SPLIT_SEEN), ["at 'a swipe back', the chat is over the ticket"])
  assert.deepEqual(lacks(walk(at => at.step === 'the chat, folded or turned' ? { ...at, said: { open: true, chat: false } } : at), SPLIT_SEEN), ["at 'the chat, folded or turned', the chat isn't open"])
  assert.deepEqual(lacks(walk(at => ({ ...at, said: undefined })), SPLIT_SEEN).length, SPLIT_SEEN.length)
})

/// The two jobs that a device named by hand has, as native.yml words them: each `name:` with its limit.
test('the iOS half is a build and then one device, each with 45 minutes that its steps\' own limits stay inside', () => {
  const workflow = readFileSync(join(app, '../../.github/workflows/native.yml'), 'utf8')
  assert.match(workflow, /split_view:\n(?: {8}.*\n)*? {8}options: \[none, duo, ipad-13, ipad-mini, phone, mac\]\n/)
  for (const name of ['split-app', 'split-ios', 'split-ipad']) {
    const [, head, body] = new RegExp(`^  ${name}:\\n([^]*?)^    steps:\\n([^]*?)^(?=  \\S)`, 'm').exec(workflow)
    assert.match(head, /^ {4}timeout-minutes: 45$/m)
    const steps = body.split(/^ {6}- /m).slice(1), limits = steps.map(step => Number(/^ {8}timeout-minutes: (\d+)$/m.exec(step)?.[1]))
    assert.ok(limits.every(limit => limit > 0), `${name}: a step with no limit of its own could take the upload's time`)
    assert.ok(limits.reduce((sum, limit) => sum + limit) < 45, `${name}: ${limits}`)
    assert.match(steps.at(-1), /^uses: actions\/upload-artifact[^]*if: always\(\)/)
    // A walk's own time ends before its step's, and what it left is uploaded before the next begins.
    for (const [i, step] of steps.entries()) {
      if (!step.includes('FC_SECONDS')) continue
      assert.ok(Number(/FC_SECONDS: '(\d+)'/.exec(step)[1]) < limits[i] * 60)
      assert.match(steps[i + 1], /^uses: actions\/upload-artifact[^]*if: always\(\)/)
      assert.ok(step.includes(`split-${/FC_BARS: (\w+)/.exec(step)[1]}"`))
      // An iPad's ends inside ten minutes, with the screen and the Mac's memory kept as it goes (ov-2310).
      if (name === 'split-ipad') assert.deepEqual([limits[i], /FC_SEEN: '(\d+)'/.exec(step)?.[1]], [10, '15'])
    }
  }
  // An iPad's Simulator and the app first, with no UI test: three 13-inch ones took the Mac with them, one before there was a split view.
  // The second leaves its Simulator for the third, which has no time for another boot, unless a step of it was cut short.
  assert.deepEqual([...workflow.slice(workflow.indexOf('\n  split-ipad:\n')).split(/^  (?=\S)/m)[1].matchAll(/FC_KEEP: (.*)/g)].map(([, how]) => how), ["'1'", 'sound'])
  const walks = name => workflow.slice(workflow.indexOf(`\n  ${name}:\n`)).split(/^  (?=\S)/m)[1].split(/^ {6}- /m).flatMap(step => /FC_BARS: (\w+)/.exec(step)?.[1] ?? [])
  assert.deepEqual([walks('split-ios'), walks('split-ipad')], [['app', 'one'], ['boot', 'system', 'app']])
})

/// The UI test itself, compiled on the stand-ins of test/frame-check, whose split view hides all but the chat under the
/// chat. native.yml gives a compiler on every run.
test('the UI test goes back from a ticket with the chat closed, and a step that says nothing fails', { skip: !process.env.FC_SWIFTC && 'FC_SWIFTC names no Swift compiler' }, async () => {
  const script = join(app, 'scripts/ios-shell-shots.sh'), tests = join(scratch, 'tests')
  writeFileSync(join(scratch, 'said.json'), JSON.stringify({ thread: [], lines: [], answers: [], question: '' }))
  const env = { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_SAID: join(scratch, 'said.json'), FC_TURN_SECONDS: '0.2', CI: '' }
  execFileSync(script, ['build', tests], { env, stdio: ['ignore', 'ignore', 'inherit'] })
  const walk = async (name, size, more = {}) => {
    const out = join(scratch, `ios-${name}`), poses = join(scratch, `poses-${name}`)
    mkdirSync(poses)
    const { code = 0, stdout } = await exec(script, ['split', 'App.app', tests, out, size], { env: { ...env, FC_POSES: poses, FC_LOCAL_PORT: String(await freePort()), ...more }, maxBuffer: 1 << 26 }).catch(error => error)
    const steps = bars => JSON.parse(readFileSync(join(out, `${size}-split-${bars}.json`), 'utf8'))
    return { code, stdout, steps, table: readFileSync(join(out, 'split.md'), 'utf8'), out }
  }
  const [duo, phone, ipad, shut, mute, hung, own, stripless, rewound, asked, empty, stale, unedged, unswiped, trailing, unbuttoned, unkept, dropped] = await Promise.all([
    walk('duo', 'duo'), walk('phone', 'phone'), walk('ipad', 'ipad-13'),
    walk('shut', 'phone', { FC_PANE: 'unopened' }), walk('mute', 'phone', { FC_PANE: 'mute', FC_LIMITS: 'said=1' }),
    // As native.yml walks a device, and its fourth picture never comes.
    walk('hung', 'duo', { FC_BARS: 'one', FC_KEEP: '1', FC_SECONDS: '600', FC_HANG: 'picture:duo:4', FC_LIMITS: 'picture=2' }),
    // The app as it ships (ov-2285), and with a strip that goes with the hidden list.
    walk('own', 'duo', { FC_BARS: 'app' }), walk('stripless', 'duo', { FC_BARS: 'app', FC_PANE: 'stripless' }),
    // A ticket that is at its newest note once folded; and an iPad asked for the system's columns.
    walk('rewound', 'duo', { FC_BARS: 'app', FC_PANE: 'rewound' }), walk('asked', 'ipad-13', { FC_BARS: 'system' }),
    // Columns with nothing in them; and XCTest's own box for the app, which doesn't turn with it.
    walk('empty', 'duo', { FC_BARS: 'app', FC_PANE: 'empty' }), walk('stale', 'duo', { FC_BARS: 'app', FC_PANE: 'stale' }),
    // A swipe back that does nothing from the edge, or anywhere; and a scroll that is read before it rests.
    walk('unedged', 'duo', { FC_BARS: 'app', FC_PANE: 'unedged' }), walk('unswiped', 'duo', { FC_BARS: 'app', FC_PANE: 'unswiped' }),
    walk('trailing', 'duo', { FC_BARS: 'app', FC_PANE: 'trailing' }),
    // Workspaces beside the chat (ov-2370), with no button of the system's; and folding empties the message box.
    walk('unbuttoned', 'duo', { FC_BARS: 'app', FC_PANE: 'unbuttoned' }), walk('unkept', 'duo', { FC_BARS: 'app', FC_PANE: 'unkept' }),
    // A swipe from the edge takes the chat from over the lists.
    walk('dropped', 'duo', { FC_BARS: 'app', FC_PANE: 'dropped' }),
  ])
  for (const { code, stdout } of [duo, phone, ipad]) assert.equal(code, 0, stdout)
  const at = (walked, bars, step) => { const { said } = walked.steps(bars).find(found => found.step === step); return [said.folded, said.open, said.chat] }
  for (const walked of [duo, phone]) {
    assert.deepEqual(at(walked, 'both', 'the ticket, folded or turned'), [true, true, false])
    assert.deepEqual(at(walked, 'both', 'a swipe back'), [true, false, false])
    // The stand-in's swipe does nothing with one bar, and the walk then takes our own Back.
    assert.deepEqual(at(walked, 'one', 'a swipe back'), [true, true, false])
    assert.deepEqual(at(walked, 'one', 'our own Back'), [true, false, false])
    assert.deepEqual(at(walked, 'one', 'the ticket again'), [true, true, false])
  }
  assert.deepEqual(at(duo, 'both', 'the chat, folded or turned'), [true, true, true])
  assert.deepEqual(at(duo, 'both', 'a swipe down on the chat'), [false, true, false])
  assert.deepEqual(at(ipad, 'both', 'the ticket, folded or turned'), [false, true, false])
  // An iPad's chat is beside the ticket until it is turned, and is still open then, with what was typed.
  assert.deepEqual(at(ipad, 'both', 'the chat put away'), [false, false, false])
  assert.deepEqual(at(ipad, 'both', 'the chat, typed in'), [false, true, true])
  assert.deepEqual(at(ipad, 'both', 'the chat, folded or turned'), [false, true, true])
  assert.match(ipad.table, /typed: folded or turned, the box has 'half'/)
  assert.match(duo.table, /typed: folded or turned, the box has 'half'/)
  assert.deepEqual(readdirSync(duo.out).filter(name => /[":<>|*?\r\n]/.test(name)), [])

  assert.equal(own.code, 0, own.stdout)
  assert.deepEqual(readdirSync(own.out).filter(name => name.startsWith('split-duo-app-')).sort((a, b) => parseInt(a.slice(14)) - parseInt(b.slice(14))).slice(-13).map(name => name.replace(/^split-duo-app-\d+-|\.png$/g, '')),
    ['a-swipe-the-other-way', 'the-chat-with-the-list-hidden', 'the-list-shown-again', 'the-list\'s-edge-dragged', 'the-chat-over-the-lists-after-a-swipe-from-the-edge', 'Workspaces-beside-the-chat', 'Workspaces-hidden-by-the-system\'s-button', 'a-swipe-from-the-edge-with-Workspaces-hidden', 'Workspaces-brought-back',
      'the-chat-of-two-folded', 'a-swipe-back-to-Workspaces-folded', 'the-chat-again-folded', 'Workspaces-beside-the-chat-opened'])
  assert.match(own.table, /the system's button is 'ToggleSidebar'/)
  assert.match(own.table, /a swipe from the edge brings it back/)
  for (const [walked, what] of [[unbuttoned, /not taken: the system's button, none of ToggleSidebar, /], [unkept, /what was kept is lost: the chat of two, folded, what is typed is gone/], [dropped, /not taken: the chat over the lists, after a swipe from the edge, Workspaces is on show/]]) {
    assert.equal(walked.code, 1, walked.stdout)
    assert.match(readFileSync(join(walked.out, 'duo-split-app.log'), 'utf8'), what)
  }
  assert.match(own.table, /the list's edge, held 6 points past it, went from 320 to 415/)
  assert.equal(stripless.code, 1)
  assert.match(readFileSync(join(stripless.out, 'duo-split-app.log'), 'utf8'), /with the list hidden there is no way to the chat/)

  assert.match(own.table, /the ticket, folded or turned, is read from note 49, and was from 49\n/)
  assert.equal(rewound.code, 1)
  assert.match(readFileSync(join(rewound.out, 'duo-split-app.log'), 'utf8'), /what was kept is lost: folded or turned, from note 49 to 57; opened or turned back, from note 49 to 57/)
  // It still took every picture.
  assert.ok(readdirSync(rewound.out).includes(readdirSync(own.out).find(name => name.endsWith('edge-dragged.png'))))
  assert.equal(asked.code, 0, asked.stdout)
  assert.match(asked.table, /## ipad-13, the app, on the system's columns/)

  assert.equal(empty.code, 1, empty.stdout)
  assert.match(readFileSync(join(empty.out, 'duo-split-app.log'), 'utf8'), /error: .*not taken: a tap on ticket:t-1960, which is not on show/)
  assert.equal(stale.code, 0, stale.stdout)
  assert.match(stale.table, /the window is 951 by 669, and to XCTest the app is 669 by 951/)
  assert.match(stale.table, /the list's edge, held 6 points past it, went from 320 to 415/)
  assert.doesNotMatch(stale.table, /not taken/)

  // Folded, a swipe that leaves the ticket open fails by that alone: the system's Back goes on from there, and the run says which swipes work.
  for (const [walked, middle] of [[unedged, 'goes back'], [unswiped, 'does nothing either']]) {
    assert.equal(walked.code, 1, walked.stdout)
    assert.match(readFileSync(join(walked.out, 'duo-split-app.log'), 'utf8'), /error: XCTAssertTrue failed - not taken: a swipe from the left edge, folded, which left the ticket open\n/)
    assert.match(walked.table, new RegExp(`typed: folded, a swipe from the page's middle ${middle}\\n`))
  }
  assert.equal(trailing.code, 0, trailing.stdout)
  assert.match(trailing.table, /the ticket, folded or turned, is read from note 49, and was from 49\n/)

  assert.equal(shut.code, 1)
  assert.match(shut.stdout, /split both: at 'a ticket opened', no ticket is open/)
  assert.equal(mute.code, 1)
  assert.match(mute.stdout, /split both, the list: the columns said nothing/)

  // What it had seen is there, with each step said as it started, the one that hung last of all.
  assert.equal(hung.code, 1)
  const kept = hung.steps('one').map(({ step }) => step)
  assert.equal(kept.length, 3, hung.stdout)
  assert.equal(readdirSync(hung.out).filter(name => /^split-duo-one-\d.*\.png$/.test(name)).length, 3)
  assert.ok(existsSync(join(hung.out, 'duo-split-one.log')) && !hung.table.includes('both bars'))
  for (const step of kept) assert.ok(hung.stdout.includes(`duo: | ${step} |`), step)
  assert.match(hung.stdout, /duo: boot begins, 540 s at most[^]*duo: picture the ticket, folded or turned begins, 2 s at most[^]*STUCK: 'picture the ticket, folded or turned' passed its limit of 2 s/)
})
