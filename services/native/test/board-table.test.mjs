// What the Board's table is made of (ov-2357): which columns a width has, what a ticket is doing now, and whose agent is on it.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { agentNames } from '@farcooler/glacier-core/select/agents'
import { boardColumns } from '@farcooler/glacier-core/select/layout'
import { nowOf } from '@farcooler/glacier-core/select/plan'
import { rowFaults } from '../scripts/mac-columns.mjs'

const said = (width, mac, scale = 1) => { const { key, now, agent, two } = boardColumns(width, mac, scale); return [key && 'key', now && 'now', agent && 'agent', two].filter(Boolean).join(' ') }

test('a table has the columns that its width has room for', () => {
  const steps = (mac, widths) => widths.map(width => said(width, mac))
  assert.deepEqual(steps(true, [1400, 790, 789, 670, 669, 399, 380, 379, 320]), ['key now agent', 'key now agent', 'key now', 'key now', 'key', 'key', 'key', '', ''])
  assert.deepEqual(steps(false, [1300, 890, 889, 726, 725, 454, 453, 359, 350, 349, 320]), ['key now agent', 'key now agent', 'key now', 'key now', 'key', 'key', 'said', 'said', 'said', 'wrap', 'wrap'])
})

test('larger text leaves room for fewer', () => {
  const count = scale => said(900, false, scale).split(' ').length
  assert.ok(count(1) > count(1.4) && count(1.4) >= count(2))
})

const held = all => ({ byId: new Map(all.map(each => [each.id, each])) })

test('what a ticket is doing is its own row of the Plan', () => {
  const rows = [{ id: 't1', task: 't1', sub: 'Builder · step 3 of 4' }, { id: 't2', sub: 'a row that is no ticket\'s' }]
  const now = id => nowOf(id)({ server: { planRow: held(rows) } })?.sub
  assert.deepEqual(['t1', 't2', 't3'].map(now), ['Builder · step 3 of 4', undefined, undefined])
})

test('the agent on a ticket is the newest at work, an engine\'s step too, and else the last that was', () => {
  const agents = [
    { id: 'a1', ticket: 't1', harness: 'Claude' }, { id: 'a3', ticket: 't1', harness: 'Codex', stopped: 1 }, { id: 'a2', ticket: 't1', harness: 'Gemini', step: 'build' },
    { id: 'a4', ticket: 't2', harness: 'Claude', stopped: 1 }, { id: 'a5', ticket: 't2', harness: 'Codex', stopped: 2 },
    { id: 'a6', ticket: 't3', harness: 'Claude', orchestrator: true }, { id: 'a7', ticket: 't3', harness: 'bash', shell: true }, { id: 'a8', ticket: 't3' },
  ]
  const state = { server: { agent: held(agents) } }, nameOn = agentNames()
  assert.deepEqual(['t1', 't2', 't3', 't4'].map(id => nameOn(id)(state)), ['Gemini', 'Codex', undefined, undefined])
  // Worked out again only as the agents change.
  assert.equal(nameOn('t4')({ server: { agent: held([...agents, { id: 'a9', ticket: 't4', harness: 'Claude' }]) } }), 'Claude')
})

test('a Mac\'s walk tells rows that moved, or that are another height, from those that did not', () => {
  const rows = (top, tall) => Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`ticket:t-${i}`, [top + i * tall, tall]]))
  assert.deepEqual(rowFaults(rows(200, 24), rows(200, 24)), [])
  assert.match(rowFaults(rows(200, 24), rows(228, 24)).join(), /^10 of 10 rows moved: ticket:t-0 from 200, 24 to 228, 24/)
  assert.match(rowFaults(rows(200, 28), rows(200, 28)).join(), /^10 of 10 rows are not 24 high/)
  assert.match(rowFaults(rows(200, 24), {}).join(), /^only 0 rows/)
})
