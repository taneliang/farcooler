// The trial of the system's split view (ov-2274), with no Mac: it is in no build but its own, its native part is found by
// Expo once scripts/split.sh has put it there, and the Mac's walk tells what it saw from what it couldn't, on stand-ins.
// What UIKit does is native.yml's `split_view` run to show, and scripts/split-walk.mjs has the trial's JavaScript.

import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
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
  assert.deepEqual(sources.map(source => source.filePath ?? '').filter(file => file.includes('split')), [])
})

const column = (x, width, shows = true, made = 1) => ({ x, width, height: 900, made, shows })
const said = { width: 2494, height: 1299, place: 'board', open: true, item: { kind: 'ticket', id: 't-1960' }, chat: true, native: { window: true, collapsed: false, display: 5, behavior: 1, bars: [{}, {}] },
  columns: { sidebar: column(0, 286), list: column(286, 416), open: column(702, 1298), chat: column(2000, 494, false, 2) } }

test('a step says each column\'s width, which are on show, and what was made again', () => {
  assert.equal(splitTable([{ step: 'a | b', said }]).split('\n')[2],
    '| a \\| b | 2494 × 1299 | sidebar 286, list 416, item 1298, (chat 494) | columns, display 5, behavior 1 | 2 | board, t-1960 open, chat | none | chat 2 times |')
  assert.match(splitTable([{ step: 'none', said: {} }]), /sidebar \?.*not asked/)
  assert.match(splitTable([{ step: 'half open', said: { ...said, fold: { x: 465.6, y: 0, width: 20, height: 669, active: true } } }]), /chat 494\); fold 466,0 20 × 669 \|/)
})

test('the Mac\'s walk drags at a column\'s edge, goes on past a step that fails, and fails with no columns', async t => {
  t.mock.method(console, 'log', () => {})
  const run = async (name, { notes, broken, opens = true }) => {
    const out = join(scratch, name), wrong = [], asked = [], shots = []
    let now
    mkdirSync(out)
    await splitView({
      out, sleep: async () => {}, until: async (_, look) => look(), fail: text => wrong.push(text), call: (_, args) => shots.push(args.at(-1)),
      launch: async () => { now = { place: 'board', open: false }; return { pid: 7, start: { ok: true }, notes: async () => notes.map(note => ({ ...note, said: { ...note.said, ...now } })) } },
      ask: (...args) => { asked.push(args); if (args.includes(broken)) throw new Error(`nothing on show is ${broken}`); if (args[2] === ROW) now.open = opens; if (args[2] === 'split-go-landings') now = { place: 'landings', open: false }; return [{ id: 3 }] },
    })
    return { out, wrong, asked, shots }
  }
  const good = await run('good', { notes: [{ what: 'split', said }] })
  assert.deepEqual(good.wrong, [])
  assert.deepEqual(good.asked.filter(([what]) => what === 'drag').slice(0, 2), [['drag', 7, 220, 400, 280], ['drag', 7, 541, 400, 621]])
  assert.equal(new Set(good.shots).size, good.shots.length)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(good.out, 'split.json'), 'utf8'))), ['both', 'one'])

  const part = await run('part', { notes: [{ what: 'split', said }], broken: 'split-go-needs' })
  assert.deepEqual(part.wrong, ['both', 'one'].map(bars => `split ${bars}, a list from the sidebar: nothing on show is split-go-needs`))
  assert.equal(part.shots.length, good.shots.length - 2)

  // A row that opens nothing: the run fails for it, and for the narrowing that then tried no ticket.
  const shut = await run('shut', { notes: [{ what: 'split', said }], opens: false })
  assert.deepEqual(shut.wrong.slice(0, 2), [`split both, a ticket opened: a click on ${ROW} opened nothing`, 'split both: at \'the chat opened\', no ticket is open, so narrowing tried none'])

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
  assert.deepEqual(lacks(walk(at => ({ ...at, said: undefined })), SPLIT_SEEN).length, SPLIT_SEEN.length)
})

/// The UI test itself, compiled on the stand-ins of test/frame-check, whose split view hides all but the chat under the
/// chat. native.yml gives a compiler on every run.
test('the UI test goes back from a ticket with the chat closed, and a step that says nothing fails', { skip: !process.env.FC_SWIFTC && 'FC_SWIFTC names no Swift compiler' }, async () => {
  const script = join(app, 'scripts/ios-shell-shots.sh'), tests = join(scratch, 'tests')
  writeFileSync(join(scratch, 'said.json'), JSON.stringify({ thread: [], lines: [], answers: [], question: '' }))
  const env = { ...process.env, PATH: `${join(app, 'test/frame-check/bin')}:${process.env.PATH}`, FC_SAID: join(scratch, 'said.json'), FC_TURN_SECONDS: '0.2' }
  execFileSync(script, ['build', tests], { env, stdio: ['ignore', 'ignore', 'inherit'] })
  const walk = async (name, size, port, more = {}) => {
    const out = join(scratch, `ios-${name}`), poses = join(scratch, `poses-${name}`)
    mkdirSync(poses)
    const { code = 0, stdout } = await exec(script, ['split', 'App.app', tests, out, size], { env: { ...env, FC_POSES: poses, FC_LOCAL_PORT: String(port), ...more }, maxBuffer: 1 << 26 }).catch(error => error)
    const steps = bars => JSON.parse(readFileSync(join(out, `${size}-split-${bars}.json`), 'utf8'))
    return { code, stdout, steps, table: readFileSync(join(out, 'split.md'), 'utf8'), out }
  }
  const [duo, phone, ipad, shut, mute] = await Promise.all([
    walk('duo', 'duo', 18921), walk('phone', 'phone', 18922), walk('ipad', 'ipad-13', 18923),
    walk('shut', 'phone', 18924, { FC_PANE: 'unopened' }), walk('mute', 'phone', 18925, { FC_PANE: 'mute', FC_LIMITS: 'said=1' }),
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
  assert.match(duo.table, /typed: folded or turned, the box has 'half'/)
  assert.deepEqual(readdirSync(duo.out).filter(name => /[":<>|*?\r\n]/.test(name)), [])

  assert.equal(shut.code, 1)
  assert.match(shut.stdout, /split both: at 'a ticket opened', no ticket is open/)
  assert.equal(mute.code, 1)
  assert.match(mute.stdout, /split both, the list: the columns said nothing/)
})
