'use dom'

/// The core, hidden (ov-1963, ov-1964): a DOM component that draws nothing and
/// loads fc-web, the web client's own wasm (crates/web over crates/client), so
/// the native screens can call its pure functions, and so they have a real
/// runner. Hermes has no WebAssembly; the WebView has. The native side
/// (core/bridge.ts) sends each call through the imperative handle's `ask` and
/// hears it back through `answer`, a native action, with how long it took.
///
/// A runner is a session here, as in a browser tab: fc-web's `connectLocal`
/// over channels the native side holds (runner/wire.ts says why the sockets
/// are there), wrapped in the web client's own `runnerLink`
/// (services/web/src/client/glacier-link.ts) with fc-web's projections. Its
/// reads, follows, pages and writes are `link*` calls; its events go out
/// through `event`. The native side's `PushTransport` decides what to read.
///
/// The module's bytes come in the bundle (scripts/core-module.mjs), not as a
/// file beside it: a DOM component's page may be a file:// URL, which fetch
/// can't read, and an over-the-air update then carries the core with the
/// JavaScript.

import { useDOMImperativeHandle, type DOMImperativeFactory, type DOMProps } from 'expo/dom'
import { useEffect, useRef, type Ref } from 'react'

import init, {
  boardFailure, connectLocal, glacierAgents, glacierBoard, glacierBoardReads, glacierBoardWords, glacierLandings, glacierNeeds,
  glacierPlan, glacierRows, glacierRowsFollow, glacierWords, workFailure, type WebRunner,
} from 'fc-web'
import WASM from 'fc-web-bytes'
import { runnerLink, type LinkedRunner, type Projections } from '@farcooler/web-client/glacier-link'
import type { PushLink, Topic, Write } from '@farcooler/web-client/glacier/app'
import type { RunnerConn } from '@farcooler/web-client/tunnel'
import type { Answer, CoreCall, Fault } from '../core/bridge'

const PROJECTIONS: Projections = {
  agents: glacierAgents, needs: glacierNeeds, rows: glacierRows, rowsFollow: glacierRowsFollow, board: glacierBoard,
  reads: glacierBoardReads, landings: glacierLandings, plan: glacierPlan, failure: workFailure, ticketFailure: boardFailure,
}

export interface CoreHandle extends DOMImperativeFactory {
  ask(...args: unknown[]): void
  /// A channel's bytes from the runner (base64), or null when it closed.
  wire(...args: unknown[]): void
}

/// What a native action prop returns.
type Act<T = void> = Promise<T>

interface Props {
  ref?: Ref<CoreHandle>
  answer(answer: Answer): Act
  ready(loadMs: number): Act
  failed(why: string): Act
  /// Open channel `id` to the runner; true once open.
  wireOpen(id: number): Act<boolean>
  wireSend(id: number, data: string): Act
  wireClose(id: number): Act
  /// An event of session `link`, as `WebRunner.subscribe` says it.
  event(link: number, json: string): Act
  dom?: DOMProps
}

let loading: Promise<number> | null = null
/// The wasm, instantiated once per page; the time it took (ms).
function load(): Promise<number> {
  return loading ??= (async () => {
    const start = performance.now()
    const text = atob(WASM)
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
    await init({ module_or_path: bytes.buffer })
    return performance.now() - start
  })()
}

/// One channel: the native socket's bytes, queued for the session's reads.
interface Wire {
  queue: Uint8Array[]
  waiting: ((bytes: Uint8Array | null) => void) | null
  over: boolean
  heardAt: number
}

function fromBase64(data: string): Uint8Array {
  const text = atob(data)
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
  return out
}

