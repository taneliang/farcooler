// What the Mac run holds a column's title, search field and rows to (ov-2343, scripts/mac-edges.mjs).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { boardEdges, ticketEdges } from '../scripts/mac-edges.mjs'

const line = (word, x, y, w = 60, h = 20) => ({ role: 'AXStaticText', words: [word], frame: [x, y, w, h] })
const board = ({ title = 236, search = 236, wide = 288, tall = 20 } = {}) => [line('Board', 40, 100), line('Board', title, 40, 60, tall), line('Search tickets', search, 70, wide, 28), line('ticket:t-1960', 236, 120, 288, 50)]

test('one edge passes, and each part off it is said', () => {
  assert.deepEqual(boardEdges(board()).faults, [])
  assert.deepEqual(boardEdges(board({ title: 237 })).faults, [])
  assert.match(boardEdges(board({ title: 241 })).faults.join(), /title starts at 241/)
  // As the Mac had it: the field at the column's side, and 8 past the cards.
  assert.match(boardEdges(board({ search: 220, wide: 312 })).faults.join(), /search field starts at 220/)
  assert.match(boardEdges(board({ wide: 296 })).faults.join(), /search field ends at 532/)
  assert.match(boardEdges(board({ tall: 40 })).faults.join(), /large/)
  assert.match(boardEdges([]).faults.join(), /no search field/)
})

test('a ticket\'s title starts where the line under it does', () => {
  const held = x => [line('A title', x, 20), line('ov-1 · filed 1m ago', 556, 60)]
  assert.deepEqual(ticketEdges(held(556), /^A title$/).faults, [])
  assert.match(ticketEdges(held(560), /^A title$/).faults.join(), /at 560, and the line under it at 556/)
})
