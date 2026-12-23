// The notes on Needs you about the enrolled runners (src/client/fleet.ts,
// ov-861): each that can't be reached is a line of its own.

import { expect, it } from 'vitest'

import { Fleet, type RunnerNote } from '../src/client/fleet'

function fleet() {
  let last: RunnerNote[] = []
  const set = new Fleet(notes => (last = notes))
  set.add('r1', 'studio')
  set.addUnreachable('r2', 'nas', 'nas is only reachable at an address.')
  set.add('r3', 'build-box')
  return { set, last: () => last }
}
const NAS = { runner: 'r2', text: 'nas is only reachable at an address.', retry: undefined }

it('opens a ticket on a runner it connects to, up or not, and on no other', () => {
  const { set } = fleet()
  set.unreachable('r3', 'gone', 'Reconnect')
  expect(['r1', 'r2', 'r3', 'nobody'].map(id => set.opens(id))).toEqual([true, false, true, false])
})

it('says a runner is being connected to, and lists a runner it can never reach', () => {
  const { set, last } = fleet()
  set.up('r1')
  set.connecting('r3')
  expect(last()).toEqual([NAS, { runner: 'r3', text: 'Connecting to build-box…' }])
})

it('says why a runner is unreachable and what to press, until it is back', () => {
  const { set, last } = fleet()
  set.connecting('r3')
  set.unreachable('r3', 'build-box didn’t answer.', 'Connect')
  expect(last()).toEqual([NAS, { runner: 'r3', text: 'build-box didn’t answer.', retry: 'Connect' }])
  set.up('r3')
  expect(last()).toEqual([NAS])
})

it('says nothing once stopped', () => {
  const { set, last } = fleet()
  set.stop()
  set.unreachable('r1', 'gone')
  expect(last()).toEqual([])
})
