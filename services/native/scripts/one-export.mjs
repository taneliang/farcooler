// The one way the tests and local/publish.mjs run `expo export` (ov-2125).
// Metro starts a worker for nearly every core, and `node --test` runs files in
// parallel, so a few exports at once took carson's load to 68. Here:
//
// - One export runs at a time on a machine, whatever worktree or test asked,
//   with two workers. One that waits says what it waits for.
// - With `share`, an export of an unchanged tree is made once, and each caller
//   gets a copy of its own. Any change to a file Metro can read makes a new one.
//
// The turn is an flock on LOCK, which expo's own process holds too: the kernel
// gives it back when both have ended, however they end.
//
// A holder that is stopped (SIGSTOP, as the engine pauses an agent for a landing
// check) isn't waited for (ov-2193): it may be the check that waits, and the
// pause ends only when the check does. The next export takes a spare turn, and
// with every turn's holder stopped it runs beside them. So a .part in the store
// may be a paused export's, half written: each has its maker's process in its name.
//
// Who holds a turn isn't in /proc/locks: that names the python that took the lock, which has ended. Nor can one
// agent's view read another's open files (its own user namespace, under AppArmor). So expo names its turn on its
// command line, which every view can read (ov-2232). And a landing check that has waited PATIENCE runs without a turn.

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'

/// A file every process on the machine opens as the same one, only to read and to lock. Each command of an agent review
/// has its own empty /tmp, home, /run, /dev/shm and /var/tmp (crates/daemon's review_shell.rs), and another clone has
/// its own git folder; /etc is the machine's in all of them. macOS has no machine-id.
export const TURNS = ['/etc/machine-id', '/etc/hosts'].filter(existsSync)
export const LOCK = TURNS[0]
export const WORKERS = 2
/// Shared exports: in the ticket's build folder, which the engine clears, or this user's cache.
const STORE = join(process.env.FARCOOLER_BUILD_DIR || process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'farcooler-native-exports')
/// What Metro reads outside the app (metro.config.js's watchFolders; test/one-export.test.mjs compares them).
export const BESIDE = ['../glacier-core', '../web/src/client', '../../proto']
const DAY = 24 * 60 * 60 * 1000
const REMIND = 60 * 1000
const LOOK = 2 * 1000
/// How long a landing check waits for a turn, at most (lane-gate.py sets FARCOOLER_LANDING_CHECK).
const PATIENCE = process.env.FARCOOLER_LANDING_CHECK ? 5 * 60 * 1000 : Infinity
/// Node's own flag, before expo's script: a condition no package has, so it changes nothing but the command line.
const holding = turn => `--conditions=fc-export-turn:${turn}`

const say = line => console.error(`expo export: ${line}`)
const seconds = since => `${Math.round((Date.now() - since) / 1000)} s`

/// The arguments of the export local/publish.mjs makes an update from.
export const updateArgs = platform => ['export', '--platform', platform]

