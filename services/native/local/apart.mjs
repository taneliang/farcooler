// Where a release's export runs (ov-2145): apart from the machine that signs
// it. The export runs hundreds of packages' code, minutes before the owner
// types the update key's passphrase, so any of it could be hostile. It gets, by
// bubblewrap (`bwrap`):
//
// - Files: one folder of its own, as /work. Of the machine it sees /usr, a few
//   files of /etc and the build tools, all read-only. The owner's home, checkout, key
//   and /tmp aren't there to open.
// - Processes: its own pid namespace. It can't see or signal the owner's, and
//   when it ends the kernel kills all that is left in it, `setsid` or not.
// - Terminal: none, and a /dev without the owner's.
// - Network: its own, with nothing on it. That also keeps it from the owner's
//   localhost and from abstract sockets, such as an X server's. The only way
//   out is a proxy here that connects to the package registries, HOSTS, alone.
//   Others share their CDN, so hostile code could still send out what it has.
// - Kernel keyrings: no call for them. No namespace covers the owner's.
//
// Only Linux has this. Anywhere else it refuses: there is no weaker way to run.

import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

const BWRAP = '/usr/bin/bwrap'
/// Node passes on what this process was itself started with above the first few
/// descriptors, so this closes all but the export's own, then becomes bwrap.
const PYTHON = '/usr/bin/python3'
const CLOSE_REST = 'import os, signal, sys\nos.closerange(5, 2**31 - 1)\nsignal.signal(signal.SIGPIPE, signal.SIG_DFL)\nos.execv(sys.argv[1], sys.argv[1:])'
/// Per processor: its name to seccomp, and the first and last of add_key, request_key and keyctl.
const KEY_CALLS = { x64: [0xC000003E, 248, 250], arm64: [0xC00000B7, 217, 219] }
/// The export's own folder, as it sees it.
export const WORK = '/work'
/// Where the packages come from. The lockfiles hold every package's hash.
export const HOSTS = ['registry.npmjs.org', 'index.crates.io', 'static.crates.io']

/// Refuses a machine that can't keep an export apart, before anything is made.
export function canRunApart(platform = process.platform) {
  if (platform !== 'linux') throw new Error(`a release is signed on Linux, not ${platform}: only there can the export be kept from the key (README.md, "How a release signs")`)
  if (!KEY_CALLS[process.arch]) throw new Error(`a release is not signed on ${process.arch}: the export could reach the kernel's keyrings there`)
  if (!existsSync(PYTHON)) throw new Error(`the export needs ${PYTHON} (README.md, "How a release signs")`)
  if (!existsSync(BWRAP)) throw new Error(`the export needs ${BWRAP} to be kept from the key: install bubblewrap (README.md, "How a release signs")`)
}

/// The seccomp program that refuses the keyring calls (EPERM), and every call made as another architecture (i386, x32),
/// which numbers them otherwise.
function keyringFilter() {
  const [arch, first, last] = KEY_CALLS[process.arch]
  const LOAD = 0x20, EQUAL = 0x15, AT_LEAST = 0x35, ABOVE = 0x25, RETURN = 0x06
  const program = [ // [code, skip if true, skip if false, value]
    [LOAD, 0, 0, 4], [EQUAL, 0, 4, arch],
    [LOAD, 0, 0, 0], [AT_LEAST, 2, 0, 0x40000000], [AT_LEAST, 0, 2, first], [ABOVE, 1, 0, last],
    [RETURN, 0, 0, 0x00050001], [RETURN, 0, 0, 0x7fff0000],
  ]
  const bytes = Buffer.alloc(program.length * 8)
  for (const [i, [code, yes, no, value]] of program.entries()) {
    bytes.writeUInt16LE(code, i * 8); bytes.writeUInt8(yes, i * 8 + 2); bytes.writeUInt8(no, i * 8 + 3); bytes.writeUInt32LE(value, i * 8 + 4)
  }
  return bytes
}

/// The export's environment, whole: nothing of the owner's is passed on.
export const apartEnv = () => ({
  PATH: '/tools/node/bin:/tools/rust/bin:/tools/binaryen/bin:/usr/bin:/bin', HOME: `${WORK}/home`, LANG: 'C.UTF-8',
  CI: '1', EXPO_NO_TELEMETRY: '1',
  TMPDIR: `${WORK}/tmp`, CARGO_HOME: `${WORK}/cargo`, FARCOOLER_TOOL_CACHE: `${WORK}/tools`,
})

const found = path => { try { return realpathSync(path) } catch { return null } }
const onPath = name => (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => found(join(dir, name))).find(Boolean) ?? null

