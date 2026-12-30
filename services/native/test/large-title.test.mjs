// When a ticket's large title shrinks into the bar (ov-2224, src/screens/large-title.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { shrinks, titled } from '../src/screens/large-title.ts'

test('it shrinks once scrolled past the room it gives back, and grows only at rest', () => {
  assert.equal(shrinks(false, 0), false)
  assert.equal(shrinks(false, 60), false)
  assert.equal(shrinks(false, 61), true)
  // Shrunk, the list has 52 points more and may end that much sooner: it stays shrunk.
  assert.equal(shrinks(true, 61 - 52), true)
  assert.equal(shrinks(true, 0), false)
  // An iPhone's bounce past the start.
  assert.equal(shrinks(true, -30), false)
})

test('only the Activity and the Brief have it large', () => {
  assert.deepEqual([null, 'activity', 'brief', 'terminal', 'changes', 'files'].map(titled), [true, true, true, false, false, false])
})
