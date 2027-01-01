// How long the message box takes to fit its words after the last key (ov-2333): the app's own timing
// (modules/fc-device/ios/TypedLook.swift), which scripts/ios-frame's testTheBoxGrows judges. A box that hasn't begun to shrink is
// as still as one that is done, and was said to have taken no time. Needs a Swift compiler, as test/crash-swift.test.mjs does.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC ?? (process.platform === 'darwin' && (process.env.CI || spawnSync('swiftc', ['--version']).status === 0) ? 'swiftc' : null)

test('a box that shrinks late is timed to when it is one line, however late it begins', { skip: !swiftc && 'needs a Swift compiler' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-typed-'))
  try {
    const check = join(scratch, 'check')
    execFileSync(swiftc, ['-swift-version', '5', '-o', check, join(app, 'modules/fc-device/ios/TypedLook.swift'), join(app, 'test/typed-look-check/main.swift')], { stdio: 'inherit' })
    const run = (...asked) => execFileSync(check, asked, { encoding: 'utf8' }).trim().split('\n').map(line => JSON.parse(line))

    for (const how of ['', 'steps:']) for (const late of [0, 0.2, 0.55, 0.8, 1.8, 4.5]) {
      const all = run(`${how}${late}`)[0], what = `${how}${late}: ${JSON.stringify(all)}`
      assert.equal(all.length, 1, what)
      const [{ keys, typing, after, left, tall, at }] = all
      assert.ok(Math.abs(after - late) < 0.02, what)
      assert.ok(Math.abs(at - after - 0.6) < 0.05, what) // once it has been still
      assert.deepEqual([keys, Math.round(typing * 100), left, tall], [10, 45, 0, 44], what)
    }
    // One that is never one line again, and one whose own height isn't known, are late, and not in time.
    for (const how of ['never', 'steps:never', 'unrested:0.2']) {
      const all = run(how)[0], what = `${how}: ${JSON.stringify(all)}`
      assert.equal(all.length, 1, what)
      assert.ok(all[0].after >= 5 && all[0].after < 5.1, what)
    }
    // With words left, it is over when the box is still.
    const [words] = run('words:0.3')[0]
    assert.ok(Math.abs(words.after - 0.3) < 0.02 && words.left === 9 && words.tall === 64, JSON.stringify(words))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
