// One `expo export` at a time on a machine, and one for each unchanged tree
// (scripts/one-export.mjs, ov-2125). expo is a stand-in here that notes when it
// starts and ends, and the turn is a lock of this test's own, which can only be read.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { after, test } from 'node:test'

import { BESIDE, expoExport, LOCK, WORKERS } from '../scripts/one-export.mjs'
import { until } from './until.mjs'

const real = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-one-export-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

/// Says what it was given and what it saw, once the file EXPO_UNTIL is there; `touch` in its arguments changes a file as it runs.
const EXPO = `
const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require('fs')
const args = process.argv.slice(2)
const note = what => appendFileSync(process.env.EXPO_NOTES, JSON.stringify({ what, pid: process.pid, app: process.cwd(), args }) + '\\n')
const to = args[args.indexOf('--output-dir') + 1]
mkdirSync(to, { recursive: true })
writeFileSync(to + '/early.txt', 'written before any pause')
note('start')
if (args.includes('touch')) writeFileSync('src.txt', 'changed meanwhile')
const look = setInterval(() => {
  if (process.env.EXPO_UNTIL && !existsSync(process.env.EXPO_UNTIL)) return
  clearInterval(look)
  writeFileSync(to + '/out.txt', JSON.stringify({ src: readFileSync('src.txt', 'utf8'), test: process.env.FC_TEST_BUILD, other: process.env.FC_OTHER, core: !!process.env.FC_WEB_DIR }))
  note('end')
}, 20)
`
let made = 0
/// A checkout with an app in it, what its exports note, and a lock and a store.
function tree(shared = {}) {
  const root = join(scratch, `tree-${++made}`)
  const app = join(root, 'services/native')
  mkdirSync(join(app, 'node_modules/expo/bin'), { recursive: true })
  mkdirSync(join(root, 'services/glacier-core'))
  writeFileSync(join(app, 'node_modules/expo/bin/cli'), EXPO)
  writeFileSync(join(app, '.gitignore'), 'node_modules/\n.fc-web/\n')
  writeFileSync(join(app, 'src.txt'), 'first')
  writeFileSync(join(root, 'services/glacier-core/model.ts'), '1')
  assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0)
  const notes = shared.notes ?? join(root, '../', `notes-${made}`)
  const opts = { lock: shared.opts?.lock ?? join(scratch, `lock-${made}`), store: shared.opts?.store ?? join(scratch, `store-${made}`), app }
  if (!shared.opts) writeFileSync(opts.lock, 'not ours to write', { mode: 0o444 })
  // The file is there, empty, a moment before its first line is.
  const heard = () => (existsSync(notes) ? readFileSync(notes, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [])
  return { root, app, notes, opts, heard, exports: () => heard().filter(n => n.what === 'start').length }
}
const WAITING = /waiting for .+ to end, as one runs at a time on a machine; next: /
let outs = 0
const out = () => join(scratch, `out-${++outs}`)
const ANDROID = ['export', '--platform', 'android']
const wrote = dir => JSON.parse(readFileSync(join(dir, 'out.txt'), 'utf8'))
const env = (t, more = {}) => ({ PATH: process.env.PATH, EXPO_NOTES: t.notes, ...more })

/// The same call from a process of its own, as another test file or another agent makes it; `inside` is what to run it in.
function elsewhere(t, more, opts = {}, inside = [], node = process.execPath) {
  const to = out()
  const script = `import(${JSON.stringify(join(real, 'scripts/one-export.mjs'))}).then(m => m.expoExport(${JSON.stringify(ANDROID)}, ${JSON.stringify(to)}, ${JSON.stringify({ ...t.opts, ...opts, env: env(t, more) })}))`
  const [command, ...args] = [...inside, node, '-e', script]
  const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  const ran = { child, to, said: '' }
  child.stderr.setEncoding('utf8').on('data', d => { ran.said += d })
  ran.ended = new Promise(done => child.once('close', done))
  return ran
}

test('exports from several processes and worktrees run one at a time, and the one that waits says for what', async () => {
  const one = tree()
  const two = tree(one)
  const go = join(scratch, 'go-first')
  const first = elsewhere(one, { EXPO_UNTIL: go })
  await until('the first export', () => one.exports() === 1)
  const rest = [elsewhere(two, {}), elsewhere(one, {}), elsewhere(two, {}, { share: true })]
  await until('all the others waiting', () => rest.every(r => r.said.includes('waiting')))
  writeFileSync(go, '')
  assert.deepEqual(await Promise.all([first, ...rest].map(r => r.ended)), [0, 0, 0, 0], [first, ...rest].map(r => r.said).join('\n'))
  const notes = one.heard()
  assert.equal(notes.length, 8)
  for (let i = 0; i < notes.length; i += 2) assert.deepEqual([notes[i].what, notes[i + 1].what, notes[i + 1].pid], ['start', 'end', notes[i].pid])
  for (const { args } of notes) assert.equal(args[args.indexOf('--max-workers') + 1], '2')
  assert.doesNotMatch(first.said, /waiting/)
  for (const { said } of rest) assert.match(said, WAITING)
  if (process.platform !== 'linux') return
  for (const { said } of rest) assert.ok(said.includes(`waiting for expo export --platform android in ${one.app} (process ${notes[0].pid}) to end`), said)
})

