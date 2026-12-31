// A scrolling part's bar is at its own trailing edge (ov-2240). iOS sets the bar in by the list's safe area, and gives
// a column the whole window's, so the app takes off the sides a column doesn't reach
// (modules/fc-device/ios/ColumnInsets.swift). This reads what a list in the left and in the right column is left with.
//
// Needs a Swift compiler: a Mac's, or FC_SWIFTC names one (it is Foundation alone, so Linux's will do).

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC ?? (process.platform === 'darwin' && (process.env.CI || spawnSync('swiftc', ['--version']).status === 0) ? 'swiftc' : null)

test('every column\'s stack is kept to its column, by the one rule', () => {
  const swift = readFileSync(join(app, 'modules/fc-device/ios/TitleEdge.swift'), 'utf8')
  assert.match(swift, /keepToColumn\(stack, in: window\)/)
  assert.match(swift, /columnInsets\(minX: at\.minX, maxX: at\.maxX, width: window\.bounds\.width/)
})

test('a list in the left and in the right column is set in only at a side of the window it touches', { skip: !swiftc && 'needs a Swift compiler' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-column-'))
  try {
    const check = join(scratch, 'check')
    execFileSync(swiftc, ['-o', check, join(app, 'modules/fc-device/ios/ColumnInsets.swift'), join(app, 'test/column-check/main.swift')], { stdio: 'inherit' })
    // An open iPhone Duo on its side: two columns of 430, and the system's 84 at one side of the window.
    const [width, left, right] = [860, [0, 430], [430, 860]]
    const read = (column, system, own = [0, 0], heard = 1) => {
      const [l, r, ...added] = execFileSync(check, { input: [...column, width, ...system, ...own, heard].join(' '), encoding: 'utf8' }).trim().split(' ').map(Number)
      return { list: [l, r], added }
    }
    const atRight = [0, 84], atLeft = [84, 0]
    // The system's column at the right: the left list isn't touched by it, and the right one is, and stays clear.
    assert.deepEqual(read(left, atRight).list, [0, 0])
    assert.deepEqual(read(right, atRight).list, [0, 84])
    // Turned the other way.
    assert.deepEqual(read(left, atLeft).list, [84, 0])
    assert.deepEqual(read(right, atLeft).list, [0, 0])
    // Turned over with what was added for the way it was: it ends the same.
    for (const [column, was, now] of [[left, atRight, atLeft], [left, atLeft, atRight], [right, atRight, atLeft], [right, atLeft, atRight]]) {
      assert.deepEqual(read(column, now, read(column, was).added), read(column, now), `${column} ${was} to ${now}`)
    }
    // Folded, a phone on its side or an iPad has one page across the window, and two halves one over the other are as
    // wide: nothing is taken off, after having been a column too.
    for (const system of [atRight, atLeft, [62, 62], [0, 0]]) {
      assert.deepEqual(read([0, width], system, read(left, atRight).added), { list: system, added: [0, 0] })
    }
    // The stack read before it is given its insets: what is added is the same as after (ov-2284).
    for (const [column, system] of [[left, atRight], [right, atLeft], [left, atLeft], [right, atRight]]) {
      assert.deepEqual(read(column, system, [0, 0], 0), read(column, system), `${column} ${system}, unheard`)
    }
    // A flat Duo's list is its own width, not half (ov-2272): 320 on its side, beside 84 at the right.
    assert.deepEqual(read([0, 320], atRight, [0, 0], 0).list, [0, 0])
    assert.deepEqual(read([320, width], atRight, [0, 0], 0).list, [0, 84])
    // Columns where the system has nothing at the sides, as on an iPad.
    for (const column of [left, right]) assert.deepEqual(read(column, [0, 0]), { list: [0, 0], added: [0, 0] })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
