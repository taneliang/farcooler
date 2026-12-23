// The orchestrator pane's device walk (scripts/pane-device-shots.sh, which
// native.yml's Android job runs on its emulator) against a stand-in phone
// (stand-in-pane-phone.mjs) and the real local test setup (ov-2066): it takes its
// screenshots with nothing over the pane, and fails in time, saying why, when the
// pane doesn't open. Whether the app opens its pane is the job's run in CI.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, test } from 'node:test'

const app = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-pane-walk-'))
after(() => rmSync(scratch, { recursive: true, force: true }))
const bin = join(scratch, 'bin')
mkdirSync(bin)
writeFileSync(join(bin, 'adb'), `#!/bin/sh\nexec "${process.execPath}" --no-warnings "${join(app, 'test/stand-in-pane-phone.mjs')}" "$@"\n`)
chmodSync(join(bin, 'adb'), 0o755)

const APP = 'dev.farcooler.spike.test'
const SYSTEM_UI = 'com.android.systemui'
const SIZES = { phone: [411, 914], tablet: [800, 1280] }
const SHOTS = { phone: ['needs', 'pane-read', 'pane-sent', 'pane-landscape'], tablet: ['upright-read', 'upright-sent', 'landscape'] }

const freePort = () => new Promise(done => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)) }) })
let runs = 0
/// Runs the walk on a phone or tablet that is `is` (stand-in-pane-phone.mjs).
async function walk(form, is = {}) {
  const out = join(scratch, `run-${++runs}`)
  mkdirSync(out)
  const LOCAL_PORT = String(await freePort())
  const server = spawn(process.execPath, ['local/server.mjs', '--port', LOCAL_PORT], { cwd: app, stdio: 'ignore' })
  try {
    for (let n = 0; n < 100 && !await fetch(`http://127.0.0.1:${LOCAL_PORT}/log`).then(r => r.ok, () => false); n++) await new Promise(done => setTimeout(done, 100))
    const child = spawn('bash', ['scripts/pane-device-shots.sh', 'android', 'http://127.0.0.1:1/#token', out, form], {
      cwd: app, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, LOCAL_PORT, PHONE_STATE: join(out, 'phone.json'), PHONE_IS: JSON.stringify({ size: SIZES[form], ...is }),
        PANE_SETTLE: '0', PANE_WAIT: '4', CONNECT_WAIT: '4', DIALOG_WAIT: is.stuck ? '4' : '30', TAP_WAIT: '4',
      },
    })
    let said = ''
    for (const from of [child.stdout, child.stderr]) from.on('data', d => { said += d })
    const code = await new Promise((done, fail) => { child.once('error', fail); child.once('close', done) })
    const shots = Object.fromEntries(SHOTS[form].map(name => [name, join(out, `android-${form}-${name}.png`)]).filter(([, path]) => existsSync(path)).map(([name, path]) => [name, JSON.parse(readFileSync(path, 'utf8'))]))
    return { code, said, shots, phone: JSON.parse(readFileSync(join(out, 'phone.json'), 'utf8')) }
  } finally { server.kill() }
}
/// Every screenshot is there, nothing covers one, the pane is in each but a phone's first, and the last is on its side.
function assertShots(form, { code, said, shots }) {
  assert.equal(code, 0, said)
  assert.deepEqual(Object.keys(shots), SHOTS[form])
  for (const [name, shot] of Object.entries(shots)) {
    const turned = name.endsWith('landscape')
    assert.deepEqual(shot, { size: turned ? [...SIZES[form]].reverse() : SIZES[form], pane: name !== 'needs', covered: null }, name)
  }
}

describe('the pane walk on a stand-in phone', { concurrency: 4 }, () => {
  for (const form of ['phone', 'tablet']) {
    test(`takes a ${form}'s screenshots, upright and landscape`, async () => assertShots(form, await walk(form)))

    test(`answers a dialog that was up before the ${form}'s walk with Wait, never Close app`, async () => {
      const run = await walk(form, { hung: [SYSTEM_UI, 'com.android.launcher3'] })
      assertShots(form, run)
      assert.match(run.said, /^answered Android's "com\.android\.systemui isn't responding" with Wait$/m)
      assert.equal(run.phone.asked.some(call => call.endsWith('input tap 50 20')), false)
    })

    test(`stops a dialog that would come during the ${form}'s walk`, async () => assertShots(form, await walk(form, { later: SYSTEM_UI })))

    test(`fails when the ${form}'s pane does not open`, async () => {
      const { code, said, shots } = await walk(form, { deaf: true })
      assert.equal(code, 1, said)
      assert.match(said, form === 'phone' ? /^the pane did not open and read its thread: no 'runner: thread' .* in 4 s$/m : /^the pane is not docked: no 'runner: dock' .* in 4 s$/m)
      assert.deepEqual(Object.keys(shots), form === 'phone' ? ['needs'] : [])
    })
  }

  test('fails when the app never reaches the runner', async () => {
    const { code, said } = await walk('phone', { away: true })
    assert.equal(code, 1, said)
    assert.match(said, /^the app did not reach the runner: /m)
  })

  test('fails on a dialog that will not go', async () => {
    const { code, said } = await walk('tablet', { hung: [SYSTEM_UI], stuck: true })
    assert.equal(code, 1, said)
    assert.match(said, /^Android's "com\.android\.systemui isn't responding" dialog won't go away$/m)
  })

  test("leaves the app's own dialog up, and fails on it", async () => {
    const { code, said, phone } = await walk('tablet', { hung: [APP] })
    assert.equal(code, 1, said)
    assert.match(said, /^the app isn't responding: /m)
    assert.deepEqual(phone.dialogs, [APP])
  })
})

test('a pane that does not open is told within two minutes', () => {
  const script = readFileSync(join(app, 'scripts/pane-device-shots.sh'), 'utf8')
  const wait = Number(/^pane_wait=\$\{PANE_WAIT:-(\d+)\}$/m.exec(script)?.[1])
  assert.ok(wait > 60 && wait < 120, String(wait))
})
