// A notification already handled in the app comes off the lock screen (ov-1926).

import { describe, expect, it } from 'vitest'

import { withdrawHandled } from '../src/client/notice-withdraw'

function shown(items: unknown) {
  const n = { data: { open: '/?view=needs', items }, closed: false, close() { n.closed = true } }
  return n
}

describe('withdrawing handled notifications', () => {
  it('closes one whose every item left a list just read, and no other', async () => {
    const gone = shown([{ runner: 'run-1', id: 'decision:a' }, { runner: 'run-1', id: 'review:b' }])
    const half = shown([{ runner: 'run-1', id: 'decision:a' }, { runner: 'run-1', id: 'review:c' }])
    const elsewhere = shown([{ runner: 'run-2', id: 'decision:a' }])
    const finished = shown([])
    const plain = { data: { open: '/' }, closed: false, close() { plain.closed = true } }
    const registration = Promise.resolve({ getNotifications: async () => [gone, half, elsewhere, finished, plain] })
    expect(await withdrawHandled([{ runner: 'run-1', ids: ['review:c'] }], registration)).toBe(1)
    expect([gone, half, elsewhere, finished, plain].map(n => n.closed)).toEqual([true, false, false, false, false])
  })

  it('is quiet where the browser has no worker or no notifications', async () => {
    expect(await withdrawHandled([{ runner: 'run-1', ids: [] }], Promise.resolve(undefined))).toBe(0)
    expect(await withdrawHandled([{ runner: 'run-1', ids: [] }], Promise.reject(new Error('no')))).toBe(0)
    expect(await withdrawHandled([], Promise.resolve({ getNotifications: async () => [shown([{ runner: 'r', id: 'x' }])] }))).toBe(0)
  })
})
