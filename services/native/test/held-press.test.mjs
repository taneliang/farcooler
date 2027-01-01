// A control-click on a Mac opens a row's menu and not the row too (ov-2285, modules/fc-device/ios/HeldPress.swift). That the row was
// pressed as well is run 53076514347's; scripts/mac-hands.mjs looks for it on the real app.
//
// Needs a Swift compiler: a Mac's, or FC_SWIFTC names one (Linux's will do).

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC ?? (process.platform === 'darwin' && (process.env.CI || spawnSync('swiftc', ['--version']).status === 0) ? 'swiftc' : null)

test('a row\'s menu takes the press back as it is asked for, from what React Native calls its touch handler', () => {
  const hand = readFileSync(join(app, 'modules/fc-device/ios/MacHand.swift'), 'utf8')
  assert.match(hand.split('configurationForMenuAtLocation')[1].split('return UIContextMenuConfiguration')[0], /takeBackPress\(from: self\)/)
  const name = /== "(\w+)"/.exec(readFileSync(join(app, 'modules/fc-device/ios/HeldPress.swift'), 'utf8'))[1]
  const handler = join(app, `node_modules/react-native/React/Fabric/${name}.mm`)
  assert.ok(existsSync(handler), name)
  // What it does with what it holds as it is turned off.
  assert.match(readFileSync(handler, 'utf8').split('- (void)reset\n')[1], /eventType:RCTTouchEventTypeTouchCancel\]/)
})

test('a press that a menu came up on is cancelled everywhere it is held, and another is a press', { skip: !swiftc && 'needs a Swift compiler' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-press-'))
  try {
    const check = join(scratch, 'check')
    execFileSync(swiftc, ['-o', check, join(app, 'modules/fc-device/ios/HeldPress.swift'), join(app, 'test/press-check/main.swift')], { stdio: 'inherit' })
    assert.deepEqual(execFileSync(check, { encoding: 'utf8' }).trim().split('\n'), ['column cancelled', 'app cancelled', 'scroll pressed', '-', 'app pressed', 'column pressed', 'scroll pressed'])
  } finally { rmSync(scratch, { recursive: true, force: true }) }
})
