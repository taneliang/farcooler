// The chat over the work (ov-2271): its conversation holds still while it moves and while it is down, and is what it will
// be before it opens. How that looks in a browser is scripts/slide-walk.mjs's, and on a phone scripts/ios-frame's and
// parts-walk.mjs's.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { load } from './load.mjs'

const app = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(app, file), 'utf8')
const { stillWords } = load('src/wiring/still-words.tsx', {})

/// A store of one line, read once it is `read`, and what the conversation over it drew.
function talk({ shows, read = true }) {
  let state = { line: 1, read }
  const listeners = new Set()
  const store = {
    written: 0,
    read: () => state,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    write() { this.written++ },
  }
  const words = stillWords({ store, actions: 'actions' }, ({ read }) => read, shows)
  const drew = []
  const stop = words.glacier.store.subscribe(() => drew.push(words.glacier.store.read().line))
  return { words, store, drew, stop, listeners, says: change => { state = { ...state, ...change }; for (const listener of listeners) listener() } }
}

test('up, the conversation is told of each change; down, of none until it is about to open, and then once', () => {
  const { words, drew, says } = talk({ shows: true })
  says({ line: 2 })
  assert.deepEqual(drew, [2])
  words.follow(false)
  for (const line of [3, 4, 5]) says({ line })
  assert.deepEqual(drew, [2])
  assert.equal(words.glacier.store.read().line, 2, 'what draws for another reason draws the same')
  words.catchUp()
  assert.deepEqual(drew, [2, 5])
  // It moves.
  says({ line: 6 })
  assert.deepEqual([drew, words.glacier.store.read().line], [[2, 5], 5])
  // It is there.
  words.follow(true)
  assert.deepEqual(drew, [2, 5, 6])
  words.follow(true)
  assert.deepEqual(drew, [2, 5, 6], 'nothing is drawn twice')
})

test('one that is down and was never read is let through until it is', () => {
  const { drew, says } = talk({ shows: false, read: false })
  says({ line: 2 })
  says({ line: 3, read: true })
  says({ line: 4 })
  assert.deepEqual(drew, [2, 3])
})

test('what the conversation writes goes to the store itself, and it lets go of it', () => {
  const { words, store, stop, listeners } = talk({ shows: false })
  words.glacier.store.write()
  assert.equal(store.written, 1)
  assert.equal(words.glacier.actions, 'actions')
  stop()
  assert.equal(listeners.size, 0)
})

test('iOS, Android and the browser have one spring, and let go by the same rule', () => {
  const swift = read('modules/fc-device/ios/ChatSlide.swift'), kotlin = read('modules/fc-device/android/src/main/java/dev/farcooler/device/ChatSlide.kt'), here = read('src/wiring/slide.tsx')
  assert.match(here, /stiffness: 380, damping: 40, mass: 1, overshootClamping: true/)
  assert.match(swift, /\(spring\.mass, spring\.stiffness, spring\.damping\) = \(1, 380, 40\)/)
  // How fast that spring's two parts fade, which Kotlin has written out.
  const fades = [-1, 1].map(sign => (40 + sign * Math.sqrt(40 ** 2 - 4 * 380)) / 2)
  assert.deepEqual([/slow = ([\d.]+)f/, /quick = ([\d.]+)f/].map(re => Number(re.exec(kotlin)[1])), fades.map(each => Math.round(each * 100) / 100))
  assert.match(here, /FAR = 0\.25, FAST = 0\.5\n/)
  for (const native of [swift, kotlin]) assert.match(native, /fast > 500 \|\| \(far > 0\.25f? && fast > -500\)/)
})

test('the app asks for all of the display\'s rate while the chat moves', () => {
  assert.equal(JSON.parse(read('app.json')).expo.ios.infoPlist.CADisableMinimumFrameDurationOnPhone, true)
  assert.match(read('modules/fc-device/ios/ChatSlide.swift'), /preferredFrameRateRange = CAFrameRateRange\(minimum: min\(80, most\), maximum: most, preferred: most\)/)
  assert.match(read('modules/fc-device/android/src/main/java/dev/farcooler/device/ChatSlide.kt'), /REQUESTED_FRAME_RATE_CATEGORY_HIGH/)
})
