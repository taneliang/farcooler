// The message box's way beside the iPhone's keyboard (ov-2322): the app's own sums (modules/fc-device/ios/KeyboardCurve.swift),
// judged as testTheBoxRises judges what an iPhone draws (RiseLook.swift). That the keyboard moves as it does here is UIKit's to
// say, so the Simulator's run is the proof.
//
// Needs a Swift compiler, as test/crash-swift.test.mjs does.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC ?? (process.platform === 'darwin' && (process.env.CI || spawnSync('swiftc', ['--version']).status === 0) ? 'swiftc' : null)

/// Under the page's foot: in the chat the home indicator's room, and on a ticket the tab bar and the strip too.
const CHAT = 34, TICKET = 139

test('the message box is on the keyboard all the way, and not on a shorter way of its own', { skip: !swiftc && 'needs a Swift compiler' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-keyboard-'))
  try {
    const check = join(scratch, 'check'), ios = join(app, 'modules/fc-device/ios')
    execFileSync(swiftc, ['-swift-version', '5', '-o', check, join(ios, 'KeyboardCurve.swift'), join(ios, 'RiseLook.swift'), join(app, 'test/keyboard-check/main.swift')], { stdio: 'inherit' })
    const run = (...asked) => execFileSync(check, asked, { encoding: 'utf8' }).trim().split('\n').map(line => JSON.parse(line))

    // As it was, in the keyboard's animation: what native run 53085040581 measured, 29.9 and 29.1 in the chat and 76.8 and
    // 79.7 on a ticket, is a frame or so from the most it can be.
    const [chatUp, chatDown, ticketUp, ticketDown] = run(...[CHAT, TICKET].flatMap(under => ['up', 'down'].map(way => `uikit:${under}:${way}:keyboard`)))
    for (const { off } of [chatUp, chatDown]) assert.ok(off > 25 && off < 30.6, `in the chat ${off}`)
    for (const { off } of [ticketUp, ticketDown]) assert.ok(off > 70 && off < 80.2, `on a ticket ${off}`)

    for (const under of [0, CHAT, TICKET]) for (const curve of ['keyboard', 'loose', 'ease']) {
      for (const [i, way] of ['up', 'down', 'back'].entries()) {
        const said = run(`app:${under}:${way}:${curve}`)[0], what = `${under} under it, ${way}, ${curve}: ${JSON.stringify(said)}`
        assert.ok(said.off < 1, what)
        assert.ok(said.by > (way === 'back' ? 20 : 180), what)
        if (i < 2) {
          assert.ok(Math.abs(said.rest - 8) < 0.01 && said.far < 9, what)
          assert.ok(curve === 'loose' || said.back < 0.5, what)
        }
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
