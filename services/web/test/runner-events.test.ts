// One connection, many listeners (ov-1764): WebRunner.subscribe holds a
// single listener, so the page shares one feed.

import { describe, expect, it } from 'vitest'

import { eventFeed } from '../src/client/runner-events'

function runner() {
  let held: ((json: string) => void) | null = null
  return {
    subscribe(listener?: ((json: string) => void) | null) {
      held = listener ?? null
    },
    send(json: string) {
      held?.(json)
    },
    get open() {
      return held !== null
    },
  }
}

describe('the event feed', () => {
  it('gives every listener each event, and a listener leaving does not drop the others', () => {
    const r = runner()
    const a: string[] = []
    const b: string[] = []
    const stopA = eventFeed(r).listen(j => a.push(j))
    eventFeed(r).listen(j => b.push(j))
    r.send('1')
    stopA()
    r.send('2')
    expect(a).toEqual(['1'])
    expect(b).toEqual(['1', '2'])
    expect(r.open).toBe(true)
  })

  it('lets go of the connection when the last listener leaves, and takes it again after', () => {
    const r = runner()
    const stop = eventFeed(r).listen(() => {})
    stop()
    expect(r.open).toBe(false)
    const seen: string[] = []
    eventFeed(r).listen(j => seen.push(j))
    r.send('x')
    expect(seen).toEqual(['x'])
  })
})
