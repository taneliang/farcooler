// Every list in the app is one shared piece (src/screens/kept-list.tsx, ov-2169), which comes back at its row after a tab
// switch: ov-2168 gave that to two lists, and the next three hadn't it. Here a list that isn't that piece fails, and the
// piece's sums (kept-place.ts) are checked. test/tab-frame.test.mjs switches the tabs.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'

import { drawnTo, edgeOf, enoughFor, placeAt, resized, revealAt, sameBefore } from '../src/screens/kept-place.ts'

const app = resolve(import.meta.dirname, '..')
const THE_LIST = 'src/screens/kept-list.tsx'
/// What scrolls and is no list of rows: a page of settings, one question or landing (over its ticket too), a sheet or dialog, the palette (from its top), a row of attached files, the Mac's first open.
const SCROLLS = [
  'src/screens/Account.tsx', 'src/screens/Runner.tsx', 'src/screens/Updates.tsx',
  'src/screens/attaching.tsx', 'src/screens/item-page.tsx', 'src/screens/palette.tsx', 'src/screens/reply.tsx', 'src/screens/sheet-box.tsx', 'src/screens/sheet-page.tsx', 'src/screens/ticket-kit.tsx', 'src/screens/TicketScreen.tsx', 'src/screens/Welcome.tsx', 'src/wiring/spaces-menu.tsx',
]
const SYSTEMS = 'src/screens/Workspaces.ios.tsx'
/// The test build's own, which no one else has: a list timed beside ours, and its checks.
const ours = file => !file.startsWith('src/test-setup/')
const LISTS = /^(FlatList|SectionList|VirtualizedList|VirtualizedSectionList|FlashList|LegendList|LazyColumn|List)$/
/// Where a list could come from: React Native, the system's own, or a package of lists.
const FROM = /^(react-native(-[\w-]+)?|@expo\/ui|@react-native\/virtualized-lists|@shopify\/flash-list|@legendapp\/list)(\/|$)/

/// What in `text` is a list, or scrolls, that doesn't keep its place.
function strays(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found = []
  const whole = new Set() // names a package goes by here
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || node.importClause?.isTypeOnly || !FROM.test(node.moduleSpecifier.text)) continue
    if (/virtualized-lists|flash-list|legendapp/.test(node.moduleSpecifier.text)) found.push(node.moduleSpecifier.text)
    const named = node.importClause?.namedBindings
    if (named && ts.isNamespaceImport(named)) whole.add(named.name.text)
    else for (const each of named?.elements ?? []) {
      const name = (each.propertyName ?? each.name).text
      if (each.isTypeOnly) continue
      if (LISTS.test(name) || (name === 'ScrollView' && !SCROLLS.includes(file))) found.push(name)
      if (name === 'Animated') whole.add(each.name.text)
    }
  }
  const look = node => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && whole.has(node.expression.text) && (LISTS.test(node.name.text) || node.name.text === 'ScrollView')) found.push(node.getText(source))
    ts.forEachChild(node, look)
  }
  look(source)
  return found
}

test('every list in the app is the one that keeps its place', () => {
  const files = readdirSync(join(app, 'src'), { recursive: true }).map(file => `src/${file}`).filter(file => /\.tsx?$/.test(file) && ours(file))
  const read = file => readFileSync(join(app, file), 'utf8')
  assert.ok(files.includes(THE_LIST) && strays(THE_LIST, read(THE_LIST)).includes('FlatList'))
  // SwiftUI's own keeps its place itself, and is the only one (ov-2246).
  assert.deepEqual(strays(SYSTEMS, read(SYSTEMS)), ['List'])
  for (const file of files) if (file !== THE_LIST && file !== SYSTEMS) assert.deepEqual(strays(file, read(file)), [], `${file}: draw a list of rows with KeptList (${THE_LIST}). What isn't one goes in SCROLLS here`)
  // The five it was made for, and the app's own three since.
  for (const [file, count] of [['needs-kit', 1], ['board-kit', 1], ['landings-kit', 1], ['ticket-kit', 1], ['NativeOrchestrator', 1], ['Home', 1], ['plan-kit', 1], ['workspaces-drawn', 1]]) {
    assert.equal(read(`src/screens/${file}.tsx`).match(/<KeptList\b/g)?.length, count, file)
  }
})

