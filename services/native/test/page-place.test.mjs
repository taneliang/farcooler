// Where a page of words is read on from once its width has changed (src/screens/page-place.ts, ov-2285), with no device.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { offsetOf, pagePlaceAt } from '../src/screens/page-place.ts'

const SCROLLED = 500 // The rects are the window's, which a scrolled page's start is above.
const view = (top, height, children = []) => ({ children, getBoundingClientRect: () => ({ top: top - SCROLLED, height }) })
/// A name, then two groups of paragraphs, each of so many letters in lines of `wide`, 10 apart. A mark is beside each.
const page = (wide, groups = [[90, 400, 30], [700, 35, 1200, 80]]) => {
  let y = 0
  const parts = groups.map(group => {
    const from = y += 30
    const rows = group.map(letters => { const top = y, tall = 20 * Math.ceil(letters / wide); y += tall + 10; return view(top, tall, [view(top, 16), view(top, tall)]) })
    return view(from - 30, y - from + 30, [view(from - 30, 0), ...rows])
  })
  return view(0, y, parts)
}
const wide = page(60), narrow = page(25)
const row = (content, group, i) => { const { top, height } = content.children[group].children[i + 1].getBoundingClientRect(); return { top: top + SCROLLED, height } }

test('a paragraph read half-way is read on from there, however each one before it wraps', () => {
  for (const [from, to] of [[wide, narrow], [narrow, wide]]) for (const [group, i] of [[0, 1], [1, 0], [1, 2]]) {
    const was = row(from, group, i), is = row(to, group, i)
    assert.equal(offsetOf(to, pagePlaceAt(from, was.top + was.height / 2)), is.top + is.height / 2, `${group}, ${i}`)
  }
})

test('between two paragraphs it is the next one, and there and back it is the same place', () => {
  const next = row(wide, 1, 1)
  assert.equal(offsetOf(narrow, pagePlaceAt(wide, next.top - 5)), row(narrow, 1, 1).top)
  for (let edge = 40; edge < 700; edge += 7) {
    const back = offsetOf(wide, pagePlaceAt(narrow, offsetOf(narrow, pagePlaceAt(wide, edge))))
    assert.ok(Math.abs(back - edge) <= 40, `${edge} came back as ${back}`)
  }
})

test('at the start, past the end, and with its paragraph gone, it is somewhere in the page', () => {
  assert.equal(offsetOf(narrow, pagePlaceAt(wide, 0)), 0)
  const tall = narrow.getBoundingClientRect().height
  assert.ok(offsetOf(narrow, pagePlaceAt(wide, 1e6)) <= tall)
  const less = page(25, [[90, 400, 30], [700]])
  assert.equal(offsetOf(less, pagePlaceAt(wide, row(wide, 1, 2).top + 5)), less.children[1].getBoundingClientRect().top + SCROLLED)
  assert.equal(offsetOf(view(0, 0), pagePlaceAt(wide, 300)), 0)
})
