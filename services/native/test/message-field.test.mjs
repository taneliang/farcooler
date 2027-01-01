// The message box grows with what is typed (src/screens/message-field.tsx, ov-2313): its own tree and styles, laid out by
// React Native's own Yoga (test/yoga/layout.cpp, which wants a C++ compiler), with the text view measured as React Native
// measures it. A browser can't say this, as it lays the same styles out to other heights. What an iPhone does is
// FrameTests.swift's testTheBoxGrows.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { boxPad, tallestBox } from '../src/pane.ts'
import { load } from './load.mjs'
import { yogaLayout } from './yoga/layout.mjs'

const layout = yogaLayout()

/// iOS's own line of the body's 17 pt, and Android's of 16: shorter than the design's line.
const SYSTEMS = { ios: { touch: 44, line: 22, font: 17, own: 61 / 3 }, android: { touch: 48, line: 24, font: 16, own: 19 } }

/// The box as a person has it: `says` is what is in it in lines, and gives the heights once all that was laid out is told.
function field(os, { height, keyboard, room }, own = SYSTEMS[os].own) {
  const { touch, line, font } = SYSTEMS[os]
  const t = { touch, radius: { box: touch / 2 }, type: { body: { fontSize: font, lineHeight: line } }, message: { sendInside: os === 'ios', send: 32 } }
  // React's state, by where a component is in the tree and the order it asks in.
  const kept = new Map()
  let at = '', asks = 0, moved = 0
  const slot = make => { const key = `${at}#${asks++}`; if (!kept.has(key)) kept.set(key, make()); return kept.get(key) }
  const { MessageField } = load('src/screens/message-field.tsx', {
    react: {
      useContext: () => room, useEffect() {}, useMemo: make => make(), useRef: was => slot(() => ({ current: was })),
      useState: was => { const own = slot(() => ({ is: typeof was === 'function' ? was() : was })); return [own.is, next => { own.is = next }] },
    },
    'react-native': {
      Animated: { View: 'Sent', Value: class { interpolate() {} } }, Easing: { bezier() {} }, LayoutAnimation: { configureNext() { moved++ } }, PixelRatio: { roundToNearestPixel: n => Math.round(n * 3) / 3 }, Platform: { OS: os },
      Pressable: 'Pressable', TextInput: 'TextInput', View: 'View', StyleSheet: { create: styles => styles }, useWindowDimensions: () => ({ height, fontScale: 1 }),
    },
    '../pane': { boxPad, tallestBox },
    '../shared/theme': { space: { 1: 4, 2: 8, 4: 16 }, useTheme: () => t },
    './field-touch': { useFieldTouch: () => ({ layer: null, touch: {} }) },
    './follows': { PageRoom: {} },
    './glass': { GLASS: false, Glass: 'View', GlassGroup: 'View' },
    './keyboard': { useKeyboard: () => keyboard },
    './keys-here': { keysHere: { boxes: new Map() } },
    './motion': { useStill: () => false },
  })
  /// Those that change no height.
  const ASIDE = /^(margin|background|border|color$|gap$|minWidth$|padding(Left|Right)$|textAlignVertical$|fontSize$|outline)/
  const draw = lines => {
    const said = [], boxes = []
    const walk = (element, depth, path) => {
      if (Array.isArray(element)) return element.forEach((child, i) => walk(child, depth, `${path}.${i}`))
      if (!element || typeof element !== 'object') return
      const { type, props } = element
      if (typeof type === 'function') {
        const here = `${path}/${type.name}`
        at = here; asks = 0
        return walk(type(props), depth, here)
      }
      if (type === undefined || type === 'Fragment') return walk(props.children, depth, path)
      const style = Object.assign({}, ...[typeof props.style === 'function' ? props.style({ pressed: false }) : props.style].flat(9).filter(Boolean))
      const styles = Object.entries(style).filter(([name, value]) => value !== undefined && !ASIDE.test(name)).map(([name, value]) => `${name}=${value}`)
      // Send is in a place of its own on iOS, and beside the field on Android.
      if (type === 'Sent') return said.push(`${depth} width=${touch} height=${touch}`), boxes.push({})
      said.push([depth, ...styles, ...type === 'TextInput' ? [`text=${lines * own}`] : []].join(' '))
      boxes.push({ type, props })
      if (type !== 'TextInput') walk(props.children, depth + 1, path)
    }
    // As its page has it: as wide as the page, and as tall as it likes.
    said.push('0 width=390'); boxes.push({})
    walk({ type: MessageField, props: { value: 'x'.repeat(lines), onChange() {}, label: 'Message', onSend() {}, ready: lines > 0, box: {}, testID: 'pane' } }, 1, '')
    const laid = layout(said, 3).map((box, i) => ({ ...box, ...boxes[i] }))
    const input = laid.findIndex(box => box.type === 'TextInput')
    return { text: laid[input], window: laid[input - 1], field: laid.find(box => box.props?.testID === 'pane-field') }
  }
  let told = 0
  return {
    own, line, pad: boxPad(touch, line), limit: tallestBox(height - keyboard, room, line, boxPad(touch, line)), moves: () => moved,
    says(lines) {
      // An empty box is measured by its label.
      for (let tries = 0; tries < 4; tries++) {
        const now = draw(Math.max(1, lines))
        if (now.text.height === told) return { text: now.text, window: now.window.height, field: now.field.height }
        told = now.text.height
        now.text.props.onLayout({ nativeEvent: { layout: { height: told } } })
      }
      assert.fail('it never settles')
    },
  }
}

