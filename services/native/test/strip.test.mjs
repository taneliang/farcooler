// The strip (src/wiring/strip.tsx) has a height where the system draws none for it: Android, and iOS before 26
// (ov-2265). Its own styles, laid out by React Native's own Yoga (test/yoga/layout.cpp), which wants a C++ compiler.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'

import { load } from './load.mjs'

const app = resolve(import.meta.dirname, '..')
const yoga = join(app, 'node_modules/react-native/ReactCommon/yoga')
const out = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'strip-'))
const program = join(out, 'layout')
after(() => rmSync(out, { recursive: true, force: true }))
before(() => {
  const sources = readdirSync(join(yoga, 'yoga'), { recursive: true }).filter(name => name.endsWith('.cpp')).map(name => join(yoga, 'yoga', name))
  execFileSync(process.env.CXX ?? 'c++', ['-std=c++20', '-I', yoga, join(app, 'test/yoga/layout.cpp'), ...sources, '-o', program])
})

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
    '../screens/kit-button': { KitButton: 'KitButton' },
    '../shared/hand': { Hand: 'Hand' },
    '../shared/text': { Text: 'Text' },
    '../shared/theme': { space: { 2: 8, 3: 12, 4: 16 }, useTheme: () => t },
    './slide': { Gripped: 'View', Lift: {} },
  }) }
}

const props = { loaded: { words: { thread: { composer: 'Message' }, orchestrator: 'Orchestrator' } }, workspace: 'w', place: { toChat() {}, ask() {} } }
/// Those that change no height.
const ASIDE = ['marginHorizontal', 'backgroundColor', 'borderColor', 'borderRadius', 'overflow', 'minWidth', 'gap', 'paddingLeft', 'paddingRight', 'opacity', 'color']

/// What `element` draws, as layout.cpp's lines, and each box's `testID` in the same order.
function boxes(element, t, depth = 0, lines = [], ids = []) {
  if (!element || typeof element !== 'object') return { lines, ids }
  if (typeof element.type === 'function') return boxes(element.type(element.props), t, depth, lines, ids)
  const { type, props: { style, children, testID, id } } = element
  // What has no style of the strip's: a line of words, and a button the height of a touch.
  const own = { Text: { height: 18 }, Icon: { height: 18 }, KitButton: { height: t.touch }, Hand: null }[type]
  if (own === null) return { lines, ids }
  const said = Object.assign({}, ...[own ?? (typeof style === 'function' ? style({ pressed: false }) : style)].flat(9).filter(Boolean))
  lines.push([depth, ...Object.entries(said).filter(([name]) => !ASIDE.includes(name) && !(own && !(name in own))).map(([name, value]) => `${name}=${value}`)].join(' '))
  ids.push(testID ?? id ?? type)
  for (const child of [children].flat()) boxes(child, t, depth + 1, lines, ids)
  return { lines, ids }
}

function heights({ lines, ids }) {
  const said = execFileSync(program, { input: lines.join('\n'), encoding: 'utf8' }).trim().split('\n').map(Number)
  return Object.fromEntries(ids.map((id, i) => [id, said[i]]))
}

for (const [name, os] of [['Android', 'android'], ['iOS before 26', 'ios']]) {
  test(`${name}: the strip under a list is as tall as a touch`, () => {
    const { t, DrawnStrip } = strips(os)
    // As columns.tsx has them: the list takes what the strip leaves of its column.
    const column = { type: 'View', props: { testID: 'column', style: { width: 411, height: 800 }, children: [
      { type: 'View', props: { testID: 'list', style: { flex: 1 } } },
      { type: DrawnStrip, props },
    ] } }
    const tall = heights(boxes(column, t))
    for (const part of ['strip', 'strip-chat', 'strip-ask']) assert.ok(tall[part] >= t.touch, `${part} is ${tall[part]} tall`)
    assert.ok(tall.list < 800 - t.touch && tall.list > 600, `the list is ${tall.list} tall`)
  })
}

test('iOS from 26: the strip fills the system’s accessory', () => {
  const { t, Strip } = strips('ios')
  const accessory = { type: 'View', props: { testID: 'accessory', style: { width: 370, height: 56 }, children: { type: Strip, props } } }
  assert.equal(heights(boxes(accessory, t)).strip, 56)
})
