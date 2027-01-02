// A ticket opened for a question is one page (ov-2362): when its answers are at the page's foot too (foot-answers.ts), and how
// much of the Activity is under it at first (shown-from.ts). scripts/question-page.mjs measures the page in a browser.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FootAnswers } from '../src/screens/foot-answers.ts'
import { SHOWN, shownFrom } from '../src/shared/shown-from.ts'

test('the answers are at the page\'s foot only while their own place is further down', () => {
  const foot = new FootAnswers()
  let heard = 0
  foot.subscribe(() => { heard++ })
  foot.say('answers')
  foot.sized(400)
  assert.equal(foot.shown(), null, 'not before it is known where they are')
  foot.at(900)
  assert.equal(foot.shown(), 'answers')
  // Drawn again, as when they are off: those are the ones at the foot.
  foot.say('answers, off')
  assert.deepEqual([foot.shown(), heard], ['answers, off', 2])
  foot.scrolled(499)
  assert.deepEqual([foot.shown(), heard], [null, 3], 'their own are on show')
  foot.scrolled(2000)
  foot.say('answers')
  assert.deepEqual([foot.shown(), heard], [null, 3], 'and past them nothing is, or is told of')
  foot.scrolled(0)
  assert.equal(foot.shown(), 'answers')
  foot.sized(119)
  assert.equal(foot.shown(), null, 'over a keyboard on a phone\'s side there is no room for them')
  foot.sized(400)
  foot.took(281)
  assert.equal(foot.shown(), null, 'nor at the largest text, where they would take most of it')
  foot.took(0)
  assert.equal(foot.shown(), null, 'and they don\'t come and go')
  foot.sized(500)
  assert.equal(foot.shown(), 'answers')
  foot.say(null)
  assert.equal(foot.shown(), null, 'nor while a reply is written')
  foot.say('answers')
  assert.equal(foot.shown(), null, 'and after it not before they are measured again')
})

test('the newest of the Activity is there at first, and what arrives takes none away', () => {
  const lines = Array.from({ length: 60 }, (_, i) => `n${i}`)
  assert.equal(shownFrom(lines.slice(0, 5), undefined, undefined), 0)
  assert.equal(shownFrom(lines, undefined, undefined), 60 - SHOWN)
  assert.equal(shownFrom([...lines, 'new'], 'n40', undefined), 40)
  assert.equal(shownFrom(['older', ...lines], 'n40', undefined), 41)
  assert.equal(shownFrom(lines, null, undefined), 0, 'all of them, once asked for')
  assert.equal(shownFrom(lines, 'gone', undefined), 60 - SHOWN)
  // Left further up, it comes back there.
  assert.equal(shownFrom(lines, undefined, 'n12'), 12)
  assert.equal(shownFrom(lines, 'n40', 'n12'), 12)
  assert.equal(shownFrom(lines, undefined, 'page:top'), 60 - SHOWN)
})