test('a list that doesn\'t is found, however it is asked for', () => {
  for (const planted of [
    `import { FlatList } from 'react-native'`, `import { View, SectionList as Rows } from 'react-native'`, `import { ScrollView } from 'react-native'`,
    `import { Animated } from 'react-native'\nexport const a = () => <Animated.FlatList />`, `import * as RN from 'react-native'\nexport const a = () => <RN.FlatList />`,
    `import { FlashList } from '@shopify/flash-list'`, `import { List } from '@expo/ui/swift-ui'`, `import { LazyColumn } from '@expo/ui/jetpack-compose'`,
  ]) assert.notDeepEqual(strays('src/screens/new-kit.tsx', planted), [], planted)
  for (const fine of [`import type { FlatListProps } from 'react-native'`, `import { View, type ScrollView } from 'react-native'`, `import { KeptList } from './kept-list'`]) {
    assert.deepEqual(strays('src/screens/new-kit.tsx', fine), [], fine)
  }
})

const rows = (lines, heights, before = 0) => ({ lines, before, height: line => heights[line] })

test('the line at the top of the view stays there when every row wraps to a new width', () => {
  const lines = ['new', 'b', 'c', 'old']
  const was = rows(lines, { new: 40, b: 100, c: 60, old: 80 }, 12)
  const place = placeAt(was, 12 + 90)
  assert.deepEqual([place.line, place.through], ['b', 0.5])
  assert.equal(edgeOf(was, place), 12 + 90)
  // Narrower: the rows grow, one arrives, and the same half line is found again.
  assert.equal(edgeOf(rows(['newest', ...lines], { newest: 20, new: 60, b: 180, c: 90, old: 120 }, 12), place), 12 + 20 + 60 + 90)
  // Above the first row is the first row.
  assert.deepEqual([placeAt(was, 3).line, placeAt(was, 3).through], ['new', 0])
})

test('past the last row, in the padding there, is that row\'s end', () => {
  const lines = ['new', 'b', 'old'], heights = { new: 40, b: 100, old: 60 }
  const was = rows(lines, heights, 12)
  for (const past of [0, 5]) {
    const place = placeAt(was, 212 + past)
    assert.deepEqual(place, { line: 'old', through: 1, into: 60, past, lines })
    assert.equal(edgeOf(was, place), 212 + past)
    // Questions come before it, older rows after it, and it is still the end of the same row, also at a new width.
    const now = ['asked', ...lines, 'older'], tall = { ...heights, asked: 150, older: 70 }
    assert.equal(edgeOf(rows(now, tall, 12), place), 362 + past)
    const wrapped = resized(was, place, { width: 400, height: 60 }, { width: 200, height: 130 }, true)
    assert.equal(edgeOf(rows(now, { ...tall, old: 130 }, 12), wrapped), 432 + past)
  }
  // The last row there that draws anything.
  assert.equal(placeAt(rows([...lines, 'none'], { ...heights, none: 0 }, 12), 212).line, 'old')
})

test('where React Native guessed at the room of rows it took away, a row is where it is drawn', () => {
  const lines = ['asked', 'a', 'b', 'c', 'd'], heights = { asked: 150, a: 20, b: 20, c: 50, d: 50 }
  // The room for a and b is 100 and not 40: c and d are drawn 60 further on.
  const now = { ...rows(lines, heights, 12), top: line => ({ asked: 12, c: 262, d: 312 })[line] }
  const place = placeAt(now, 272)
  assert.deepEqual([place.line, place.into], ['c', 10])
  assert.equal(edgeOf(now, place), 272)
  // One read before that is drawn where it was: each time by the rows round it.
  assert.equal(edgeOf(now, placeAt(rows(lines.slice(1), heights, 12), 62)), 272)
  assert.deepEqual([placeAt(now, 362).line, placeAt(now, 362).past], ['d', 0], 'the end of the last')
  assert.equal(edgeOf(now, placeAt(now, 20)), 20)
  // Heights with fractions, of which the system says whole ones, are gone by.
  assert.equal(edgeOf({ ...now, top: line => ({ c: 202.6 })[line] }, place), 212)
})

test('a row that has gone is stood for by the next one, or the end of the one before, and the list doesn\'t scroll', () => {
  const heights = { a: 50, b: 50, c: 50, d: 50 }
  const place = placeAt(rows(['a', 'b', 'c', 'd'], heights), 60)
  assert.equal(place.line, 'b')
  assert.equal(edgeOf(rows(['a', 'c', 'd'], heights), place), 60)
  assert.equal(edgeOf(rows(['x', 'a', 'd'], { ...heights, x: 30 }), place), 90)
  assert.equal(edgeOf(rows(['a'], heights), place), 60)
  assert.equal(edgeOf(rows(['x'], { x: 30 }), place), null)
})

