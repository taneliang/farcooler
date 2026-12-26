// When the tests' Chrome runs without its own sandbox: only in a view that can't give it one (ov-2167).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { confinedAlready } from './chrome-page.mjs'

test('Chrome keeps its sandbox wherever one can start', () => {
  const never = () => assert.fail('asked for a namespace it had no need of')
  assert.equal(confinedAlready('         0          0 4294967295\n', never), false, 'an ordinary Linux')
  assert.equal(confinedAlready('0 1000 1\n1 100000 65536\n', never), false, 'a container with its own root')
  assert.equal(confinedAlready('', never), false, 'not Linux')
  assert.equal(confinedAlready('1000 1000 1\n', () => true), false, 'a view that lets Chrome make a namespace')
  assert.equal(confinedAlready('1000 1000 1\n', () => false), true, "the engine's view of a step")
})
