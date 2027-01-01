// The conversation and its box on an iPhone, where UIKit moves them with the keyboard (src/screens/follows.tsx, ov-2314):
// what the page does then, and that it does nothing of the move itself. How it moves is scripts/ios-frame's to measure.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { load } from './load.mjs'

const app = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(app, file), 'utf8')

/// Follows, drawn again as its state changes. `given` is what each context has for what is in it.
function follows(native, props) {
  const kept = [], told = []
  let at = 0
  const react = {
    createContext: () => { const context = {}; context.Provider = context; return context },
    useState: first => { const i = at++; kept[i] ??= { value: first }; return [kept[i].value, next => { kept[i].value = typeof next === 'function' ? next(kept[i].value) : next }] },
    useContext: () => covers => told.push(covers),
    useEffect: run => { if (!kept.ran) { kept.ran = true; kept.ends = run() } },
  }
  const module = load('src/screens/follows.tsx', { react, 'react-native': { StyleSheet: { create: styles => styles }, View: 'View' }, '../../modules/fc-device/keyboard-follow': { KeyboardFollow: native ? 'KeyboardFollow' : null } })
  return { ...module, told, ends: () => kept.ends?.(), draw: () => { at = 0; return module.Follows({ children: 'page', ...props }) } }
}
const given = (node, context) => node.type === context ? node.props.value : given(node.props.children, context)
const topOf = node => Object.assign({}, ...node.props.style).top

test('the page is laid out higher only once the keyboard rests, and is told how much is left as it starts', () => {
  const heard = []
  const { Covers, PageRoom, RISES, draw, told, ends } = follows(true, { onCovers: covers => heard.push(covers) })
  assert.equal(RISES, true)
  draw().props.onLayout({ nativeEvent: { layout: { height: 700 } } })
  const says = (covers, rests) => draw().props.onCover({ nativeEvent: { covers, rests } })
  const now = () => { const box = draw(); return [box.props.lifted, topOf(box), given(box, PageRoom), given(box, Covers)] }
  assert.deepEqual(now(), [0, -0, 700, 0])
  says(300, false)
  assert.deepEqual(now(), [0, -0, 400, 300], 'on its way up, nothing is laid out again')
  says(300, true)
  assert.deepEqual(now(), [300, -300, 400, 300], 'what it says and where it is laid out change as one')
  says(0, false)
  assert.deepEqual(now(), [300, -300, 700, 0])
  says(0, true)
  assert.deepEqual(now(), [0, -0, 700, 0])
  assert.deepEqual(heard, [300, 300, 0, 0])
  ends()
  assert.deepEqual(told, [0, 300, 300, 0, 0, null], 'the page round it gives up its height again once it has gone')
})

test('what a page has over the conversation cuts it off, and stays', () => {
  const box = follows(true, { over: room => `fade for ${room}` }).draw()
  assert.equal(box.type, 'View')
  assert.ok(box.props.style.some(style => style.overflow === 'hidden'))
  assert.deepEqual([box.props.children[0].type, box.props.children[1]], ['KeyboardFollow', 'fade for Infinity'])
})

test('with no such view, on Android, the page is a plain box', () => {
  const { RISES, draw, told } = follows(false, { over: () => 'fade' })
  assert.deepEqual([RISES, draw().type, told], [false, 'View', []])
})

test('no page round a conversation that UIKit moves makes room for the keyboard too', () => {
  assert.match(read('src/screens/NativeOrchestrator.tsx'), /<KeyboardAvoidingView [^>]*enabled=\{!RISES\}/)
  assert.match(read('src/screens/above-keyboard.tsx'), /<KeyboardAvoidingView [^>]*enabled=\{covers === null\}/)
})
