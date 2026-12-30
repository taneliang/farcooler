// Needs you with nothing waiting, on an open iPhone Duo (ov-2228): which landings it shows.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { load } from './load.mjs'
import * as landings from '@farcooler/glacier-core/select/landings'

const { latestLandings } = load('src/screens/Meanwhile.tsx', { '@farcooler/glacier-core/select/landings': landings, 'react-native': { StyleSheet: { create: styles => styles } }, '../shared/theme': { space: {} } })
const row = (id, groupOrder, rank, more = {}) => [id, { id, workspace: 'w', group: `g${groupOrder}`, groupTitle: '', groupOrder, rank, glyph: 'done', commits: [], ...more }]
const state = (...rows) => ({ server: { landingRow: { byId: new Map(rows) } } })

test('the latest five that landed, newest first, and none that is in the gate, waits or failed', () => {
  const days = Array.from({ length: 7 }, (_, i) => row(`l${i}`, 3 + Math.floor(i / 3), i % 3))
  const all = state(...[...days].reverse(), row('gate', 0, 0, { glyph: 'run', steps: [] }), row('waits', 1, 0, { glyph: 'ask' }), row('failed', 2, 0, { glyph: 'fail' }), row('other', 3, -1, { workspace: 'x' }))
  assert.deepEqual(latestLandings('w')(all), ['l0', 'l1', 'l2', 'l3', 'l4'])
  assert.deepEqual(latestLandings('w')(state()), [])
})
