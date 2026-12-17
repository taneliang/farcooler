/// What a tab and the SharedWorker say to each other over a MessagePort
/// (ov-1898): calls with answers, and byte streams.

import type { TunnelConn } from '../tunnel'
import type { Carrier } from './keep-stream'

/// The part of a MessagePort used here.
export interface Port {
  onmessage: ((e: MessageEvent) => void) | null
  postMessage(message: unknown, transfer?: Transferable[]): void
  close(): void
}

/// An answer that hands something over.
export class Handing {
  constructor(readonly value: unknown, readonly transfer: Transferable[]) {}
}

type Handler = (arg: any, ports: readonly MessagePort[]) => unknown

type Wire =
  | { call: string; n?: number; arg: unknown }
  | { answer: number; value?: unknown; error?: { message: string; code?: string; what?: string; detail?: string } }

export class Calls {
  private count = 0
  private readonly waiting = new Map<number, { done: (value: any, ports: readonly MessagePort[]) => void; fail: (e: Error) => void }>()
  private shut = false

  constructor(private readonly port: Port, private readonly handlers: Record<string, Handler>) {
    port.onmessage = e => void this.heard(e.data as Wire, e.ports)
  }

  /// Ask, and wait for the answer. An error crosses as its word. One that
  /// takes longer than `within` ms is `no_answer`.
  call<T = unknown>(method: string, arg: unknown, transfer: Transferable[] = [], within?: number): Promise<T> {
    return this.ask(method, arg, transfer, within, value => value)
  }

  /// `call`, for an answer that hands a port over.
  callForPort(method: string, arg: unknown, within?: number): Promise<MessagePort> {
    return this.ask(method, arg, [], within, (_, ports) => ports[0]!)
  }

  /// Say something nobody answers.
  tell(method: string, arg: unknown = null): void {
    if (!this.shut) this.port.postMessage({ call: method, arg })
  }

  /// The other side is gone: every call waiting fails, and so does any later.
  close(): void {
    this.shut = true
    for (const { fail } of [...this.waiting.values()]) fail(new Error('closed'))
    this.port.close()
  }

  private ask<T>(method: string, arg: unknown, transfer: Transferable[], within: number | undefined, take: (value: any, ports: readonly MessagePort[]) => T): Promise<T> {
    if (this.shut) return Promise.reject(new Error('closed'))
    const n = ++this.count
    return new Promise((resolve, reject) => {
      const timer = within === undefined ? undefined : setTimeout(() => settle(() => reject(new Error('no_answer'))), within)
      const settle = (act: () => void) => {
        clearTimeout(timer)
        if (this.waiting.delete(n)) act()
      }
      this.waiting.set(n, { done: (value, ports) => settle(() => resolve(take(value, ports))), fail: e => settle(() => reject(e)) })
      this.port.postMessage({ call: method, n, arg }, transfer)
    })
  }

  private async heard(message: Wire, ports: readonly MessagePort[]): Promise<void> {
    if ('answer' in message) {
      const waiting = this.waiting.get(message.answer)
      if (!message.error) return waiting?.done(message.value, ports)
      const { message: word, ...rest } = message.error
      return waiting?.fail(Object.assign(new Error(word), rest))
    }
    const { call, n, arg } = message
    try {
      const value = await this.handlers[call]?.(arg, ports)
      if (n === undefined || this.shut) return
      if (value instanceof Handing) this.port.postMessage({ answer: n, value: value.value }, value.transfer)
      else this.port.postMessage({ answer: n, value })
    } catch (e) {
      const { message: word, code, what, detail } = e as Error & { code?: string; what?: string; detail?: string }
      if (n !== undefined && !this.shut) this.port.postMessage({ answer: n, error: { message: word, code, what, detail } })
      else if (n === undefined) console.error(`Far Cooler’s shared connection couldn’t ${call}`, e) // platform copy: a browser console line, never on the page
    }
  }
}

/// A byte stream over a port: bytes both ways, and null for its end.
export function portConn(port: Port, heard: () => void = () => {}): TunnelConn & { finish(): void } {
  const queue: Uint8Array[] = []
  let waiting: ((bytes: Uint8Array | null) => void) | null = null
  let over = false
  const finish = () => {
    if (over) return
    over = true
    port.close()
    waiting?.(null)
    waiting = null
  }
  port.onmessage = ({ data }) => {
    if (over) return
    if (data === null) return finish()
    heard()
    if (!waiting) return void queue.push(data)
    const take = waiting
    waiting = null
    take(data)
  }
  return {
    read() {
      const bytes = queue.shift()
      if (bytes) return Promise.resolve(bytes)
      return over ? Promise.resolve(null) : new Promise(resolve => (waiting = resolve))
    },
    write(bytes) {
      if (over) return
      // Copied: these may be a view into wasm memory, which can't be handed over.
      const copy = bytes.slice()
      port.postMessage(copy, [copy.buffer])
    },
    close() {
      if (!over) port.postMessage(null)
      finish()
    },
    finish,
  }
}

/// The worker's end of a tab's data channel.
export function portCarrier(port: Port, heard: (carrier: Carrier, message: Uint8Array) => void, dropped: (carrier: Carrier) => void): Carrier {
  let over = false
  const carrier: Carrier = {
    send(message) {
      if (!over) port.postMessage(message, [message.buffer])
    },
    close(why) {
      if (over) return
      over = true
      port.postMessage({ close: why })
    },
  }
  port.onmessage = ({ data }) => {
    if (over) return
    if (data !== null) return heard(carrier, data)
    over = true
    dropped(carrier)
  }
  return carrier
}

/// The tab's end: carry messages between its data channel and the worker.
export async function carryOver(conn: TunnelConn & { close(why?: string): void }, port: Port): Promise<void> {
  port.onmessage = ({ data }) => {
    if (data instanceof Uint8Array) conn.write(data)
    else conn.close(data.close)
  }
  for (let bytes = await conn.read(); bytes; bytes = await conn.read()) port.postMessage(bytes, [bytes.buffer])
  port.postMessage(null)
}
