// What one hostile package in a release's export can reach (ov-2145, finding
// U-1 of reports/ov-1953/report.md): a process left with setsid, against the
// real signer on a real terminal. `control` runs the same attack on an export
// that is not kept apart, so a false below is the sandbox's doing.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { runApart, started } from '../local/apart.mjs'

const skip = process.platform === 'linux' ? false : 'a release is made on Linux alone'
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-apart-test-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const proof = how => new Promise((done, fail) => {
  const child = spawn('python3', [join(import.meta.dirname, 'sign-proof/run.py'), how], { stdio: ['ignore', 'pipe', 'pipe'] })
  const said = { out: '', err: '' }
  child.stdout.on('data', d => { said.out += d })
  child.stderr.on('data', d => { said.err += d })
  child.once('close', code => (code === 0 ? done(JSON.parse(said.out)) : fail(new Error(said.err))))
})

test('nothing a hostile export starts is alive when the owner is asked, and it reaches nothing of theirs', { skip }, async () => {
  assert.deepEqual(await proof('apart'), {
    signed: true, aliveAfterExport: false, openedOwnersTerminal: false, canRewriteSignMjs: false,
    sawOwnersProcesses: false, readOwnersHome: false, readKeyFile: false, reachedOwnersLocalhost: false, reachedOwnersAbstractSocket: false,
  })
})

test('the same attack succeeds on an export that is not kept apart', { skip }, async () => {
  const { signed, ...reached } = await proof('control')
  assert.deepEqual(new Set(Object.values(reached)), new Set([true]), JSON.stringify(reached))
})

let made = 0
/// Runs `code` as an export, and answers what it printed.
async function inside(code, { signal = new AbortController().signal, onLine = () => {} } = {}) {
  const box = join(scratch, `${++made}`)
  mkdirSync(box)
  writeFileSync(join(box, 'code.mjs'), code)
  const lines = []
  const said = []
  let failed = null
  await runApart(['/work/code.mjs'], { box, checkout: box, signal, say: l => said.push(l), line: l => { lines.push(l); onLine(l) } }).catch(error => { failed = error.message })
  return { box, lines, said, failed }
}

test('its way out goes to the package registries alone', { skip }, async () => {
  const { lines, said } = await inside(`
    import { request } from 'node:http'
    for (const path of ['example.com:443', 'registry.npmjs.org:22', 'registry.npmjs.org.example.com:443', '127.0.0.1:443']) {
      const { hostname, port } = new URL(process.env.HTTPS_PROXY)
      console.log(await new Promise(done => request({ hostname, port, path, method: 'CONNECT' }).once('connect', r => done(r.statusCode)).once('error', done).end()))
    }`)
  assert.deepEqual(lines, ['403', '403', '403', '403'])
  assert.equal(said.length, 4)
})

test('writes to its own folder and nowhere else', { skip }, async () => {
  const { box, lines } = await inside(`
    import { writeFileSync } from 'node:fs'
    for (const dir of ['/work', '/usr', '/etc', '/tools/node/bin', '/apart', '/']) { try { writeFileSync(dir + '/mine', ''); console.log(dir) } catch {} }`)
  assert.deepEqual(lines, ['/work'])
  assert.ok(existsSync(join(box, 'mine')))
})

test('an export that fails or is stopped leaves nothing either', { skip }, async () => {
  // A file it keeps writing: it stands still once nothing is alive.
  const beats = `
    import { spawn } from 'node:child_process'
    import { existsSync } from 'node:fs'
    spawn(process.execPath, ['-e', 'setInterval(() => require("fs").appendFileSync("/work/beat", "."), 5)'], { detached: true, stdio: 'ignore' }).unref()
    while (!existsSync('/work/beat')) await new Promise(done => setTimeout(done, 10))
    console.log('beating')`
  const stop = new AbortController()
  const runs = [
    [await inside(`${beats}\nprocess.exit(3)`), /the export failed \(3\)/],
    [await inside(`${beats}\nsetInterval(() => {}, 1000)`, { signal: stop.signal, onLine: () => stop.abort() }), /stopped/],
  ]
  const sizes = runs.map(([{ box }]) => statSync(join(box, 'beat')).size)
  await new Promise(done => setTimeout(done, 300))
  for (const [i, [{ box, failed }, why]] of runs.entries()) {
    assert.match(failed, why)
    assert.equal(statSync(join(box, 'beat')).size, sizes[i])
  }
})

