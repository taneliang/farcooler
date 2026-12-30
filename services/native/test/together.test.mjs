// What wraps in the app leaves no short word alone on its last line (ov-2233): it is held to the one before it.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { together } from '../src/shared/together.ts'

const shown = words => together(words).replaceAll('\u00a0', '_')

test('the last word stays with the one before it', () => {
  assert.equal(shown('started 39m ago'), 'started 39m_ago')
  assert.equal(shown('Board: keep the tab across a reload'), 'Board: keep the tab across a_reload')
  assert.equal(shown('Approve the draft for ticket 1900?'), 'Approve the draft for ticket_1900?')
  assert.equal(shown('Plan'), 'Plan')
  assert.equal(shown('Needs you'), 'Needs you')
  assert.equal(shown(''), '')
})

test('a long word stays free, so the pair is never wider than a narrow line', () => {
  assert.equal(shown('Allow cargo test -p farcooler-client?'), 'Allow cargo test -p farcooler-client?')
  assert.equal(shown('Look in crates/daemon/src/workflow_runtime now'), 'Look in crates/daemon/src/workflow_runtime now')
})

test('a row\'s title and its line under it, a question and a ticket\'s agent line are held so, and iOS is asked for it in the rest', () => {
  const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  for (const file of ['shared/plain.ts', 'shared/coded.tsx', 'shared/Ticket.tsx', 'screens/rows.tsx']) assert.match(read(file), /together\(/, file)
  assert.match(read('shared/text.ios.tsx'), /lineBreakStrategyIOS="push-out"/)
})
