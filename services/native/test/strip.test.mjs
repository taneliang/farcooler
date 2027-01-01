// The strip (src/wiring/strip.tsx) has a height where the system draws none for it: Android, and iOS before 26
// (ov-2265). Its own styles, laid out by React Native's own Yoga (test/yoga/layout.cpp), which wants a C++ compiler.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { load } from './load.mjs'
import { yogaLayout } from './yoga/layout.mjs'

const layout = yogaLayout()

/// The app's strip, as on `os`, with the system's parts and ours that it draws with as names.
function strips(os) {
  const t = { touch: os === 'android' ? 48 : 44, edge: 16, type: { detail: {} } }
  return { t, ...load('src/wiring/strip.tsx', {
    react: { useContext: () => null, useMemo: make => make() },
    'react-native': { Platform: { OS: os, Version: os === 'ios' ? '18.5' : 36 }, Pressable: 'Pressable', View: 'View', StyleSheet: { create: styles => styles, hairlineWidth: 0.5 } },
    'react-native-screens/experimental': { SafeAreaView: 'SafeAreaView' },
    '@farcooler/glacier-core/select/agents': { seatOf: () => () => null },
    '@farcooler/glacier-core/select/hooks': { useSelector: () => 'Reading the tests' },
    '../icons/Icon': { Icon: 'Icon' },
    '../pane': { stripLine: () => () => null },
    '../screens/column': { ColumnSides: {} },
    '../screens/glass': { Glass: 'View' },
    '../screens/kit-button': { KitButton: 'KitButton' },
    '../shared/hand': { Hand: 'Hand' },
    '../shared/text': { Text: 'Text' },
    '../shared/theme': { space: { 2: 8, 3: 12, 4: 16 }, useTheme: () => t },
    './slide': { Gripped: 'View', Lift: {} },
    './strip-room': { STRIP: { height: 48, gap: 8 } },
  }) }
}

const props = { loaded: { words: { thread: { composer: 'Message' }, orchestrator: 'Orchestrator' } }, workspace: 'w', place: { toChat() {}, ask() {} } }
/// The system's tab bar, drawn over the foot of the page, with what the system has under it.
const BAR = 128
/// Those that change no height.
const ASIDE = ['marginHorizontal', 'backgroundColor', 'borderColor', 'borderRadius', 'overflow', 'minWidth', 'gap', 'paddingLeft', 'paddingRight', 'opacity', 'color', 'position', 'left', 'right', 'bottom']

/// What `element` draws, as layout.cpp's lines, and each box's `testID` in the same order.
function boxes(element, t, depth = 0, lines = [], ids = []) {
  if (!element || typeof element !== 'object') return { lines, ids }
  if (typeof element.type === 'function') return boxes(element.type(element.props), t, depth, lines, ids)
  const { type, props: { style, children, testID, id, edges } } = element
  // What has no style of the strip's: a line of words, and a button the height of a touch.
  const own = { Text: { height: 18 }, Icon: { height: 18 }, KitButton: { height: t.touch }, Hand: null }[type]
  if (own === null) return { lines, ids }
  const said = Object.assign({}, ...[own ?? (typeof style === 'function' ? style({ pressed: false }) : style)].flat(9).filter(Boolean))
  // The system's own part leaves the bar its room as a margin (RNSSafeAreaViewShadowNode.cpp).
  if (type === 'SafeAreaView' && edges.bottom) said.marginBottom = BAR
  lines.push([depth, ...Object.entries(said).filter(([name]) => !ASIDE.includes(name) && !(own && !(name in own))).map(([name, value]) => `${name}=${value}`)].join(' '))
  ids.push(testID ?? id ?? type)
  for (const child of [children].flat()) boxes(child, t, depth + 1, lines, ids)
  return { lines, ids }
}

function laid({ lines, ids }) {
  const said = layout(lines)
  return Object.fromEntries(ids.map((id, i) => [id, said[i]]))
}
const heights = drawn => Object.fromEntries(Object.entries(laid(drawn)).map(([id, { height }]) => [id, height]))

for (const [name, os] of [['Android', 'android'], ['iOS before 26', 'ios']]) {
  test(`${name}: the strip under a list is as tall as a touch`, () => {
    const { t, DrawnStrip } = strips(os)
    // As columns.tsx has them: the list takes what the strip leaves of its column.
    const column = { type: 'View', props: { testID: 'column', style: { width: 411, height: 800 }, children: [
      { type: 'View', props: { testID: 'list', style: { flex: 1 } } },
      { type: DrawnStrip, props },
    ] } }
    const drawn = boxes(column, t), tall = heights(drawn)
    for (const part of ['strip', 'strip-chat', 'strip-ask']) assert.ok(tall[part] >= t.touch, `${part} is ${tall[part]} tall`)
    assert.ok(tall.list < 800 - BAR - t.touch && tall.list > 600 - BAR, `the list is ${tall.list} tall`)
    // On an Android phone it was under the bar, where a press on it was Home's (ov-2327).
    const { top, height } = laid(drawn).SafeAreaView ?? { top: tall.list, height: 800 - tall.list }
    assert.ok(top >= tall.list && top + height <= 800 - BAR, `the strip ends at ${top + height}, and the tab bar starts at ${800 - BAR}`)
  })
}

test('Android: only the system\'s tab bar counts, so where ours is at the side the foot isn\'t left twice', () => {
  const { DrawnStrip } = strips('android')
  const { type, props: { edges, insetType } } = DrawnStrip(props)
  assert.deepEqual([type, edges, insetType], ['SafeAreaView', { bottom: true }, 'interface'])
  assert.equal(strips('web').DrawnStrip(props).type, 'View')
})

test('iOS from 26: the strip fills the system’s accessory', () => {
  const { t, Strip } = strips('ios')
  const accessory = { type: 'View', props: { testID: 'accessory', style: { width: 370, height: 56 }, children: { type: Strip, props } } }
  assert.equal(heights(boxes(accessory, t)).strip, 56)
})

test('iOS from 26: over the list\'s foot in the system\'s split view it is as tall as a touch', () => {
  const { t, ListStrip } = strips('ios')
  const column = { type: 'View', props: { testID: 'column', style: { width: 320, height: 800 }, children: { type: ListStrip, props: { ...props, bottom: 20 } } } }
  const tall = heights(boxes(column, t))
  assert.equal(tall['list-strip'], 48)
  for (const part of ['strip', 'strip-chat', 'strip-ask']) assert.ok(tall[part] >= t.touch, `${part} is ${tall[part]} tall`)
})