test('a row that itself moved isn\'t followed: the rows round it that stayed say where the place is', () => {
  const lines = ['a', 'b', 'c', 'd', 'e', 'f']
  const heights = { a: 50, b: 50, c: 50, d: 50, e: 50, f: 50, x: 30 }
  const place = placeAt(rows(lines, heights), 110)
  const at = now => edgeOf(rows(now, heights), place)
  assert.equal(place.line, 'c')
  assert.equal(at(['a', 'b', 'd', 'e', 'f', 'c']), 110, 'to the end')
  assert.equal(at(['a', 'b', 'd', 'c', 'e', 'f']), 110, 'one down')
  assert.equal(at(['c', 'a', 'b', 'd', 'e', 'f']), 160, 'to the start, over the rest')
  assert.equal(at(['x', 'a', 'b', 'd', 'e', 'f', 'c']), 140, 'and another came before it')
  assert.equal(at(['a', 'b', 'e', 'f', 'd', 'c']), 110, 'with the next one')
  // Another row's move is still held against, wherever that was.
  assert.equal(at(['b', 'c', 'd', 'e', 'f', 'a']), 60, 'one before it went after it')
  assert.equal(at(['d', 'a', 'b', 'c', 'e', 'f']), 160, 'the next one went before it')
  assert.equal(at(['f', 'a', 'b', 'c', 'd', 'e']), 160, 'the last one went before it')
  // Where it went needn't be laid out for the place to be known.
  assert.equal(drawnTo(rows(['a', 'b', 'd', 'e', 'f', 'c'], { a: 50, b: 50 }), place), true)
})

test('a row in a conversation with little on show shows no more of itself at a new width, and is back where it was at the old one', () => {
  // Of the note only the room under its words is on show: twice that would be a line of them, and the first that is read.
  const lines = ['new', 'note', 'old'], all = rows(lines, { new: 100, note: 110, old: 60 }), grown = rows(lines, { new: 100, note: 220, old: 60 })
  const [wide, narrow, wider] = [{ width: 740, height: 110 }, { width: 440, height: 220 }, { width: 900, height: 40 }]
  const place = placeAt(all, 130), there = resized(all, place, wide, narrow, true)
  assert.equal(edgeOf(grown, there), 130)
  assert.equal(edgeOf(grown, resized(all, place, undefined, narrow, true)), 130, 'and in a list that is made again')
  assert.equal(edgeOf(all, resized(all, there, narrow, wide, true)), 130, 'and back')
  assert.equal(edgeOf(all, resized(all, resized(all, place, wide, wider, true), wider, wide, true)), 130, 'and by way of any other width')
  // With more of it on show, its share, and so in any other list.
  assert.equal(edgeOf(grown, resized(all, placeAt(all, 160), wide, narrow, true)), 220)
  assert.equal(edgeOf(grown, resized(all, place, wide, narrow, false)), 160)
  // Kept from before as a share alone, which says nothing of how little that was.
  assert.equal(resized(all, { line: 'note', through: 0.25, into: 0, past: 0, lines }, undefined, narrow, true).into, 55)
})

test('a row being read that opens, closes or grows stays under its title, and one that wraps to a new width stays at its line', () => {
  const lines = ['a', 'b', 'c'], closed = { width: 400, height: 50 }, open = { width: 400, height: 200 }
  const at = (height, place) => edgeOf(rows(lines, { a: 50, b: height, c: 50 }), place)
  const all = rows(lines, { a: 50, b: 50, c: 50 })
  const place = placeAt(all, 80)
  const opened = resized(all, place, closed, open, false)
  assert.equal(at(200, opened), 80, 'opened: the list does not scroll')
  assert.equal(at(50, resized(all, opened, open, closed, false)), 80, 'and closed')
  // Read further down, it closes to its foot, and no further.
  const deep = placeAt(rows(lines, { a: 50, b: 200, c: 50 }), 200)
  assert.equal(at(50, resized(all, deep, open, closed, false)), 100)
  // Turned while it is open, the same share of it is over the edge, there and back, and after that it closes as before.
  const turned = resized(all, opened, open, { width: 800, height: 100 }, false)
  assert.equal(at(100, turned), 65)
  assert.equal(at(50, resized(all, turned, { width: 800, height: 100 }, { width: 800, height: 50 }, false)), 65)
  assert.equal(at(200, resized(all, turned, { width: 800, height: 100 }, open, false)), 80)
  // In a thread a row counts from its foot: written on by 150 there, its line at the top of the view is that much further up.
  assert.equal(at(200, resized(all, place, closed, open, true)), 230)
  assert.equal(at(100, resized(all, place, closed, { width: 200, height: 100 }, true)), 110, 'and at a new width, its share')
  // One that draws nothing for a moment has its place again after it.
  const none = resized(all, place, closed, { width: 400, height: 0 }, false)
  assert.equal(at(50, resized(all, none, { width: 400, height: 0 }, closed, false)), 80)
  // One that went elsewhere in the list says nothing of the place, however tall it gets.
  const went = rows(['a', 'c', 'b'], { a: 50, b: 50, c: 50 })
  const three = placeAt(rows(['a', 'b', 'c', 'd'], { a: 50, b: 50, c: 50, d: 50 }), 80)
  assert.equal(resized({ ...went, lines: ['a', 'c', 'd', 'b'] }, three, closed, { width: 400, height: 10 }, false), three)
})