function toBase64(bytes: Uint8Array): string {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

/// The sessions this page holds, by the id the native side knows each by.
function sessions(props: { current: Props }) {
  const wires = new Map<number, Wire>()
  const links = new Map<number, { runner: WebRunner; link: PushLink }>()
  let nextWire = 1
  let nextLink = 1

  /// A channel shaped as crates/web takes one (local.ts's `openWire`): loopback, so nothing to move.
  const open = async (): Promise<RunnerConn> => {
    const id = nextWire++
    const wire: Wire = { queue: [], waiting: null, over: false, heardAt: Date.now() }
    wires.set(id, wire)
    if (!(await props.current.wireOpen(id))) {
      wires.delete(id)
      throw new Error('core_offline')
    }
    return {
      read() {
        const next = wire.queue.shift()
        if (next) return Promise.resolve(next)
        return wire.over ? Promise.resolve(null) : new Promise(done => (wire.waiting = done))
      },
      write(bytes) {
        if (!wire.over) void props.current.wireSend(id, toBase64(bytes))
      },
      close() {
        if (!wire.over) void props.current.wireClose(id)
      },
      restart: () => (wire.over ? Promise.reject(new Error('closed')) : Promise.resolve()),
      connected: () => !wire.over,
      watch: () => {},
      quietMs: () => Date.now() - wire.heardAt,
      path: async () => 'direct',
    }
  }

  const heard = (id: number, data: string | null): void => {
    const wire = wires.get(id)
    if (!wire) return
    if (data === null) {
      wire.over = true
      wires.delete(id)
      wire.waiting?.(null)
      wire.waiting = null
      return
    }
    wire.heardAt = Date.now()
    const bytes = fromBase64(data)
    if (!wire.waiting) return void wire.queue.push(bytes)
    const take = wire.waiting
    wire.waiting = null
    take(bytes)
  }

  const linkOf = (id: number): PushLink => {
    const held = links.get(id)
    if (!held) throw new Error('closed')
    return held.link
  }

  const calls: Partial<Record<CoreCall, (arg: string) => Promise<unknown>>> = {
    async linkDial() {
      await load()
      const id = nextLink++
      let lost = false
      const runner = await connectLocal(await open(), open, cause => {
        if (lost) return
        lost = true
        void props.current.event(id, JSON.stringify({ kind: 'lost', cause }))
      }, undefined)
      const workspaces = (JSON.parse(await runner.workspaces()) as { id: string; name?: string }[]).map(({ id: ws, name }) => ({ id: ws, name }))
      const link = runnerLink(runner as unknown as LinkedRunner, PROJECTIONS)
      // Before anything is read, so no change falls between (push.ts's `connect`).
      link.subscribe(json => {
        if (json.includes('"kind":"lost"')) {
          if (lost) return
          lost = true
        }
        void props.current.event(id, json)
      })
      links.set(id, { runner, link })
      return { link: id, workspaces }
    },
    async linkRead(arg) {
      const { link, topic } = JSON.parse(arg) as { link: number; topic: Topic }
      return await linkOf(link).read(topic)
    },
    async linkFollow(arg) {
      const { link, topic, after } = JSON.parse(arg) as { link: number; topic: Topic; after: string }
      return await linkOf(link).follow(topic, after)
    },
    async linkOlder(arg) {
      const { link, topic, before } = JSON.parse(arg) as { link: number; topic: Topic; before: string }
      return await linkOf(link).older(topic, before)
    },
    async linkWrite(arg) {
      const { link, write } = JSON.parse(arg) as { link: number; write: Write }
      await linkOf(link).write(write)
      return null
    },
    async linkClose(arg) {
      const { link } = JSON.parse(arg) as { link: number }
      const held = links.get(link)
      links.delete(link)
      if (held) {
        held.link.subscribe(undefined as never)
        try { held.runner.free() } catch { /* already gone */ }
      }
      return null
    },
  }
  return { heard, calls }
}

const PURE: Partial<Record<CoreCall, (arg: string) => string>> = {
  glacierWords: () => glacierWords(),
  glacierNeeds: arg => glacierNeeds(arg),
  glacierBoard: arg => glacierBoard(arg),
  glacierBoardWords: () => glacierBoardWords(),
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e))
/// A runner's refusal, beside its word: what the page words it by (crates/web js.rs `web_failure`).
function faultOf(e: unknown): Fault | undefined {
  if (!e || typeof e !== 'object') return undefined
  const { code, what, detail } = e as Record<string, unknown>
  const fault: Fault = {}
  if (typeof code === 'string') fault.code = code
  if (typeof what === 'string') fault.what = what
  if (typeof detail === 'string') fault.detail = detail
  return Object.keys(fault).length ? fault : undefined
}

export default function GlacierCore(props: Props) {
  const { answer, ready, failed } = props
  const latest = useRef(props)
  latest.current = props
  const held = useRef<ReturnType<typeof sessions> | null>(null)
  held.current ??= sessions(latest)
  const { heard, calls } = held.current
  useDOMImperativeHandle(props.ref as Ref<CoreHandle>, () => ({
    ask(...args: unknown[]) {
      const [id, call, arg] = args as [number, CoreCall, string]
      void load().then(async () => {
        const start = performance.now()
        const pure = PURE[call]
        if (pure) {
          try {
            const out = pure(arg)
            void answer({ id, out, computeMs: performance.now() - start })
          } catch (e) {
            void answer({ id, error: String(e), computeMs: performance.now() - start })
          }
          return
        }
        // A runner's call: most of its time is the runner's, so none of it is counted as the wasm's.
        const run = calls[call]
        if (!run) return void answer({ id, error: `not a core call: ${call}`, computeMs: 0 })
        try {
          void answer({ id, out: JSON.stringify(await run(arg)), computeMs: 0 })
        } catch (e) {
          void answer({ id, error: why(e), fault: faultOf(e), computeMs: 0 })
        }
      })
    },
    wire(...args: unknown[]) {
      const [id, data] = args as [number, string | null]
      heard(id, data)
    },
  }), [answer, heard, calls])
  useEffect(() => {
    load().then(ms => { void ready(ms) }, e => { void failed(`the core didn't load: ${String(e)}`) })
  }, [ready, failed])
  return null
}