/// Where the Rust that the checkout's rust-toolchain names is, or null if it names none or it isn't installed.
/// The commit wrote that file, and rustup would run a program of the commit's for it ("/proc/self/cwd/x"), out here
/// as the owner. So rustup never sees the checkout: it is asked for a plain version alone, from /, and installs nothing.
function rustSysroot(checkout, say) {
  const file = join(checkout, 'rust-toolchain')
  const stat = path => lstatSync(path, { throwIfNoEntry: false })
  if (stat(`${file}.toml`)) throw new Error('the commit has a rust-toolchain.toml: a release takes its Rust from a plain version in rust-toolchain alone')
  const is = stat(file)
  if (!is) return null
  // A link or a device would be read out here too.
  const version = is.isFile() && is.size < 100 ? readFileSync(file, 'utf8').trim() : ''
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("the commit's rust-toolchain is not a plain version, such as 1.100.1")
  try {
    return execFileSync('rustc', [`+${version}`, '--print', 'sysroot'], { cwd: '/', env: { ...process.env, RUSTUP_AUTO_INSTALL: '0' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    say(`Rust ${version} isn't installed here by rustup, so the export won't find it`)
    return null
  }
}

/// The mounts that show the build tools under /tools. They are often in the
/// owner's home, so each is its own few files, never the folder they are in. A
/// tool that isn't installed is left out: the export says what it can't find.
function tools(checkout, say) {
  const mounts = []
  const show = (from, to) => { if (from && existsSync(from)) mounts.push('--ro-bind', from, to) }

  const node = realpathSync(process.execPath)
  show(node, '/tools/node/bin/node')
  const npm = found(join(dirname(dirname(node)), 'lib/node_modules/npm')) ?? found(join(dirname(dirname(process.execPath)), 'lib/node_modules/npm'))
  if (npm) {
    show(npm, '/tools/node/lib/node_modules/npm')
    for (const name of ['npm', 'npx']) mounts.push('--symlink', `../lib/node_modules/npm/bin/${name}-cli.js`, `/tools/node/bin/${name}`)
  }
  // The toolchain itself: rustup stays outside.
  const rust = rustSysroot(checkout, say)
  if (rust) for (const dir of ['bin', 'lib', 'libexec']) show(join(rust, dir), `/tools/rust/${dir}`)
  const wasmOpt = onPath('wasm-opt')
  if (wasmOpt) {
    show(wasmOpt, '/tools/binaryen/bin/wasm-opt')
    show(found(join(dirname(dirname(wasmOpt)), 'lib/libbinaryen.so')), '/tools/binaryen/lib/libbinaryen.so')
  }
  // Homebrew's programs find their libraries by Homebrew's own path.
  const brews = new Set([node, wasmOpt].map(path => path?.match(/^(.+)\/Cellar\//)?.[1]).filter(Boolean))
  for (const brew of brews) for (const dir of ['Cellar', 'opt', 'lib']) show(join(brew, dir), join(brew, dir))
  return mounts
}

/// The machine's own programs and libraries, and no more of /etc than they need.
function system(passwd) {
  const mounts = ['--ro-bind', '/usr', '/usr']
  for (const dir of ['/bin', '/sbin', '/lib', '/lib32', '/lib64']) {
    if (!existsSync(dir)) continue
    if (lstatSync(dir).isSymbolicLink()) mounts.push('--symlink', readlinkSync(dir), dir)
    else mounts.push('--ro-bind', dir, dir)
  }
  // machine-id is the lock that lets one export run at a time (scripts/one-export.mjs).
  for (const path of ['/etc/alternatives', '/etc/ld.so.cache', '/etc/ssl/certs', '/etc/pki/tls/certs', '/etc/pki/ca-trust', '/etc/machine-id']) mounts.push('--ro-bind-try', path, path)
  return [...mounts, '--ro-bind', passwd, '/etc/passwd']
}

/// The one way out: a CONNECT proxy on the socket `path`, to HOSTS alone.
async function openProxy(path, say) {
  const sockets = new Set()
  const keep = socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => socket.destroy()) }
  const refused = new Set()
  const server = createServer((_request, response) => response.writeHead(403).end())
  server.on('connection', keep)
  server.on('connect', (request, socket, head) => {
    const host = HOSTS.find(name => request.url === `${name}:443`)
    if (!host) {
      if (refused.size < 20 && !refused.has(request.url)) { refused.add(request.url); say(`the export asked for ${request.url}, and was refused`) }
      return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    }
    const out = connect(443, host, () => { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); out.write(head); out.pipe(socket).pipe(out) })
    keep(out)
    out.once('close', () => socket.destroy())
    socket.once('close', () => out.destroy())
  })
  await new Promise((done, fail) => { server.once('error', fail); server.listen(path, done) })
  return () => { server.close(); for (const socket of sockets) socket.destroy() }
}

/// When the process `pid` started, or null once it has ended. A zombie has
/// ended, unless it has threads left: then only its first one has.
export function started(pid) {
  let stat
  try { stat = readFileSync(`/proc/${pid}/stat`, 'utf8') } catch { return null }
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  return 'ZX'.includes(fields[0]) && Number(fields[17]) <= 1 ? null : fields[19]
}

/// Kills the namespace whose first process is `pid`, and waits for that: the
/// kernel lets the first process end only after every other one in it has.
async function endAll(pid, born) {
  const alive = () => born !== null && started(pid) === born
  for (let tries = 0; alive(); tries++) {
    if (tries === 1000) throw new Error('something the export started is still running; nothing was signed')
    try { process.kill(pid, 'SIGKILL') } catch { /* it just ended */ }
    await sleep(10)
  }
}

/// Runs `node <args>` apart. `box` is a folder it may write, as /work; `args`
/// name files as it sees them. `line` gets each line it prints. Resolves once
/// it has ended well and nothing it started is alive; throws otherwise, and
/// only after the same.
export async function runApart(args, { box, checkout, line, say, signal }) {
  canRunApart()
  if (signal.aborted) throw new Error('stopped')
  for (const dir of ['home', 'tmp']) mkdirSync(join(box, dir), { recursive: true })
  // Outside the box, so the export can't replace them. A socket's path must be short.
  const own = mkdtempSync(join(tmpdir(), 'fc-apart-'))
  let closeProxy = () => {}
  let filter
  try {
    const passwd = join(own, 'passwd')
    writeFileSync(passwd, `export:x:${process.getuid()}:${process.getgid()}::${WORK}/home:/bin/sh\n`)
    closeProxy = await openProxy(join(own, 'proxy'), say)
    writeFileSync(join(own, 'filter'), keyringFilter())
    filter = openSync(join(own, 'filter'), 'r')
    if (signal.aborted) throw new Error('stopped')
    const child = spawn(PYTHON, ['-I', '-c', CLOSE_REST, BWRAP,
      '--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--info-fd', '3', '--seccomp', '4',
      ...system(passwd), ...tools(checkout, say),
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
      '--ro-bind', join(own, 'proxy'), '/apart/proxy', '--ro-bind', join(import.meta.dirname, 'apart-inside.mjs'), '/apart/inside.mjs',
      '--bind', box, WORK, '--chdir', WORK, '--remount-ro', '/',
      '--', '/tools/node/bin/node', '/apart/inside.mjs', ...args,
    ], { env: apartEnv(), cwd: '/', stdio: ['ignore', 'pipe', 'pipe', 'pipe', filter] })
    // Its first process, as this side numbers it. bwrap writes this before it runs anything.
    let first = null
    let info = ''
    child.stdio[3].setEncoding('utf8').on('data', text => {
      info += text
      const pid = first === null && Number(info.match(/"child-pid":\s*(\d+)/)?.[1])
      if (pid) first = { pid, born: started(pid) }
    })
    const told = new Promise(done => child.stdio[3].once('close', done))
    const stop = () => child.kill('SIGKILL')
    signal.addEventListener('abort', stop)
    const printed = Promise.all([child.stdout, child.stderr].map(stream => new Promise(done => createInterface({ input: stream }).on('line', line).once('close', done))))
    let code
    try {
      // `exit`, not `close`: something it left running could hold the pipes open.
      code = await new Promise((done, fail) => { child.once('error', fail); child.once('exit', (c, s) => done(c ?? s)) })
      await told
    } finally {
      signal.removeEventListener('abort', stop)
      if (first) await endAll(first.pid, first.born)
    }
    // No one is left to write, so this ends, and no line comes after the owner is asked. The proxy goes first: the
    // export could have left copies of its output's descriptors unread on that socket, which would hold the pipes open.
    closeProxy()
    await printed
    if (signal.aborted) throw new Error('stopped')
    if (code !== 0) throw new Error(`the export failed (${code})`)
    if (!first) throw new Error('bwrap did not say what it started; nothing was signed')
  } finally {
    closeProxy()
    if (filter !== undefined) closeSync(filter)
    rmSync(own, { recursive: true, force: true })
  }
}

/// The files an export left under `root`, as relative paths. It refuses anything
/// but plain files and folders: a link would be followed on this side, where
/// the owner's files are.
export function plainFiles(root) {
  const files = new Set()
  const walk = under => {
    for (const entry of readdirSync(join(root, under), { withFileTypes: true })) {
      const path = join(under, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) files.add(path)
      else throw new Error(`the export left something that is not a plain file: ${JSON.stringify(path)}`)
    }
  }
  // `root` itself is in the box, so the export could have replaced it.
  if (!lstatSync(root).isDirectory()) throw new Error('the export replaced its folder')
  walk('')
  return files
}
