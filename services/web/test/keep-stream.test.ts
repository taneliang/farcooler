// The browser's side of crates/rtc/src/keep.rs (ov-1898): what crosses when a
// tunnel goes and another takes the stream up. The frames are written out, so
// a change to the wire the runner speaks fails.

import { describe, expect, it, vi } from 'vitest'

import { BYE_MS, type Carrier, KeptStream } from '../src/client/shared/keep-stream'

const bytes = (text: string) => new TextEncoder().encode(text)
const text = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null)
const count = (n: number) => [0, 0, 0, 0, 0, 0, n >> 8, n & 255]
const TOKEN = Array.from({ length: 32 }, (_, i) => i)
const HELLO = Uint8Array.of(0x10, ...TOKEN)
const data = (s: string) => Uint8Array.of(0, ...bytes(s))

function tunnel() {
  const sent: Uint8Array[] = []
  const closed: (string | undefined)[] = []
  return { sent, closed, send: (m: Uint8Array) => void sent.push(m), close: (why?: string) => void closed.push(why) }
}

function stream() {
  const told = { lost: 0, ended: 0 }
  const s = new KeptStream(() => told.lost++, () => told.ended++)
  return { s, told }
}

/// A stream carried by `first`, whose runner said hello.
function carried() {
  const { s, told } = stream()
  const first = tunnel()
  s.start(first)
  s.heard(first, HELLO)
  return { s, told, first }
}

describe('a stream that moves between tunnels', () => {
  it('sends nothing before the runner says which kind it is', () => {
    const { s } = stream()
    const t = tunnel()
    s.start(t)
    s.write(bytes('SSH-2.0-page'))
    expect(t.sent).toEqual([])
    s.heard(t, HELLO)
    expect(t.sent).toEqual([data('SSH-2.0-page')])
    expect(s.keeps).toBe(true)
  })

  it('goes on where each side stopped', async () => {
    const { s, told, first } = carried()
    s.write(bytes('abc'))
    s.write(bytes('def'))
    s.heard(first, data('hello'))
    expect(text(await s.read())).toBe('hello')
    s.dropped(first)
    expect(told).toEqual({ lost: 1, ended: 0 })
    // Written with no tunnel under it: kept for the next.
    s.write(bytes('ghi'))

    const next = tunnel()
    const moved = s.takeUp(next)
    expect(next.sent).toEqual([Uint8Array.of(0x11, ...TOKEN, ...count(5))])
    // The runner has four of the page's bytes: 'abcd'.
    s.heard(next, Uint8Array.of(0x12, ...count(4)))
    await moved
    expect(next.sent.slice(1)).toEqual([data('ef'), data('ghi')])
    s.heard(next, data(' again'))
    expect(text(await s.read())).toBe(' again')
  })

  it('lets go of what is acked, and acks what arrives', () => {
    const { s, first } = carried()
    s.write(bytes('abc'))
    s.heard(first, Uint8Array.of(1, ...count(3)))
    first.sent.length = 0
    s.heard(first, Uint8Array.of(0, ...new Uint8Array(16_383)))
    s.heard(first, Uint8Array.of(0, ...new Uint8Array(16_383)))
    expect(first.sent).toEqual([])
    s.heard(first, Uint8Array.of(0, 1, 2, 3))
    expect(first.sent).toEqual([Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0x80, 1)])
  })

  it('moves while the old tunnel is still there, and closes that one', async () => {
    const { s, told, first } = carried()
    const next = tunnel()
    const moved = s.takeUp(next)
    s.write(bytes('x'))
    expect(first.sent).toEqual([data('x')])
    s.heard(next, Uint8Array.of(0x12, ...count(0)))
    await moved
    expect(first.closed).toEqual(['replaced'])
    expect(next.sent[1]).toEqual(data('x'))
    s.dropped(first)
    expect(told.lost).toBe(0)
  })

  it('is over when the runner kept nothing', async () => {
    const { s, told, first } = carried()
    s.dropped(first)
    const next = tunnel()
    const moved = s.takeUp(next)
    s.heard(next, Uint8Array.of(0x13))
    await expect(moved).rejects.toThrow('closed')
    expect(told.ended).toBe(1)
    expect(await s.read()).toBeNull()
  })

  it('stays for another try when a tunnel fails before the runner answers', async () => {
    const { s, told, first } = carried()
    s.dropped(first)
    const next = tunnel()
    const moved = s.takeUp(next)
    s.dropped(next)
    await expect(moved).rejects.toThrow('no_path')
    expect(told.ended).toBe(0)
    expect(s.over).toBe(false)
  })

  it('ends on a count the runner can’t have', () => {
    const { s, told, first } = carried()
    s.write(bytes('abc'))
    s.heard(first, Uint8Array.of(1, ...count(9)))
    expect(told.ended).toBe(1)
  })

  it('tells the runner when it is closed for good, and gives the word time to go', () => {
    vi.useFakeTimers()
    try {
      const { s, told, first } = carried()
      s.close()
      expect(told.ended).toBe(1)
      expect(first.sent).toEqual([Uint8Array.of(2)])
      expect(first.closed).toEqual([])
      vi.advanceTimersByTime(BYE_MS)
      expect(first.closed).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says so to a runner whose hello has not come yet', () => {
    const { s } = stream()
    const t = tunnel()
    s.start(t)
    s.close()
    expect(t.sent).toEqual([Uint8Array.of(2)])
  })

  it('is framed, and cannot move, when the hello was lost as the channel opened (ov-1960)', async () => {
    const { s, told } = stream()
    const t = tunnel()
    s.start(t)
    s.write(bytes('SSH-2.0-page'))
    s.heard(t, data('SSH-2.0-sshd'))
    expect(text(await s.read())).toBe('SSH-2.0-sshd')
    // Framed, not the page's own bytes bare.
    expect(t.sent).toEqual([data('SSH-2.0-page')])
    expect(s.keeps).toBe(false)
    s.dropped(t)
    expect(told).toEqual({ lost: 0, ended: 1 })
  })

  it('runs bare over a runner that keeps nothing, and ends with its tunnel', async () => {
    const { s, told } = stream()
    const t = tunnel()
    s.start(t as Carrier)
    s.write(bytes('SSH-2.0-page'))
    s.heard(t, bytes('SSH-2.0-OpenSSH'))
    expect(t.sent.map(text)).toEqual(['SSH-2.0-page'])
    expect(text(await s.read())).toBe('SSH-2.0-OpenSSH')
    expect(s.keeps).toBe(false)
    s.dropped(t)
    expect(told).toEqual({ lost: 0, ended: 1 })
  })
})
