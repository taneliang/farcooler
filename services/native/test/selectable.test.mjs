// What a Mac's selectable words are drawn with (ov-2263): a text view, with its own padding taken off only where the
// words' style sets none.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { load } from './load.mjs'

/// As React Native flattens a style.
const flatten = style => Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style || {}
const { Selectable } = load('src/shared/selectable.tsx', {
  'react-native': { Platform: { OS: 'ios', isMacCatalyst: true }, StyleSheet: { flatten }, TextInput: 'TextInput' },
  './text': { Text: 'Text' },
})
const drawn = style => {
  const view = Selectable({ style, children: 'words' })
  assert.equal(view.type, 'TextInput')
  return flatten(view.props.style)
}
/// The top padding a view ends with: the edge beats the shorthands, whatever their order.
const top = style => style.paddingTop ?? style.paddingVertical ?? style.padding

test('a style with padding keeps its top padding', () => {
  assert.equal(top(drawn({ padding: 12 })), 12)
  assert.equal(top(drawn([{ paddingVertical: 4 }, false])), 4)
  assert.equal(top(drawn({ paddingTop: 8 })), 8)
  assert.equal(drawn({ paddingLeft: 30 }).paddingLeft, 30)
})

test('a style with none has none, over the text view\'s own', () => {
  for (const style of [undefined, { color: 'red' }, { paddingBottom: 8 }, { paddingHorizontal: 8 }]) assert.equal(drawn(style).paddingTop, 0)
})

/// A clicked text view keeps the keyboard, so one that can't be edited must not count as typing. Nothing here compiles
/// Swift: this holds that the check is there, ahead of the one for a text field.
test('words that can only be selected leave the plain keys alone', () => {
  const swift = readFileSync(new URL('../modules/fc-device/ios/Keys.swift', import.meta.url), 'utf8')
  assert.match(swift, /if let words = first as\? UITextView, !words\.isEditable \{ return true \}[\s\S]*first as\? UITextInput/)
})