/// Runs `expo <args>` in `app` (an `export` or an `export:embed`, without its output flag) and leaves what it wrote in
/// the folder `to`; an `export:embed` writes page.js there. `lock` (a file, or the turns in order), `store` and
/// `patience` are for this file's own test.
export async function expoExport(args, to, { app = resolve(import.meta.dirname, '..'), env = process.env, share = false, lock = TURNS, store = STORE, patience = PATIENCE } = {}) {
  const what = `expo ${args.join(' ')} in ${app}`
  if (!share) return void await inTurn(lock, patience, what, (turn, path) => run(args, to, { app, env, turn, path, what }))

  mkdirSync(store, { recursive: true })
  env = { ...sharedEnv(env), ...withCore(app, env, store) }
  // Only the last tree's exports are kept, so the name starts with whose they are.
  const mine = `${digest(app)}-`
  const kept = () => { const tree = `${mine}${treeOf(app)}-`; return { tree, dir: join(store, `${tree}${digest(JSON.stringify([args, settings(env), coreOf(env)]))}`) } }
  const reuse = () => { const { dir } = kept(); if (!take(dir, to)) return false; say(`shared, nothing changed since it was made: ${what}`); return true }
  if (reuse()) return
  await inTurn(lock, patience, what, async (turn, path) => {
    if (reuse()) return // made while this one waited
    const { tree, dir } = kept()
    for (const name of readdirSync(store)) {
      // A .part whose maker has ended never finished. A paused one's is still being written.
      const maker = /\.(\d+)\.part$/.exec(name)?.[1]
      const old = () => Date.now() - (statSync(join(store, name), { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > DAY
      if (name.endsWith('.part') ? !(maker && alive(maker)) : (name.startsWith(mine) && !name.startsWith(tree)) || (/^\w+-\w+-\w+$/.test(name) && old())) drop(join(store, name))
    }
    const part = `${dir}.${process.pid}.part`
    await run(args, part, { app, env, turn, path, what })
    cpSync(part, to, { recursive: true })
    // A file changed while Metro read it: this caller has what it would have had, and no one else gets it.
    if (kept().dir !== dir) { say(`not shared, a file changed meanwhile: ${what}`); drop(part) }
    // One that ran beside a paused one may find the other's there already.
    else try { renameSync(part, dir) } catch (error) { if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error; drop(part) }
  })
}

/// Copies the export `dir` to `to`, if it is there for all of the copy. (`drop` renames before it removes.)
function take(dir, to) {
  if (!existsSync(dir)) return false
  try { cpSync(dir, to, { recursive: true }) } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (existsSync(dir)) return true
  rmSync(to, { recursive: true, force: true })
  return false
}
function drop(dir) {
  const gone = dir.endsWith('.part') ? dir : `${dir}.${process.pid}.part`
  // Two exports can be here at once, when one was paused: the other may have dropped it.
  if (gone !== dir) try { renameSync(dir, gone) } catch (error) { if (error.code === 'ENOENT') return; throw error }
  rmSync(gone, { recursive: true, force: true })
}
/// A stopped process is alive too.
function alive(pid) {
  try { process.kill(Number(pid), 0); return true } catch (error) { return error.code !== 'ESRCH' }
}

async function run(args, to, { app, env, turn, path, what }) {
  rmSync(to, { recursive: true, force: true })
  mkdirSync(to, { recursive: true })
  const output = args[0] === 'export:embed' ? ['--bundle-output', join(to, 'page.js')] : ['--output-dir', to]
  const started = Date.now()
  let said = ''
  // expo itself, not npx: its process then holds the turn, and ends with the signal meant for it.
  const child = spawn(process.execPath, [...(path ? [holding(path)] : []), join(app, 'node_modules/expo/bin/cli'), ...args, ...output, '--max-workers', String(WORKERS)], { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe', turn] })
  const stop = () => child.kill()
  process.once('exit', stop)
  try {
    for (const from of [child.stdout, child.stderr]) from.setEncoding('utf8').on('data', d => { said += d })
    const code = await new Promise((done, fail) => { child.once('error', fail); child.once('close', (c, signal) => done(c ?? signal)) })
    if (code !== 0) throw new Error(`${what} failed (${code}):\n${said}`)
  } finally {
    process.off('exit', stop)
  }
  say(`made in ${seconds(started)}: ${what}`)
}

// ---- The turn ---------------------------------------------------------------

/// Node has no flock. The lock is on the open file, not on the process that asked, so it is this process's once Python has ended.
const FLOCK = 'import fcntl, sys\ntry: fcntl.flock(3, fcntl.LOCK_EX | (fcntl.LOCK_NB if sys.argv[1] == "now" else 0))\nexcept BlockingIOError: sys.exit(75)'

/// Runs `work` holding a turn: the first one's, unless its holder is stopped, then the next's. With every holder
/// stopped, or after `patience` of waiting, `work` gets no turn and runs beside them.
async function inTurn(turns, patience, what, work) {
  const paths = [turns].flat()
  const until = Date.now() + patience
  for (const [i, path] of paths.entries()) {
    const fd = openSync(path, 'r')
    try {
      const now = spawnSync('python3', ['-c', FLOCK, 'now'], { stdio: ['ignore', 'ignore', 'pipe', fd], encoding: 'utf8' })
      if (now.status !== 0 && now.status !== 75) throw new Error(`no turn to export, python3 could not lock ${path}: ${now.error?.message ?? now.stderr}`)
      const passed = now.status === 75 && await wait(path, fd, until, what)
      if (!passed) return await work(fd, path)
      if (passed.late) {
        say(`this landing check has waited ${Math.round(patience / 1000)} s for a turn: running without one, beside ${passed.late}; next: ${what}`)
        break
      }
      say(`not waiting for ${passed.stopped}, which is stopped (paused): ${i + 1 < paths.length ? 'taking a spare turn' : 'running beside it'}; next: ${what}`)
    } finally {
      closeSync(fd)
    }
  }
  return await work('ignore')
}

/// Waits for `fd` to have the lock. Without the lock, gives `stopped`, the holder's name, once the holder is stopped,
/// or `late` at the time `until`.
async function wait(path, fd, until, what) {
  const first = holder(path)
  if (first?.stopped) return { stopped: first.name }
  const started = Date.now()
  const name = () => holder(path)?.name ?? 'another export on this machine'
  const tell = () => say(`waiting${Date.now() - started > 1000 ? `, ${seconds(started)} so far,` : ''} for ${name()} to end, as one runs at a time on a machine; next: ${what}`)
  tell()
  const again = setInterval(tell, REMIND)
  const child = spawn('python3', ['-c', FLOCK, 'wait'], { stdio: ['ignore', 'ignore', 'inherit', fd] })
  const stop = () => child.kill()
  process.once('exit', stop)
  let passed // why this one stops waiting
  const give = why => { passed = why; child.kill() }
  const look = setInterval(() => {
    const held = holder(path)
    if (held?.stopped) give({ stopped: held.name })
  }, LOOK)
  const late = until < Infinity ? setTimeout(() => give({ late: name() }), Math.max(0, until - Date.now())) : undefined
  try {
    const code = await new Promise((done, fail) => { child.once('error', fail); child.once('close', (c, signal) => done(c ?? signal)) })
    if (code === 0) return
    if (passed) return passed
    throw new Error(`no turn to export: waiting for ${path} ended with ${code}`)
  } finally {
    clearInterval(again)
    clearInterval(look)
    clearTimeout(late)
    process.off('exit', stop)
  }
}

/// The export that has the turn, and whether every process of it that can be told is stopped: the ones with the lock's
/// file open and locked, where this view may see that, and the expo that names the turn. Undefined where neither shows:
/// on macOS, and from inside a review, which sees no process but its own.
function holder(path) {
  const attempt = (read, otherwise) => { try { return read() } catch { return otherwise } } // a process that ended, or another view's
  const file = attempt(() => realpathSync(path))
  const locked = pid => attempt(() => readdirSync(`/proc/${pid}/fd`), []).some(fd =>
    attempt(() => readlinkSync(`/proc/${pid}/fd/${fd}`) === file && /^lock:.*FLOCK/m.test(readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8')), false))
  const found = attempt(() => readdirSync('/proc'), []).filter(pid => /^\d+$/.test(pid)).flatMap(pid => {
    const args = attempt(() => readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean), [])
    const cli = args.findIndex(arg => arg.endsWith('/node_modules/expo/bin/cli'))
    return (cli > 0 && args.includes(holding(path))) || locked(pid) ? [{ pid, args, cli }] : []
  })
  // T in /proc/<pid>/stat, after the name in its brackets.
  const stopped = found.length > 0 && found.every(({ pid }) => attempt(() => /^.*\) T /s.test(readFileSync(`/proc/${pid}/stat`, 'utf8')), false))
  // Its caller has the turn too, and alone before expo starts.
  const expo = found.find(({ cli }) => cli > 0)
  if (expo) return { stopped, name: `expo ${expo.args.slice(expo.cli + 1).join(' ').replace(/ --(output-dir|bundle-output) .*/, '')} in ${expo.args[expo.cli].replace(/\/node_modules\/expo\/bin\/cli$/, '')} (process ${expo.pid})` }
  return found[0] && { stopped, name: `the export of process ${found[0].pid}` }
}

// ---- What makes two exports the same ----------------------------------------

const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 16)

/// The settings an export reads: expo's own, and ours that a bundle is made by.
const READ = /^(EXPO_|METRO_|BABEL_|NODE_ENV$|NODE_OPTIONS$|CI$|FC_TEST_BUILD$|FC_WEB_DIR$)/
const settings = env => Object.entries(env).filter(([name]) => READ.test(name)).sort(([a], [b]) => (a < b ? -1 : 1))
/// A shared export sees no other setting of ours, so one that starts to matter can't make two different exports look alike.
const sharedEnv = env => Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('FC_') || READ.test(name)))

/// The core's files, when neither the app nor the caller has them. Its wasm needs a Rust build; the bundle around it is
/// the same without it.
const hasCore = app => existsSync(join(app, '.fc-web/farcooler_web.js'))
function withCore(app, env, store) {
  if (env.FC_WEB_DIR || hasCore(app)) return {}
  const dir = join(store, 'no-core')
  mkdirSync(dir, { recursive: true })
  for (const file of ['farcooler_web.js', 'bytes.js']) if (!existsSync(join(dir, file))) writeFileSync(join(dir, file), "export default ''\n")
  return { FC_WEB_DIR: dir }
}
const coreOf = env => (env.FC_WEB_DIR ? readdirSync(env.FC_WEB_DIR).sort().map(f => digest(readFileSync(join(env.FC_WEB_DIR, f)))) : [])

/// Every file an export of `app` could read: its source and what it imports beside it by content, the packages by size
/// and time.
function treeOf(app) {
  const hash = createHash('sha256').update(process.version)
  const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.', ...BESIDE.filter(dir => existsSync(join(app, dir)))], { cwd: app, encoding: 'utf8', maxBuffer: 1 << 26 })
  if (git.status !== 0) throw new Error(`can't tell what ${app} holds: ${git.stderr || git.error?.message}`)
  const read = name => { try { return readFileSync(join(app, name)) } catch (error) { if (error.code === 'ENOENT' || error.code === 'EISDIR') return ''; throw error } }
  const core = join(app, '.fc-web') // git ignores it, and the bundle holds it
  const files = [...new Set(git.stdout.split('\0').filter(Boolean)), ...(existsSync(core) ? readdirSync(core).map(f => join('.fc-web', f)) : [])]
  for (const name of files.sort()) hash.update(`${name}\0${digest(read(name))}\0`)
  const packages = join(app, 'node_modules')
  const found = readdirSync(packages, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && !f.parentPath.startsWith(join(packages, '.cache'))).map(f => join(f.parentPath, f.name)).sort()
  for (const file of found) { const { size, mtimeMs } = statSync(file); hash.update(`${relative(packages, file)}\0${size}\0${mtimeMs}\0`) }
  return hash.digest('hex').slice(0, 16)
}
