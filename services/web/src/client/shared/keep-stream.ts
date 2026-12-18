/// The SSH byte stream that outlives the tunnel under it (ov-1898): the
/// browser's side of `crates/rtc/src/keep.rs`, which holds the wire's table.
///
/// The SharedWorker runs SSH over one of these. A tab's data channel carries
/// it; when that tab goes, another's takes it up where it stopped, and SSH
/// never notices. Each side holds what it sent until the other has it.
///
/// A runner older than this sends sshd's bytes bare. The first message tells
/// them apart, and a bare stream ends with its tunnel, as before.

import type { TunnelConn } from '../tunnel'

/// The data channel's `protocol` for a new stream, and for taking one up.
export const NEW_STREAM = 'fc-keep.1'
export const TAKE_UP_STREAM = 'fc-resume.1'

const DATA = 0
const ACK = 1
const BYE = 2
const HELLO = 0x10
const TAKE_UP = 0x11
const RESUMED = 0x12
const GONE = 0x13
/// The most one message carries, its kind included.
const MESSAGE = 16 * 1024
/// How many bytes arrive between two acks; far less than the runner's window.
const ACK_EVERY = 32 * 1024
/// How long the runner has to answer a channel that takes the stream up.
export const TAKE_UP_WAIT_MS = 10_000

/// How long a tunnel has to carry the last word.
export const BYE_MS = 1_000

/// One tab's data channel, a message at a time.
export interface Carrier {
  send(message: Uint8Array): void
  close(why?: string): void
}

function frame(kind: number, ...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(1 + parts.reduce((n, p) => n + p.length, 0))
  out[0] = kind
  let at = 1
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

function countBytes(n: number): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(n))
  return out
}

function countOf(body: Uint8Array): number | null {
  return body.length === 8 ? Number(new DataView(body.buffer, body.byteOffset, 8).getBigUint64(0)) : null
}

export class KeptStream implements TunnelConn {
  private carrier: Carrier | null = null
  private token: Uint8Array | null = null
  /// Whether the runner is one that keeps nothing. Null until it has spoken.
  private bare: boolean | null = null
  /// What was written and not acked, in messages' worths; `from` is where the
  /// first starts in the stream, `next` the first not yet sent on this carrier.
  private held: Uint8Array[] = []
  private from = 0
  private next = 0
  private arrived = 0
  private told = 0
  private readonly queue: Uint8Array[] = []
  private waiting: ((bytes: Uint8Array | null) => void) | null = null
  private heardAt: number
  private taking: { carrier: Carrier; done: () => void; fail: (word: string) => void } | null = null
  /// No more bytes will come, and no tunnel can take it up.
  over = false

  /// `lost` is told when the carrier goes with nothing to replace it; `ended`
  /// once, when the stream is over.
  constructor(private readonly lost: () => void, private readonly ended: () => void, private readonly now: () => number = () => Date.now()) {
    this.heardAt = now()
  }

  get carried(): boolean {
    return this.carrier !== null
  }

  /// Whether another tunnel can take it up: the runner is one that keeps it.
  get keeps(): boolean {
    return this.token !== null
  }

  /// Milliseconds since the runner was heard from.
  quietMs(): number {
    return this.now() - this.heardAt
  }

  /// The first tunnel, dialed as `NEW_STREAM`.
  start(carrier: Carrier): void {
    this.carrier = carrier
    this.heardAt = this.now()
  }

  /// Move to `carrier`, dialed as `TAKE_UP_STREAM`. The one before, if it is
  /// still there, goes on until the runner has answered. Rejects with a word.
  takeUp(carrier: Carrier): Promise<void> {
    if (this.over || !this.token) {
      carrier.close()
      return Promise.reject(new Error('closed'))
    }
    this.taking?.fail('closed')
    return new Promise((resolve, reject) => {
      const settle = (act: () => void) => {
        if (this.taking?.carrier !== carrier) return
        clearTimeout(timer)
        this.taking = null
        act()
      }
      const fail = (word: string) => settle(() => {
        carrier.close()
        reject(new Error(word))
      })
      const timer = setTimeout(() => fail('no_answer'), TAKE_UP_WAIT_MS)
      this.taking = { carrier, done: () => settle(resolve), fail }
      carrier.send(frame(TAKE_UP, this.token!, countBytes(this.arrived)))
    })
  }