/// As the engine runs each command of an agent review (crates/daemon's review_shell.rs): the machine's files read-only,
/// an empty /tmp, and no process but its own. This test's own folder is put back, with its lock still read-only.
const review = lock => ['bwrap', '--ro-bind', '/', '/', '--dev-bind', '/dev', '/dev', '--die-with-parent', '--unshare-pid', '--unshare-net', '--proc', '/proc',
  '--tmpfs', '/tmp', '--ro-bind', real, real, '--bind', scratch, scratch, ...(lock ? ['--ro-bind', lock, lock] : []), '--']
const noReview = process.platform !== 'linux' ? 'bwrap is only on Linux' : spawnSync('bwrap', [...review().slice(1), 'true']).status !== 0 && "bwrap can't run here"

test('exports in agent reviews, each with a /tmp of its own, take turns with each other and with the rest', { skip: noReview }, async () => {
  const t = tree()
  const [go, goOn] = [join(scratch, 'go-review'), join(scratch, 'go-builder')]
  const inside = review(t.opts.lock)
  const first = elsewhere(t, { EXPO_UNTIL: go }, {}, inside)
  await until('the first review', () => t.exports() === 1)
  const builder = elsewhere(t, { EXPO_UNTIL: goOn })
  const second = elsewhere(t, { EXPO_UNTIL: goOn }, {}, inside)
  await until('both others waiting', () => [builder, second].every(r => r.said.includes('waiting')))
  assert.equal(t.exports(), 1)
  // A review sees no process outside it, so it can't say which; the builder sees the review's.
  assert.match(second.said, /waiting for another export on this machine to end/)
  assert.ok(builder.said.includes(`waiting for expo export --platform android in ${t.app} (process `), builder.said)
  writeFileSync(go, '')
  await until('the next one', () => t.exports() === 2)
  writeFileSync(goOn, '')
  assert.deepEqual(await Promise.all([first, builder, second].map(r => r.ended)), [0, 0, 0], [first, builder, second].map(r => r.said).join('\n'))
  assert.deepEqual(t.heard().map(n => n.what), ['start', 'end', 'start', 'end', 'start', 'end'])
})

test("a review's lock is the machine's own", { skip: noReview }, () => {
  const { dev, ino } = statSync(LOCK)
  const seen = spawnSync(review()[0], [...review().slice(1), 'stat', '-Lc', '%d:%i', LOCK], { encoding: 'utf8' })
  assert.equal(seen.stdout.trim(), `${dev}:${ino}`, seen.stderr)
})

test('an export whose caller was killed still holds the turn until it ends', async () => {
  const t = tree()
  const go = join(scratch, 'go-killed')
  const killed = elsewhere(t, { EXPO_UNTIL: go })
  await until('the export', () => t.exports() === 1)
  killed.child.kill('SIGKILL')
  await killed.ended
  const next = elsewhere(t, {})
  await until('the next one waiting', () => next.said.includes('waiting'))
  writeFileSync(go, '')
  assert.equal(await next.ended, 0, next.said)
  assert.deepEqual(t.heard().map(n => n.what), ['start', 'end', 'start', 'end'])
})

const linux = process.platform !== 'linux' && 'a stopped holder is only seen on Linux'
const state = pid => readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '')[0]

/// An export under way, stopped as the engine pauses an agent for a landing check: its caller and expo. Each is
/// continued and ended when the test is done, however it went.
async function paused(context, t, more, opts, stop = true, node) {
  const go = join(scratch, `go-paused-${++outs}`)
  const before = t.exports()
  const first = elsewhere(t, { ...more, EXPO_UNTIL: go }, opts, [], node)
  await until('the export to pause', () => t.exports() === before + 1)
  const pids = [first.child.pid, t.heard().filter(n => n.what === 'start').at(-1).pid]
  const signal = name => pids.forEach(pid => { try { process.kill(pid, name) } catch (error) { if (error.code !== 'ESRCH') throw error } })
  context.after(() => { writeFileSync(go, ''); signal('SIGCONT'); first.child.kill() })
  const pause = async () => {
    signal('SIGSTOP')
    await until('both stopped', () => pids.every(pid => state(pid) === 'T'))
  }
  if (stop) await pause()
  const resume = async () => {
    writeFileSync(go, '')
    signal('SIGCONT')
    assert.equal(await first.ended, 0, first.said)
  }
  return { first, pids, pause, resume }
}
const PASSED = /not waiting for expo export --platform android in .+ \(process \d+\), which is stopped \(paused\): running beside it; next: /g
const whole = dir => { assert.equal(readFileSync(join(dir, 'early.txt'), 'utf8'), 'written before any pause'); return wrote(dir).src }

