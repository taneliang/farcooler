/// ov-1623: a leaving page's links say their word before any connection
/// starts to close, whatever order they were added in, and each close waits
/// for that word's microtasks, never for a task.

import { describe, expect, it } from 'vitest'

import { afterMicrotasks, LEAVE_HOPS, pageLeave } from '../src/client/page-leave'

function page() {
  const target = new EventTarget()
  const hide = (persisted: boolean) => {
    const e = new Event('pagehide') as Event & { persisted: boolean }
    Object.defineProperty(e, 'persisted', { value: persisted })
    target.dispatchEvent(e)
  }
  return { leave: pageLeave(target), hide }
}

/// A word written the way the wasm client writes: a few awaits deep.
async function say(log: string[], depth: number) {
  for (let i = 0; i < depth; i++) await Promise.resolve()
  log.push('word on the channel')
}

describe('a page going away', () => {
  it('lets every link say its word before any connection starts closing', async () => {
    const { leave, hide } = page()
    const log: string[] = []
    // The connection was dialed, and listening, before the link was there.
    leave.tunnels(p => {
      log.push(`tunnel ${p}`)
      afterMicrotasks(() => log.push('closed'))
    })
    leave.links(p => {
      log.push(`link ${p}`)
      void say(log, 12)
    })
    hide(false)
    expect(log).toEqual(['link false', 'tunnel false'])
    for (let i = 0; i < LEAVE_HOPS + 4; i++) await Promise.resolve()
    expect(log).toEqual(['link false', 'tunnel false', 'word on the channel', 'closed'])
  })

  it('stops calling a listener taken off', () => {
    const { leave, hide } = page()
    const log: string[] = []
    const off = leave.tunnels(() => log.push('tunnel'))
    off()
    hide(true)
    expect(log).toEqual([])
  })
})