test('a place is known once every row before it is drawn, also one that draws nothing', () => {
  const lines = ['question', 'a', 'b', 'c']
  const place = { line: 'b', through: 0, into: 0, past: 0, lines: ['a', 'b', 'c'] }
  assert.equal(drawnTo(rows(lines, { a: 50, b: 50, c: 50 }), place), false, 'a question has come, and is not laid out')
  assert.equal(drawnTo(rows(lines, { question: 0, a: 50 }), place), true)
  assert.equal(drawnTo(rows(lines, { question: 200, a: 50, b: 50 }), place), true, 'what is after it says nothing')
})

test('the rows up to a place are enough for it, unless another stands for its own or it is past that one\'s end', () => {
  const lines = ['a', 'b', 'c', 'd', 'e', 'f'], place = { line: 'd', through: 0.5, into: 25, past: 0, lines }
  assert.equal(enoughFor(lines, place), 4)
  assert.equal(enoughFor(['new', ...lines, 'older'], place), 5)
  assert.equal(enoughFor(['a', 'd', 'b', 'c', 'e', 'f'], place), 0, 'moved to before the one that stands for it')
  assert.equal(enoughFor(['a', 'b', 'c', 'e', 'f', 'd'], place), 0, 'or after it')
  assert.equal(enoughFor(['a', 'b', 'c', 'e', 'f'], place), 0, 'gone')
  assert.equal(enoughFor([...lines, 'older'], { ...place, line: 'f', through: 1, past: 5 }), 0)
})

test('only what comes, goes or moves before a row can move it', () => {
  const were = ['a', 'b', 'c', 'd']
  assert.equal(sameBefore('c', were, were), true)
  assert.equal(sameBefore('c', were, ['a', 'b', 'c', 'older', 'd']), true, 'after it')
  assert.equal(sameBefore('c', were, ['new', 'a', 'b', 'c', 'd']), false, 'one came')
  assert.equal(sameBefore('c', were, ['b', 'c', 'd']), false, 'one went')
  assert.equal(sameBefore('c', were, ['b', 'a', 'c', 'd']), false, 'two changed places')
  assert.equal(sameBefore('c', were, ['a', 'b', 'd']), false, 'its own went')
})

test('rows never drawn, passed in a jump, are taken to be as tall as the others', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `r${i}`)
  const drawn = { r0: 40, r1: 60, r15: 50, r16: 50 }
  const place = placeAt(rows(lines, drawn), 15 * 50 + 10)
  assert.deepEqual([place.line, place.through], ['r15', 0.2])
  assert.equal(edgeOf(rows(lines, drawn), place), 760)
  assert.equal(placeAt(rows(lines, {}), 100), null, 'nothing is drawn yet')
})

test('a row the keys go to is brought out from under the header and the group\'s sticky head', () => {
  const lines = ['head:a', 'one', 'two', 'three', 'head:b', 'four']
  const list = rows(lines, { 'head:a': 30, one: 50, two: 50, three: 50, 'head:b': 30, four: 50 }, 10)
  const view = { offset: 0, height: 100, covered: 0, stuck: [0, 4] }
  const at = (line, over) => revealAt(list, line, { ...view, ...over })
  // `two` is from 90 to 140, and the head over the view is 30 tall.
  assert.equal(at('two', { offset: 90 }), 60, 'wholly under the head')
  assert.equal(at('two', { offset: 70 }), 60, 'partly under it')
  assert.equal(at('two', { offset: 60 }), null, 'right under it')
  assert.equal(at('two', { offset: 90, covered: 40 }), 20, 'and under a header too')
  assert.equal(at('two', { offset: 90, stuck: [] }), null, 'no head, so it is at the top of the view')
  assert.equal(at('four', {}), 170, 'below the view: its foot at the foot')
  assert.equal(at('gone', {}), null)
})