  /// A message came over `carrier`.
  heard(carrier: Carrier, message: Uint8Array): void {
    if (this.over || message.length === 0) return
    if (carrier === this.taking?.carrier) return this.answered(carrier, message)
    if (carrier !== this.carrier) return
    this.heardAt = this.now()
    if (this.bare === null) {
      // A bare stream starts with sshd's own text, which is never a frame's
      // kind. A runner that keeps the stream starts with HELLO; but that one
      // message can be lost as the channel opens, and the first heard is then
      // its data. That stream is framed all the same, with no token to take
      // it up by: it ends with its tunnel, as a bare one does (ov-1960).
      this.bare = message[0] !== HELLO && message[0] !== DATA
      if (message[0] === HELLO) {
        this.token = message.slice(1)
        return this.flush()
      }
      this.flush()
    }
    if (this.bare) return this.deliver(message)
    const body = message.subarray(1)
    switch (message[0]) {
      case DATA:
        this.arrived += body.length
        if (this.arrived - this.told >= ACK_EVERY) {
          this.told = this.arrived
          carrier.send(frame(ACK, countBytes(this.arrived)))
        }
        return this.deliver(body)
      case ACK: {
        const to = countOf(body)
        if (to === null || !this.acked(to)) this.end()
        return
      }
      // A goodbye, or a word this build doesn't know.
      default:
        return this.end()
    }
  }

  /// `carrier` closed, or its tab went.
  dropped(carrier: Carrier): void {
    if (carrier === this.taking?.carrier) return this.taking.fail('no_path')
    if (carrier !== this.carrier) return
    this.carrier = null
    if (!this.token) return this.end()
    if (!this.over) this.lost()
  }

  read(): Promise<Uint8Array | null> {
    const bytes = this.queue.shift()
    if (bytes) return Promise.resolve(bytes)
    return this.over ? Promise.resolve(null) : new Promise(resolve => (this.waiting = resolve))
  }

  write(bytes: Uint8Array): void {
    if (this.over) return
    // Copied: the caller's bytes may be a view into wasm memory.
    for (let at = 0; at < bytes.length; at += MESSAGE - 1) this.held.push(bytes.slice(at, at + MESSAGE - 1))
    this.flush()
  }

  /// End it, telling the runner not to keep it. The tunnel stays a moment for
  /// that: one closed at once takes the word with it, and the runner, which
  /// closes it on hearing, would keep the stream for nobody.
  close(): void {
    if (this.over) return
    const carrier = this.carrier
    if (carrier && this.bare !== true) {
      carrier.send(frame(BYE))
      this.carrier = null
      setTimeout(() => carrier.close(), BYE_MS)
    }
    this.end()
  }

  private answered(carrier: Carrier, message: Uint8Array): void {
    const taking = this.taking!
    const to = message[0] === RESUMED ? countOf(message.subarray(1)) : null
    // `GONE`, or a runner that went back to one that keeps nothing.
    if (message[0] === GONE || to === null || !this.acked(to)) {
      taking.fail('closed')
      return this.end()
    }
    const old = this.carrier
    this.carrier = carrier
    this.heardAt = this.now()
    this.next = 0
    this.told = this.arrived
    old?.close('replaced')
    taking.done()
    this.flush()
  }

  /// Send what this carrier has not. Nothing goes before the runner has said
  /// which kind it is.
  private flush(): void {
    if (!this.carrier || this.bare === null) return
    if (this.bare) {
      for (const part of this.held.splice(0)) this.carrier.send(part)
      return
    }
    while (this.next < this.held.length) this.carrier.send(frame(DATA, this.held[this.next++]!))
  }

  /// The runner has everything before `to`. False for a count that can't be.
  private acked(to: number): boolean {
    if (to < this.from) return false
    while (this.held.length && this.from + this.held[0]!.length <= to) {
      this.from += this.held.shift()!.length
      this.next = Math.max(0, this.next - 1)
    }
    const into = to - this.from
    if (into > 0) {
      if (!this.held.length) return false
      this.held[0] = this.held[0]!.slice(into)
      this.from = to
    }
    return true
  }

  private deliver(bytes: Uint8Array): void {
    if (!bytes.length) return
    if (this.waiting) {
      const take = this.waiting
      this.waiting = null
      take(bytes)
    } else this.queue.push(bytes)
  }

  private end(): void {
    if (this.over) return
    this.over = true
    this.held = []
    this.taking?.fail('closed')
    this.carrier?.close()
    this.carrier = null
    this.waiting?.(null)
    this.waiting = null
    this.ended()
  }
}