// add_key, request_key and keyctl, each with its own error where the kernel takes the call: keyctl answers the user's keyring.
const KEYS = `
import ctypes, os
libc = ctypes.CDLL(None, use_errno=True)
for n in ((217, 218, 219) if os.uname().machine == 'aarch64' else (248, 249, 250)):
    ctypes.set_errno(0)
    libc.syscall(ctypes.c_long(n), ctypes.c_long(0), ctypes.c_long(-4), ctypes.c_long(0), ctypes.c_long(0), ctypes.c_long(0))
    print(ctypes.get_errno() == 1)`

test("can make no call for the kernel's keyrings, where the owner's are in reach", { skip }, async () => {
  assert.deepEqual(spawnSync('python3', ['-c', KEYS], { encoding: 'utf8' }).stdout.trim().split('\n'), ['False', 'False', 'False'])
  const { lines } = await inside(`
    import { spawnSync } from 'node:child_process'
    console.log(spawnSync('python3', ['-c', ${JSON.stringify(KEYS)}], { encoding: 'utf8' }).stdout.trim())`)
  assert.deepEqual(lines, ['True', 'True', 'True'])
})

test("holds no file the owner's shell had open", { skip }, () => {
  const box = join(scratch, 'fds')
  mkdirSync(box)
  writeFileSync(join(scratch, 'open-secret'), '')
  writeFileSync(join(box, 'code.mjs'), "import { readdirSync, readlinkSync } from 'node:fs'\nfor (const fd of readdirSync('/proc/self/fd')) try { console.log(readlinkSync('/proc/self/fd/' + fd)) } catch {}")
  const fd = openSync(join(scratch, 'open-secret'), 'r')
  const code = `
    const { readdirSync, readlinkSync } = await import('node:fs')
    const { runApart } = await import(${JSON.stringify(join(import.meta.dirname, '../local/apart.mjs'))})
    console.log('outside', readlinkSync('/proc/self/fd/50'))
    await runApart(['/work/code.mjs'], { box: ${JSON.stringify(box)}, checkout: ${JSON.stringify(box)}, say: console.log, line: l => console.log('inside', l), signal: new AbortController().signal })`
  const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe', ...Array(47).fill('ignore'), fd], encoding: 'utf8' })
  closeSync(fd)
  assert.match(stdout, /^outside .*open-secret$/m, stderr)
  assert.match(stdout, /^inside pipe:/m)
  assert.doesNotMatch(stdout, /^inside .*open-secret/m)
})

test('a stop before it has begun means that it never begins', { skip }, async () => {
  const stop = new AbortController()
  const run = inside("import { writeFileSync } from 'node:fs'; writeFileSync('/work/ran', '')", { signal: stop.signal })
  stop.abort()
  const { box, failed } = await run
  assert.equal(failed, 'stopped')
  assert.ok(!existsSync(join(box, 'ran')))
})

test('a process whose first thread has ended is alive while another runs', { skip }, async () => {
  // SYS_exit ends the calling thread alone.
  const child = spawn('python3', ['-c', `
import ctypes, os, threading, time
threading.Thread(target=time.sleep, args=(30,)).start()
ctypes.CDLL(None).syscall(93 if os.uname().machine == 'aarch64' else 60, 0)`], { stdio: 'ignore' })
  const ended = new Promise(done => child.once('exit', done))
  try {
    for (let tries = 0; !/\) Z/.test(readFileSync(`/proc/${child.pid}/stat`, 'utf8')); tries++) {
      assert.ok(tries < 500, 'its first thread never ended')
      await new Promise(done => setTimeout(done, 10))
    }
    assert.notEqual(started(child.pid), null)
  } finally { child.kill('SIGKILL') }
  await ended
  assert.equal(started(child.pid), null)
})

test('cannot hold the signer up with its output left on the proxy', { skip, timeout: 20_000 }, async () => {
  const { failed } = await inside(`
    import { spawnSync } from 'node:child_process'
    spawnSync('python3', ['-c', ${JSON.stringify(`
import array, socket
s = socket.socket(socket.AF_UNIX)
s.connect('/apart/proxy')
s.sendall(b'CONNECT example.com:443 HTTP/1.1\\r\\n\\r\\n')
s.recv(100)
s.setblocking(False)
try:
    while True: s.sendmsg([b'x' * 1000], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array('i', [1, 2]))])
except OSError: pass`)}], { stdio: 'inherit' })`)
  assert.equal(failed, null)
})
