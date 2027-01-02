// The message box grows with what is typed (src/screens/message-field.tsx, ov-2313): its own tree and styles, laid out by
// React Native's own Yoga (test/yoga/layout.cpp, which wants a C++ compiler), with the text view measured as React Native
// measures it. A browser can't say this, as it lays the same styles out to other heights. What an iPhone does is
// FrameTests.swift's testTheBoxGrows.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { boxPad, tallestBox } from '../src/pane.ts'
import { load } from './load.mjs'
import { yogaLayout } from './yoga/layout.mjs'

const app = resolve(import.meta.dirname, '..')

const layout = yogaLayout()
/// The box's keys, as a Mac's Return has them.
const BOXES = new Map()

/// iOS's own line of the body's 17 pt, and Android's of 16: shorter than the design's line.
const SYSTEMS = { ios: { touch: 44, line: 22, font: 17, own: 61 / 3 }, android: { touch: 48, line: 24, font: 16, own: 19 } }

/// The box as a person has it: `says` is what is in it in lines, and gives the heights once all that was laid out is told.
/// `is` draws it with words, as its page has them, in a text view that `measure` gives a height in lines by its props.
function field(os, { height, keyboard, room }, own = SYSTEMS[os].own) {
  const { touch, line, font } = SYSTEMS[os]
  const t = { touch, radius: { box: touch / 2 }, type: { body: { fontSize: font, lineHeight: line } }, message: { sendInside: os === 'ios', send: 32 } }
  // React's state, by where a component is in the tree and the order it asks in.
  const kept = new Map()
  let at = '', asks = 0, moved = 0, stale = false
  const laidOut = []
  const slot = make => { const key = `${at}#${asks++}`; if (!kept.has(key)) kept.set(key, make()); return kept.get(key) }
  const { MessageField } = load('src/screens/message-field.tsx', {
    react: {
      useContext: () => room, useEffect(run, on) { if (on?.includes('pane')) run() }, useMemo: make => make(), useRef: was => slot(() => ({ current: was })),
      useState: was => { const own = slot(() => ({ is: typeof was === 'function' ? was() : was })); return [own.is, next => { own.is = typeof next === 'function' ? next(own.is) : next; stale = true }] },
      useLayoutEffect: (run, on) => {
        const own = slot(() => ({}))
        if (own.on?.every((each, i) => Object.is(each, on[i]))) return
        own.on = on
        laidOut.push(() => { own.ends?.(); own.ends = run() })
      },
    },
    'react-native': {
      Animated: { View: 'Sent', Value: class { interpolate() {} } }, Easing: { bezier() {} }, LayoutAnimation: { configureNext() { moved++ } }, PixelRatio: { roundToNearestPixel: n => Math.round(n * 3) / 3 }, Platform: { OS: os },
      Pressable: 'Pressable', TextInput: 'TextInput', View: 'View', StyleSheet: { create: styles => styles, absoluteFill: { position: 'absolute', top: 0, left: 0, width: '100%' } }, useWindowDimensions: () => ({ height, fontScale: 1 }),
    },
    '../pane': { boxPad, tallestBox },
    '../../modules/fc-device/words-room': { WordsRoom: 'WordsRoom' }, '../shared/text': { Text: 'Text' }, '../shared/words': { NO_PICTURES: 'none here' },
    '../shared/theme': { space: { 1: 4, 2: 8, 4: 16 }, useTheme: () => t },
    './field-touch': { useFieldTouch: () => ({ layer: null, touch: {} }) },
    './follows': { PageRoom: {} },
    './glass': { GLASS: false, Glass: 'View', GlassGroup: 'View' },
    './keyboard': { useKeyboard: () => keyboard },
    './keys-here': { keysHere: { boxes: BOXES, blurred() {} } },
    './motion': { useStill: () => false },
  })
  /// Those that change no height.
  const ASIDE = /^(margin|background|border|color$|gap$|minWidth$|padding(Left|Right)$|textAlignVertical$|fontSize$|outline)/
  const draw = (measure, more) => {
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
      said.push([depth, ...styles, ...type === 'TextInput' ? [`text=${measure(props) * own}`] : []].join(' '))
      boxes.push({ type, props })
      if (type !== 'TextInput') walk(props.children, depth + 1, path)
    }
    // As its page has it: as wide as the page, and as tall as it likes.
    said.push('0 width=390'); boxes.push({})
    walk({ type: MessageField, props: { onChange() {}, label: 'Message', onSend() {}, box: { current: null }, testID: 'pane', ...more } }, 1, '')
    const laid = layout(said, 3).map((box, i) => ({ ...box, ...boxes[i] }))
    const input = laid.findIndex(box => box.type === 'TextInput')
    return { text: laid[input], window: laid[input - 1], field: laid.find(box => box.props?.testID === 'pane-field'), room: laid.find(box => box.type === 'WordsRoom'), said: laid.filter(box => box.type === 'Text').map(box => box.props.children) }
  }
  let told = 0
  return {
    own, line, pad: boxPad(touch, line), limit: tallestBox(height - keyboard, room, line, boxPad(touch, line)), moves: () => moved,
    says(lines) {
      // An empty box is measured by its label.
      for (let tries = 0; tries < 4; tries++) {
        const now = draw(() => Math.max(1, lines), { value: 'x'.repeat(lines), ready: lines > 0 })
        if (now.text.height === told) return { text: now.text, window: now.window.height, field: now.field.height }
        told = now.text.height
        now.text.props.onLayout({ nativeEvent: { layout: { height: told } } })
      }
      assert.fail('it never settles')
    },
    is(more, measure) {
      for (let tries = 0; tries < 20; tries++) {
        stale = false
        const now = draw(measure, more)
        for (const run of laidOut.splice(0)) run()
        if (now.text.height !== told) now.text.props.onLayout({ nativeEvent: { layout: { height: told = now.text.height } } })
        if (!stale) return { text: now.text, window: now.window.height, field: now.field.height, room: now.room, said: now.said }
      }
      assert.fail('it never settles')
    },
  }
}

