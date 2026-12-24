// What one hostile package in a release's export can reach (ov-2145, finding
// U-1 of reports/ov-1953/report.md): a process left with setsid, against the
// real signer on a real terminal. `control` runs the same attack on an export
// that is not kept apart, so a false below is the sandbox's doing.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { runApart } from '../local/apart.mjs'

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
