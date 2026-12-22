// native.yml's Page lock step (ov-2046), its own commands, against a stand-in
// phone (stand-in-phone.mjs): it passes a phone that stops every try, and fails
// one that lets a navigation, a website fetch or a sibling file read through.
// The phone is not real, so this says nothing about the lock itself: that is
// the step's run in CI.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, test } from 'node:test'

const app = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-lock-walk-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const bin = join(scratch, 'bin')
mkdirSync(bin)
writeFileSync(join(bin, 'adb'), `#!/bin/sh\nexec "${process.execPath}" --no-warnings "${join(app, 'test/stand-in-phone.mjs')}" "$@"\n`)
chmodSync(join(bin, 'adb'), 0o755)

/// The step as native.yml has it, and the commands it runs.
const step = /^ {6}- name: Page lock\n(?: {8}.*\n|\n)+/m.exec(readFileSync(join(app, '../../.github/workflows/native.yml'), 'utf8'))?.[0]
const commands = step?.split(/^ {8}run: \|\n/m)[1]?.replace(/^ {10}/gm, '')

const freePort = () => new Promise(done => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)) }) })
const run = (command, args, env) => new Promise((done, fail) => {
  const child = spawn(command, args, { cwd: app, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  for (const from of [child.stdout, child.stderr]) from.on('data', d => { said += d })
  child.once('error', fail)
  child.once('close', code => done({ code, said }))
})

// Publishing bundles the app, which needs the core's files to be there, not to work (npm run core makes the real ones).
const core = {}
if (!existsSync(join(app, '.fc-web/farcooler_web.js'))) {
  core.FC_WEB_DIR = join(scratch, 'fc-web')
  mkdirSync(core.FC_WEB_DIR)
  for (const file of ['farcooler_web.js', 'bytes.js']) writeFileSync(join(core.FC_WEB_DIR, file), "export default ''\n")
}

let runs = 0
/// Runs the step on a phone that `lets` something out, as Actions runs it (`bash -e`), and then the job's summary.
async function walk(lets, { update = false } = {}) {
  const temp = join(scratch, `run-${++runs}`)
  mkdirSync(join(temp, 'walk'), { recursive: true })
  writeFileSync(join(temp, 'timing.json'), '{}')
  if (update) {
    mkdirSync(join(temp, 'throwaway-update-key'))
    writeFileSync(join(temp, 'throwaway-update-key/private-key.pem'), generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }))
  }
  const { code, said } = await run('bash', ['-e', '-c', commands], {
    ...core, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: temp, GITHUB_ENV: join(temp, 'env'), LAST: '0', FC_TEST_BUILD: '1', FC_UPDATE_SIGNING_KEY: '',
    LOCAL_PORT: String(await freePort()), LOCK_WAIT: '5', UPDATE_SETTLE: '0', PHONE_STATE: join(temp, 'phone.json'), PHONE_LETS: JSON.stringify(lets),
  })
  const summary = (await run(process.execPath, ['scripts/android-summary.mjs', join(temp, 'walk')], { RUNNER_TEMP: temp })).said
  return { code, said, summary, lapped: existsSync(join(temp, 'env')) }
}

test('the step runs the walk, and nothing lets the job pass without it', () => {
  assert.match(commands, /^scripts\/lock-walk\.sh /m)
  assert.doesNotMatch(step, /continue-on-error|\|\| *true/)
})

describe('the step on a stand-in phone', { concurrency: 4 }, () => {
  test('passes when every try is stopped', async () => {
    const { code, said, summary, lapped } = await walk({})
    assert.equal(code, 0, said)
    assert.equal(said.match(/^stopped /gm).length, 14)
    assert.match(said, /^walked$/m)
    assert.ok(lapped)
    assert.match(summary, /installed build's pages\*\*: 14 of 14 tries stopped$/m)
  })

  for (const [name, lets, why] of [
    ['a navigation to a website', { out: 'navigate to a website', reaches: 'navigate' }, /^reached the computer: \/lock\/navigate$/m],
    ['a navigation to the file beside the page', { out: 'navigate to the file beside it' }, /^10 tries of 14$/m],
    ['a website fetch', { out: 'fetch a website' }, /^got out: fetch a website$/m],
    ['a fetch that arrived, whatever the page says of it', { out: 'fetch the computer', reaches: 'fetch' }, /^reached the computer: \/lock\/fetch$/m],
    ['a read of the file beside the page', { out: 'fetch the file beside it' }, /^got out: fetch the file beside it$/m],
    ['a try that was only slow', { slow: 'XHR the file beside it' }, /^only slow, not refused: XHR the file beside it$/m],
    ['a lost page that is never replaced', { lost: true }, /^no 'lock: page' #2 in time$/m],
  ]) {
    test(`fails on ${name}`, async () => {
      const { code, said, summary, lapped } = await walk(lets)
      assert.notEqual(code, 0, said)
      assert.match(said, why)
      assert.doesNotMatch(said, /^walked$/m)
      assert.equal(lapped, false)
      assert.match(summary, /installed build's pages\*\*: .*\*\*failed\*\*/)
    })
  }

  // The second go, on a signed update it really publishes.
  test('fails on a file read from an update\'s page alone', async () => {
    const { code, said, summary } = await walk({ out: 'fetch the file beside it', updated: true }, { update: true })
    assert.notEqual(code, 0, said)
    assert.match(said, /^got out: fetch the file beside it$/m)
    assert.match(summary, /installed build's pages\*\*: 14 of 14 tries stopped$/m)
    assert.match(summary, /an update's pages\*\*: 13 of 14 tries stopped; \*\*failed\*\*/)
  })
})