for (const changed of [false, true]) {
  test(`a stopped export is not waited for, and neither damages the other's output${changed ? ', of a tree that changed' : ''}`, { skip: linux, timeout: 60_000 }, async context => {
    const t = tree()
    const held = await paused(context, t, {}, { share: true })
    if (changed) writeFileSync(join(t.app, 'src.txt'), 'second')
    const second = elsewhere(t, {}, { share: true })
    assert.equal(await second.ended, 0, second.said)
    assert.equal(second.said.match(PASSED)?.length, 1, second.said)
    assert.equal(state(held.pids[1]), 'T')
    await held.resume()
    const src = changed ? 'second' : 'first'
    assert.deepEqual([whole(second.to), whole(held.first.to)], [src, src])
    // What is kept is whole too, and no half-made one is left.
    const third = out()
    await expoExport(ANDROID, third, { ...t.opts, share: true, env: env(t) })
    assert.equal(whole(third), src)
    assert.equal(t.exports(), 2)
    assert.deepEqual(readdirSync(t.opts.store).filter(f => f.endsWith('.part')), [])
  })
}

/// As another agent's view is to this one (its own user namespace, under AppArmor): its processes' command lines and
/// states can be read, their open files can't. A program that may be run and not read makes such a process.
function unseen() {
  const node = join(scratch, 'node-unseen')
  if (!existsSync(node)) { copyFileSync(process.execPath, node); chmodSync(node, 0o111) }
  return node
}

test("a stopped export in another view, whose open files can't be read, is not waited for", { skip: linux || (process.getuid() === 0 && 'root reads every process'), timeout: 60_000 }, async context => {
  const t = tree()
  t.opts.lock = [t.opts.lock, `${t.opts.lock}-spare`]
  writeFileSync(t.opts.lock[1], '', { mode: 0o444 })
  const held = await paused(context, t, {}, {}, true, unseen())
  for (const pid of held.pids) assert.throws(() => readdirSync(`/proc/${pid}/fd`).forEach(fd => readlinkSync(`/proc/${pid}/fd/${fd}`)), { code: 'EACCES' })
  // The python that took the lock has ended: what /proc/locks names is no one.
  const { ino } = statSync(t.opts.lock[0])
  const named = readFileSync('/proc/locks', 'utf8').split('\n').map(line => line.split(/\s+/)).find(f => f[1] === 'FLOCK' && f[5]?.endsWith(`:${ino}`))
  if (named) assert.equal(existsSync(`/proc/${named[4]}`), false)
  const second = elsewhere(t, {})
  assert.equal(await second.ended, 0, second.said)
  assert.match(second.said, /not waiting for expo export --platform android in .+ \(process \d+\), which is stopped \(paused\): taking a spare turn; next: /)
  assert.equal(state(held.pids[1]), 'T')
  await held.resume()
})

test('a landing check that has waited long enough runs without a turn, and says so', { timeout: 60_000 }, async context => {
  const t = tree()
  const go = join(scratch, 'go-patience')
  const first = elsewhere(t, { EXPO_UNTIL: go })
  context.after(() => { writeFileSync(go, ''); first.child.kill() })
  await until('the first export', () => t.exports() === 1)
  const second = elsewhere(t, {}, { patience: 1000 })
  assert.equal(await second.ended, 0, second.said)
  assert.match(second.said, /this landing check has waited 1 s for a turn: running without one, beside .+; next: /)
  writeFileSync(go, '')
  assert.equal(await first.ended, 0, first.said)
})

test('an export already waiting goes on once the holder is stopped', { skip: linux, timeout: 60_000 }, async context => {
  const t = tree()
  const held = await paused(context, t, {}, {}, false)
  const second = elsewhere(t, {})
  await until('the second waiting', () => second.said.includes('waiting for '))
  await held.pause()
  assert.equal(await second.ended, 0, second.said)
  assert.equal(second.said.match(PASSED)?.length, 1, second.said)
  await held.resume()
})