/// The box on an iPhone, with React Native's text view (ov-2322). That is measured anew only as one of its props changes or a
/// key is typed, and by the words in its state (BaseTextInputShadowNode.h): a key's are there first, and the ones the app
/// gives it only once it was measured.
function iPhone(sizes) {
  const box = field('ios', sizes), lines = words => words.split('\n').length
  let value = '', given, drawn, high = 1, state = '', now
  const told = []
  const measure = ({ value: words, onChangeText: _, onLayout: _l, onFocus: _f, onBlur: _b, style, ...props }) => {
    const all = JSON.stringify([words, props, style])
    if (all !== drawn) high = lines(state)
    if (words !== given) state = given = words
    drawn = all
    return high
  }
  const draw = () => now = box.is({ value, ready: !!value.trim(), onChange: text => { told.push(text); value = text; draw() }, onSend: () => { told.push(`sent ${value}`); value = '' } }, measure)
  draw()
  return {
    own: box.own, told,
    /// Each in turn. Those that come faster than they are drawn are all in the text view before the first is.
    types(...texts) {
      state = texts.at(-1)
      high = lines(state)
      for (const text of texts) { now.text.props.onChangeText(text); draw() }
    },
    sends: press => { press(); draw() },
    gives(text) { value = text; draw() },
    draws: draw,
    tall: () => now.text.height / box.own, window: () => now.window,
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

for (const place of ['the chat, iPhone Duo folded', 'a ticket, a small iPhone']) test(`${place}: once sent, emptied or filled by the app, the box is as tall as its words`, t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const box = iPhone(PLACES[place]), is = lines => assert.ok(Math.abs(box.tall() - lines) < 0.1, `${box.tall()} lines tall, and not ${lines}`)
  const two = 'one\ntwo'
  // Pasted, then sent.
  box.types(two)
  is(2)
  t.mock.timers.tick(0)
  box.sends(() => BOXES.get('pane').send())
  is(1)
  assert.deepEqual(box.told, [two, `sent ${two}`])
  // One that failed, back in the box, and another workspace's in place of it.
  box.gives(two)
  is(2)
  box.gives('one')
  is(1)
  // Deleted at once, and a key at a time.
  box.types(two)
  box.types('')
  is(1)
  box.types(two)
  for (let text = two; text;) box.types(text = text.slice(0, -1))
  is(1)
})

test('keys that come faster than they are drawn: the page hears of the last, and the box is soon as tall as that', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const box = iPhone(PLACES['the chat, iPhone Duo open']), six = 'line\nline\nline\nline\nline\nline'
  box.types(six)
  t.mock.timers.tick(0)
  assert.deepEqual(box.told.splice(0), [six])
  // All deleted, with one key drawn before the last: that one is in the text view's state again when the last is measured.
  box.types('line\nline\nline\nline', '')
  t.mock.timers.tick(0)
  assert.deepEqual(box.told.splice(0), [''])
  t.mock.timers.tick(100)
  box.draws()
  assert.ok(Math.abs(box.tall() - 1) < 0.1, `${box.tall()} lines tall`)
  // Return sends the last key too, with none of them told yet.
  box.types('a', 'ab')
  box.sends(() => BOXES.get('pane').send())
  assert.deepEqual(box.told, ['ab'])
  t.mock.timers.tick(0)
  assert.deepEqual(box.told, ['ab', 'sent ab'])
  t.mock.timers.tick(100)
  assert.equal(box.told.length, 2)
})

test('a picture pasted is the box\'s to take, and a box that takes none says so until the next key', () => {
  for (const os of ['ios', 'android']) {
    const box = field(os, PLACES['the chat, iPhone Duo open']), took = [], sent = { nativeEvent: { files: ['a picture'], unreadable: 1 } }
    const takes = box.is({ value: '', onFiles: (...what) => took.push(what) }, () => 1)
    assert.equal(takes.room.props.takes, true)
    takes.room.props.onFiles(sent)
    assert.deepEqual(took, [[['a picture'], 1]])
    const none = field(os, PLACES['a reply, a small iPhone'])
    let now = none.is({ value: '' }, () => 1)
    assert.deepEqual([now.room.props.takes, now.said], [false, []])
    now.room.props.onFiles(sent)
    now = none.is({ value: '' }, () => 1)
    assert.deepEqual(now.said, ['none here'])
    now.text.props.onChangeText('a')
    assert.deepEqual(none.is({ value: 'a' }, () => 1).said, [])
    assert.equal(none.is({ value: '', editable: false }, () => 1).room, undefined, 'one that is off takes nothing')
  }
})

// The model above is React Native's own order: a release that measures the words it is given may need none of this.
test('React Native measures a text view before it takes the words it is given', () => {
  const source = readFileSync(join(app, 'node_modules/react-native/ReactCommon/react/renderer/components/textinput/BaseTextInputShadowNode.h'), 'utf8')
  assert.match(source, /Size measureContent\((?:(?!\n  \}).)*attributedStringBoxToMeasure\(layoutContext\)/s)
  assert.match(source, /void layout\(LayoutContext layoutContext\) override\s*\{\s*updateStateIfNeeded\(layoutContext\);/)
  assert.match(source, /if \(meaningfulState\) \{\s*const auto &stateData = BaseShadowNode::getStateData\(\);\s*auto attributedStringBox = stateData\.attributedStringBox;/)
})
