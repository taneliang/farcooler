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
const { stillWords, letsWork } = load('src/wiring/still-words.tsx', {})
const { stripLine } = load('src/pane.ts', { '@farcooler/glacier-core/select/thread': { rowLines: rows => rows.lines ?? {} } })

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
  const words = stillWords({ store, actions: 'actions' }, ({ read }) => !read, shows)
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

/// The slide over a conversation and the work, with native code to move it, as the app draws it with `shows`. `heard` is what
/// native code says, and `turned` what the app was asked for.
function moved(shows) {
  const kept = [], turned = []
  let at = 0, effects = []
  const hook = (make, deps) => {
    const i = at++, was = kept[i]
    if (!was || !deps || deps.some((dep, n) => !Object.is(dep, was.deps[n]))) kept[i] = { deps, value: make() }
    return kept[i].value
  }
  const useState = first => {
    const i = at++
    kept[i] ??= { value: typeof first === 'function' ? first() : first }
    return [kept[i].value, next => { kept[i].value = next }]
  }
  const { useSlide } = load('src/wiring/slide.tsx', {
    react: {
      createContext: () => ({}), useState, useMemo: hook, useCallback: (made, deps) => hook(() => made, deps), useRef: first => hook(() => ({ current: first }), []),
      useLayoutEffect: (run, deps) => hook(() => { effects.push(run) }, deps),
    },
    'react-native': { Animated: { Value: class {} }, PanResponder: { create: () => ({}) }, Platform: { OS: 'ios' }, StyleSheet: {}, View: 'View' },
    '../../modules/fc-device/chat-slide': { ChatSlide: 'ChatSlide', ChatGrip: 'ChatGrip' }, '../test-setup': { testSetup: null },
  })
  let state = { line: 1, ui: {}, topics: { board: { status: 'live' } } }
  const listeners = new Set(), drew = []
  const store = { read: () => state, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) } }
  const words = stillWords({ store }, () => false, shows), work = stillWords({ store }, letsWork, true)
  work.glacier.store.subscribe(() => drew.push(work.glacier.store.read().line))
  const turn = up => turned.push(up)
  const draw = now => {
    at = 0
    const slide = useSlide({ shows: now, over: true, height: 800, still: false, words, work, turn }), run = effects
    effects = []
    run.forEach(each => each())
    return slide
  }
  return { draw, drew, turned, heard: draw(shows).heard, says: (line, more) => { state = { ...state, line, ...more }; for (const listener of listeners) listener() } }
}

for (const up of [false, true]) test(`the work holds still while a finger ${up ? 'opens' : 'closes'} the chat, and says all that was written once it is there`, () => {
  const { draw, drew, turned, heard, says } = moved(!up)
  heard({ what: 'touched' })
  says(2)
  assert.deepEqual(drew, [2], 'a finger that is only down holds nothing')
  heard({ what: 'moves' })
  says(3)
  heard({ what: 'let', up })
  assert.deepEqual(turned, [up])
  draw(up)
  says(4)
  assert.deepEqual(drew, [2])
  heard({ what: 'rests', up })
  assert.deepEqual(drew, [2, 4])
  says(5)
  assert.deepEqual(drew, [2, 4, 5])
})

test('and while it goes by itself, through a turn back on its way, and after a drag that goes back', () => {
  const { draw, drew, heard, says } = moved(true)
  draw(false)
  says(2)
  draw(true)
  heard({ what: 'rests', up: false }) // the way it was told to leave
  says(3)
  assert.deepEqual(drew, [])
  heard({ what: 'rests', up: true })
  assert.deepEqual(drew, [3])
  heard({ what: 'moves' })
  says(4)
  heard({ what: 'let', up: true })
  assert.deepEqual(drew, [3])
  heard({ what: 'rests', up: true })
  assert.deepEqual(drew, [3, 4])
})

test('a page opened as the chat goes away is read meanwhile, and what the person does shows', () => {
  const { draw, drew, says } = moved(true)
  draw(false)
  says(2)
  says(3, { topics: { board: { status: 'live' }, ticket: { status: 'opening' } } })
  says(4, { topics: { board: { status: 'live' }, ticket: { status: 'live' } } })
  assert.deepEqual(drew, [3, 4])
  says(5)
  assert.deepEqual(drew, [3, 4], 'once it is read, the runner\'s words wait again')
  says(6, { ui: { replies: {} } })
  assert.deepEqual(drew, [3, 4, 6])
})

test('the strip is given the start of a long reply, and no more as it grows', () => {
  const line = (text, lines) => stripLine()({ server: { row: { lines, byId: new Map([['r', { id: 'r', thread: 't', kind: 'prose', ord: 1, text }]]) } } }, 't')
  assert.equal(line('**Done.** Next?'), 'Done. Next?')
  const long = 'word '.repeat(100)
  assert.equal(line(long).length, 300)
  assert.equal(line(long), line(`${long}and more`))
  assert.ok(line(`${'a'.repeat(299)}\u{1f600}${long}`).endsWith('a…'), 'no half of an emoji')
  assert.ok(line('', { working: true, doing: long }).length <= 301)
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

/// React Native on Android asks `pointerEvents` only of its own views, so the system's one takes each touch within it.
test('beside the lists the layer itself is only its column, so a press on the work is the work\'s', () => {
  const fill = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }
  for (const native of ['ChatSlide', null]) {
    const { Slid } = load('src/wiring/slide.tsx', {
      'react-native': { Animated: { View: 'Animated.View' }, Platform: { OS: 'android' }, StyleSheet: { absoluteFill: fill }, View: 'View' },
      '../../modules/fc-device/chat-slide': { ChatSlide: native, ChatGrip: native }, '../test-setup': { testSetup: null },
    })
    const layer = beside => {
      const { type, props } = Slid({ slide: { up: true, still: true, heard() {}, down: { interpolate: () => 0 }, seen: true }, height: 800, beside, children: null })
      assert.equal(type, native ?? 'Animated.View')
      const { left, right, width } = Object.assign({}, ...[props.style].flat(9).filter(Boolean))
      return { left, right, width }
    }
    assert.deepEqual(layer(380), { left: 'auto', right: 0, width: 380 })
    assert.deepEqual(layer(null), { left: 0, right: 0, width: undefined })
  }
})
