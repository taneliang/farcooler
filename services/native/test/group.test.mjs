// The groups of rows and the answers natively (ov-2092): each system's card,
// and when a question's answers go two to a line. What they look like is
// scripts/shell-shots.mjs's to check, and a phone's to show.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { load } from './load.mjs'
import { apple } from '../src/shared/theme-apple.ts'
import { material } from '../src/shared/theme-material.ts'
import { space } from '../src/shared/tokens.ts'

const { DOT_IN, headOf, inPairs, lineUnder, MARK, partOf, wordsAt } = load('src/shared/group.ts', {
  './large': { isLarge: load('src/shared/large.ts', { 'react-native': {}, './web': { WEB: false } }).isLarge },
  'react-native': { StyleSheet: { create: styles => styles, hairlineWidth: 0.5 } }, './theme': { space },
})
const { android } = JSON.parse(readFileSync(join(resolve(import.meta.dirname, '..'), 'src/shared/system-values.json'), 'utf8'))
const corners = part => [part.borderTopLeftRadius, part.borderTopRightRadius, part.borderBottomLeftRadius, part.borderBottomRightRadius]

test('iOS\'s group is one inset card with a line between rows', () => {
  const t = apple(true, 'mono')
  assert.deepEqual([[true, false], [false, false], [false, true], [true, true]].map(([a, b]) => corners(partOf(t, a, b))), [[26, 26, 0, 0], [0, 0, 0, 0], [0, 0, 26, 26], [26, 26, 26, 26]])
  assert.deepEqual([partOf(t, false, false).marginHorizontal, partOf(t, false, false).marginBottom], [16, 0])
  assert.ok(lineUnder(t, false))
  assert.equal(lineUnder(t, true), null)
  // It starts at the words, past a mark of another width or none.
  assert.equal(lineUnder(t, false).left, wordsAt(MARK))
  assert.ok(lineUnder(t, false, 24).left > lineUnder(t, false).left)
  assert.ok(lineUnder(t, false, 0).left < lineUnder(t, false).left)
})

test('Material\'s are cards close together, with the outer corners round and no line', () => {
  const t = material(android.light, false, false, false)
  assert.deepEqual([[true, false], [false, false], [false, true]].map(([a, b]) => corners(partOf(t, a, b))), [[12, 12, 4, 4], [4, 4, 4, 4], [4, 4, 12, 12]])
  assert.equal(partOf(t, false, false).marginBottom, 2)
  assert.equal(lineUnder(t, false), null)
  assert.match(t.ripple, /^#[0-9A-F]{6}1A$/)
})

test('every list\'s words start past a mark of one width, and a group\'s count is at its far side (ov-2217)', () => {
  assert.equal(MARK - 2 * DOT_IN, 10)
  const own = ['Board', 'Landings', 'Needs', 'Plan', 'Ticket'].map(name => [name, readFileSync(join(resolve(import.meta.dirname, '..'), `src/shared/${name}.tsx`), 'utf8')])
  for (const [name, source] of own) assert.doesNotMatch(source, /const (DOT|MARK) =|wordsAt\(\d/, `${name} has a mark's width of its own`)
  for (const t of [apple(true, 'mono'), material(android.light, false, false, false)]) assert.equal(headOf(t).headText.flexGrow, 1)
})

test('a command between backticks is drawn as code, and one backtick alone as written', () => {
  const { codeParts, coded } = load('src/shared/coded.tsx', { './text': { Text: 'Text' }, './together': { together: words => words }, './web': { WEB: false } })
  assert.deepEqual(codeParts('Allow `cargo test`?'), ['Allow ', 'cargo test', '?'])
  assert.deepEqual(codeParts('It`s one'), ['It`s one'])
  const t = apple(true, 'mono')
  assert.equal(coded('Keep it?', t), 'Keep it?')
  const [before, code, after] = coded('Allow `cargo test`?', t)
  assert.deepEqual([before, code.props, after], ['Allow ', { style: { fontFamily: 'mono' }, children: 'cargo test' }, '?'])
  // The web's screens are as they were.
  assert.equal(load('src/shared/coded.tsx', { './text': { Text: 'Text' }, './together': { together: words => words }, './web': { WEB: true } }).coded('Allow `x`?', t), 'Allow `x`?')
})

test('an answer is as tall as a touch, and the last one has a line to itself only when the rest are in pairs', () => {
  for (const t of [apple(true, 'mono'), apple(false, 'mono'), material(android.light, false, false, false)]) assert.equal(t.answer.height, t.touch)
  const { lastAlone } = load('src/shared/Action.tsx', { './group': {}, './look': {}, './text': {}, './theme': { space }, './web': { WEB: false }, 'react-native': { StyleSheet: { create: styles => styles } } })
  assert.deepEqual([lastAlone(3, 'half'), lastAlone(2, 'half'), lastAlone(2, 'whole')], [true, false, true])
})

test('short answers go two to a line; one long answer, or large text, gives each its own', () => {
  assert.equal(inPairs(['Allow', 'Deny', 'Reply…'], 1), true)
  assert.equal(inPairs(['Keep it', 'Drop it now and lose the archive'], 1), false)
  assert.equal(inPairs(['Allow', 'Deny'], 1.6), false)
})