test('the exports that pass a stopped one still run one at a time, on a spare turn', { skip: linux, timeout: 60_000 }, async context => {
  const t = tree()
  t.opts.lock = [t.opts.lock, `${t.opts.lock}-spare`]
  writeFileSync(t.opts.lock[1], '', { mode: 0o444 })
  const held = await paused(context, t)
  const go = join(scratch, 'go-spare')
  const second = elsewhere(t, { EXPO_UNTIL: go })
  await until('the second export', () => t.exports() === 2)
  const third = elsewhere(t, {})
  await until('the third waiting', () => third.said.includes('waiting for '))
  assert.equal(t.exports(), 2)
  assert.match(second.said, /which is stopped \(paused\): taking a spare turn; next: /)
  writeFileSync(go, '')
  assert.deepEqual(await Promise.all([second.ended, third.ended]), [0, 0], second.said + third.said)
  await held.resume()
})

test('a turn is given back by an export that fails, and the failure says why', async () => {
  const t = tree()
  writeFileSync(join(t.app, 'node_modules/expo/bin/cli'), 'console.error("no such module"); process.exit(3)')
  await assert.rejects(expoExport(ANDROID, out(), { ...t.opts, share: true, env: env(t) }), /failed \(3\):\nno such module/)
  writeFileSync(join(t.app, 'node_modules/expo/bin/cli'), EXPO)
  await expoExport(ANDROID, out(), { ...t.opts, share: true, env: env(t) })
  assert.equal(t.exports(), 1)
})

test('the same export of the same tree is made once, and each caller has a copy of its own', async () => {
  const t = tree()
  const [a, b, c] = [out(), out(), out()]
  const share = { ...t.opts, share: true, env: env(t) }
  await Promise.all([a, b].map(to => expoExport(ANDROID, to, share)))
  writeFileSync(join(a, 'out.txt'), 'changed by its test')
  await expoExport(ANDROID, c, share)
  assert.equal(t.exports(), 1)
  assert.deepEqual([wrote(b), wrote(c)], [{ src: 'first', core: true }, { src: 'first', core: true }])
  // One that didn't ask to share is its own: a release is never made from a kept export.
  await expoExport(ANDROID, out(), { ...share, share: false })
  assert.equal(t.exports(), 2)
})

test('anything an export could read makes a new one, and only the last tree is kept', async () => {
  const t = tree()
  let last = 0
  const again = async (what, args = ANDROID, more = {}) => {
    const to = out()
    for (const dir of [to, out()]) await expoExport(args, dir, { ...t.opts, share: true, env: env(t, more) })
    assert.equal(t.exports(), ++last, what)
    return wrote(to)
  }
  await again('the first')
  writeFileSync(join(t.app, 'src.txt'), 'second')
  assert.equal((await again('a source file')).src, 'second')
  for (const [file, text] of [['new.ts', ''], ['../glacier-core/model.ts', '2'], ['node_modules/expo/index.js', '1'], ['.fc-web/farcooler_web.js', 'the core']]) {
    mkdirSync(join(t.app, file, '..'), { recursive: true })
    writeFileSync(join(t.app, file), text)
    await again(file)
  }
  assert.equal(readdirSync(t.opts.store).filter(f => f !== 'no-core').length, 1)
  await again('other arguments', ['export', '--platform', 'ios'])
  assert.equal((await again('a test build', ANDROID, { FC_TEST_BUILD: '1' })).test, '1')
  await again("expo's own settings", ANDROID, { EXPO_PUBLIC_A: '1' })
  assert.equal(readdirSync(t.opts.store).filter(f => f !== 'no-core').length, 4)
  // A setting that doesn't part two exports is not seen by either.
  await expoExport(ANDROID, out(), { ...t.opts, share: true, env: env(t, { FC_OTHER: '1' }) })
  assert.equal(t.exports(), last)
})

test('an export is not shared when a file changed while it ran', async () => {
  const t = tree()
  const touch = [...ANDROID, 'touch']
  await expoExport(touch, out(), { ...t.opts, share: true, env: env(t) })
  assert.deepEqual(readdirSync(t.opts.store).filter(f => f !== 'no-core'), [])
})

test('the tree counts every folder Metro watches', () => {
  const { watchFolders } = createRequire(import.meta.url)('../metro.config.js')
  const counted = ['.', ...BESIDE].map(dir => resolve(real, dir))
  for (const folder of watchFolders) assert.ok(folder === process.env.FC_WEB_DIR || counted.some(dir => folder === dir || folder.startsWith(dir + sep)), `${folder} is not in BESIDE (scripts/one-export.mjs)`)
})

test('no test or publish exports any other way', () => {
  assert.equal(WORKERS, 2)
  assert.equal(LOCK, process.platform === 'linux' && existsSync('/etc/machine-id') ? '/etc/machine-id' : '/etc/hosts')
  for (const dir of ['test', 'local']) {
    for (const file of readdirSync(join(real, dir)).filter(f => f.endsWith('.mjs'))) {
      assert.doesNotMatch(readFileSync(join(real, dir, file), 'utf8'), /expo['"],\s*['"]export|npx expo export[ '"]/, `${dir}/${file}: use expoExport (scripts/one-export.mjs)`)
    }
  }
})
