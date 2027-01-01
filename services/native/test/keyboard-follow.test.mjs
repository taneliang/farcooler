// The message box with the keyboard in the chat (ov-2333): the app's own view (modules/fc-device/ios/KeyboardFollow.swift), on
// stand-ins for UIKit and Core Animation, judged as testTheBoxRises judges what an iPhone draws (RiseLook.swift). The chat's
// head is shorter while the keyboard is up (src/wiring/chat.tsx), so its page is laid out in the middle of each move, and a
// ticket's isn't. Each turn of the main thread takes as long as the test says: Core Animation begins what it is given as the
// turn ends, and the box was behind by all that.
//
// That UIKit does as the stand-ins do is for the Simulator's run to prove. Needs a Swift compiler, as test/crash-swift.test.mjs does.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC ?? (process.platform === 'darwin' && (process.env.CI || spawnSync('swiftc', ['--version']).status === 0) ? 'swiftc' : null)

test('a page that is laid out in the middle of the keyboard\'s move stays on the keyboard', { skip: !swiftc && 'needs a Swift compiler' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-follow-'))
  try {
    const check = join(scratch, 'check'), ios = join(app, 'modules/fc-device/ios'), stand = join(app, 'test/keyboard-follow-check')
    // Off a Mac they have no UIKit to ask for, and are no module's public part.
    const ours = ['KeyboardFollow.swift', 'KeyboardLine.swift'].map(file => {
      const text = readFileSync(join(ios, file), 'utf8')
      const bare = text.replace(/^import (ExpoModulesCore|UIKit)$/gm, 'import Foundation').replace(/^#(if os\(iOS\)|endif)$/gm, '').replace(/^( *)public /gm, '$1')
      writeFileSync(join(scratch, file), bare)
      return join(scratch, file)
    })
    execFileSync(swiftc, ['-swift-version', '5', '-o', check, ...ours, join(ios, 'KeyboardCurve.swift'), join(ios, 'RiseLook.swift'), join(stand, 'Stand.swift'), join(stand, 'main.swift')], { stdio: 'inherit' })
    const asked = ['chat', 'ticket'].flatMap(page => ['up', 'down'].flatMap(way => ['0', '8', '16', '30', '60', '8:0.5', '8:1.2', '16:3'].map(ms => `${page}:${way}:${ms}`)))
    const all = execFileSync(check, asked, { encoding: 'utf8' }).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(all.length, asked.length)
    for (const [i, { parted, ...said }] of all.entries()) {
      const what = `${asked[i]}: ${JSON.stringify(said)} ${parted.join('\n')}`
      assert.ok(said.off < 0.5 && said.back < 0.5 && said.far < 8.5, what)
      assert.ok(Math.abs(said.rest - 8) < 0.01 && said.by > 180, what)
      // It says that it rests once, when the keyboard does: the page is laid out again for that.
      assert.ok(said.rested.length === 1 && said.rested[0] >= said.lasts, what)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