/// The places the keyboard is up in. A reply on Needs you has no page that shares its room.
const PLACES = {
  'the chat, iPhone Duo open': { height: 951, keyboard: 380, room: 570 },
  'the chat, iPhone Duo open on its side': { height: 669, keyboard: 330, room: 339 },
  'the chat, iPhone Duo folded': { height: 678, keyboard: 300, room: 378 },
  'the chat, iPhone Duo folded on its side': { height: 466, keyboard: 250, room: 216 },
  'the chat, a small iPhone': { height: 667, keyboard: 260, room: 407 },
  'a ticket, iPhone Duo open on its side': { height: 669, keyboard: 330, room: 200 },
  'a ticket, a small iPhone': { height: 667, keyboard: 260, room: 250 },
  'a reply, iPhone Duo folded': { height: 678, keyboard: 300, room: Infinity },
  'a reply, a small iPhone': { height: 667, keyboard: 260, room: Infinity },
}

for (const os of ['ios', 'android']) for (const [place, sizes] of Object.entries(PLACES)) {
  test(`${os}, ${place}: the message box grows a line at a time to its limit, and shrinks again`, () => {
    const box = field(os, sizes), { own, line, pad, limit } = box
    assert.ok(limit >= 2 * line, `its limit is ${limit}`)
    const check = lines => {
      const now = box.says(lines), words = Math.max(1, lines) * own, tall = Math.min(words, limit), what = `${lines} lines: ${JSON.stringify(now)}`
      assert.ok(Math.abs(now.text.height - tall) <= 1, `the text view of ${what}, not ${tall}`)
      assert.ok(Math.abs(now.window - Math.max(line, tall)) <= 1, `the window of ${what}`)
      assert.ok(Math.abs(now.field - Math.max(line, tall) - 2 * pad) <= 1, `the field of ${what}`)
      // One line is in the middle of the design's, and more are from the top.
      assert.ok(Math.abs(now.text.top - Math.max(0, line - tall) / 2) <= 1, `the words of ${what}`)
    }
    for (let lines = 0; lines <= 12; lines++) check(lines)
    for (let lines = 11; lines >= 0; lines--) check(lines)
    // Pasted, then sent.
    const before = box.moves()
    check(5)
    check(0)
    assert.ok(box.moves() >= before + 2, 'it moves there')
  })
}

test('a draft of several lines is as tall as they are when the box is first drawn', () => {
  const box = field('ios', PLACES['the chat, iPhone Duo open'])
  assert.ok(Math.abs(box.says(4).text.height - 4 * box.own) < 0.01)
  assert.equal(box.moves(), 0, 'it is not moved to')
})

// One line of a text size a pixel short of the design's line: in its middle, it was rounded up, moved, and rounded down without end.
test('a line nearly as tall as the design\'s settles', () => {
  for (const os of ['ios', 'android']) for (let pixels = 1; pixels <= 6; pixels++) {
    const box = field(os, PLACES['the chat, iPhone Duo open'], SYSTEMS[os].line - pixels / 3)
    for (const lines of [0, 2, 1]) box.says(lines)
  }
})
