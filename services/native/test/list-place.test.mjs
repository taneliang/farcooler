// Where Landings scrolls to for a landing opened from elsewhere (src/screens/list-window.ts, ov-2089), with no device.
// iOS's header lies over the top of the list, so a list at rest is scrolled to the header's height above its first row.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { inView, offsetFor } from '../src/screens/list-window.ts'

const ROW = 48
/// An iPhone, one on its side, an iPad, and Android, whose header is above the list.
const VIEWS = [[844, 116], [390, 56], [1366, 74], [700, 0]]
const at = i => ({ y: i * ROW, height: ROW })

test('any row of a list of any length is whole, below the header and above the foot, and no end is passed', () => {
  for (const [height, covered] of VIEWS) for (const rows of [1, 3, 10, 40, 400]) for (let i = 0; i < rows; i++) {
    const total = rows * ROW
    const view = { height, covered, total }
    const top = offsetFor(at(i), view)
    const what = `row ${i} of ${rows}, ${height} tall with ${covered} covered: ${top}`
    assert.ok(at(i).y >= top + covered && at(i).y + ROW <= top + height, what)
    assert.ok(top >= -covered && (top === -covered || top <= total - height), what)
    assert.ok(inView(at(i), { ...view, top }), what)
  }
})

test('a landing near the top leaves the list at rest, its first row just below the header', () => {
  assert.equal(offsetFor(at(1), { height: 844, covered: 116, total: 4800 }), -116)
  // What React Native's own scrollToIndex gives, which was the defect: the row is behind the header.
  const theirs = Math.max(0, at(1).y - 0.3 * (844 - ROW))
  assert.equal(inView(at(1), { top: theirs, height: 844, covered: 116, total: 4800 }), false)
})

test('a row behind the header is not in view, and one partly below it is', () => {
  const view = { top: 1000, height: 844, covered: 116, total: 4800 }
  assert.equal(inView({ y: 1060, height: 48 }, view), false)
  assert.equal(inView({ y: 1080, height: 48 }, view), true)
  assert.equal(inView({ y: 1843, height: 48 }, view), true)
  assert.equal(inView({ y: 1844, height: 48 }, view), false)
})

test('Landings uses these and may scroll above its first row; a list under the header has no other jump', () => {
  const kit = readFileSync(new URL('../src/screens/landings-kit.tsx', import.meta.url), 'utf8')
  assert.match(kit, /\.goTo\(offsetFor\(/)
  assert.match(readFileSync(new URL('../src/screens/kept-list.tsx', import.meta.url), 'utf8'), /scrollToOverflowEnabled=\{!rest\.inverted\}/)
  assert.match(kit, /covered\.current = useCovered\(\)/)
  for (const file of ['landings-kit', 'needs-kit', 'Updates']) {
    assert.doesNotMatch(readFileSync(new URL(`../src/screens/${file}.tsx`, import.meta.url), 'utf8'), /\.scrollTo(Index|Item|End)?\(/)
  }
  // Account's one, to a device's row (ov-2206), leaves out what the header covers.
  const [account, going] = ['Account.tsx', 'going.ts'].map(file => readFileSync(new URL(`../src/screens/${file}`, import.meta.url), 'utf8'))
  assert.match(account, /useGoing\(useCovered\(\)\)/)
  assert.doesNotMatch(account, /\.scrollTo/)
  assert.match(going, /=> section\.current \+ y - covered - space\['4'\]/)
  assert.deepEqual(going.match(/\.scrollTo.*?\}\)/g), ['.scrollTo({ y: to(y) })'])
})
