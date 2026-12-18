'use dom'

/// The core, hidden (ov-1963): a DOM component that draws nothing and loads
/// fc-web, the web client's own wasm (crates/web over crates/client), so the
/// native screens can call its pure functions. Hermes has no WebAssembly; the
/// WebView has. The native side (core/bridge.ts) sends each call through the
/// imperative handle's `ask` and hears it back through `answer`, a native
/// action, with how long the wasm took.
///
/// The module's bytes come in the bundle (scripts/core-module.mjs), not as a
/// file beside it: a DOM component's page may be a file:// URL, which fetch
/// can't read, and an over-the-air update then carries the core with the
/// JavaScript.

import { useDOMImperativeHandle, type DOMImperativeFactory, type DOMProps } from 'expo/dom'
import { useEffect, type Ref } from 'react'

import init, { glacierBoard, glacierBoardWords, glacierNeeds, glacierWords } from 'fc-web'
import WASM from 'fc-web-bytes'
import type { Answer, CoreCall } from '../core/bridge'

const CALLS: Record<CoreCall, (arg: string) => string> = {
  glacierWords: () => glacierWords(),
  glacierNeeds: arg => glacierNeeds(arg),
  glacierBoard: arg => glacierBoard(arg),
  glacierBoardWords: () => glacierBoardWords(),
}

export interface CoreHandle extends DOMImperativeFactory {
  ask(...args: unknown[]): void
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

export default function GlacierCore(props: {
  ref?: Ref<CoreHandle>
  answer(answer: Answer): Promise<void>
  ready(loadMs: number): Promise<void>
  failed(why: string): Promise<void>
  dom?: DOMProps
}) {
  const { answer, ready, failed } = props
  useDOMImperativeHandle(props.ref as Ref<CoreHandle>, () => ({
    ask(...args: unknown[]) {
      const [id, call, arg] = args as [number, CoreCall, string]
      void load().then(() => {
        const start = performance.now()
        try {
          const out = CALLS[call](arg)
          void answer({ id, out, computeMs: performance.now() - start })
        } catch (e) {
          void answer({ id, error: String(e), computeMs: performance.now() - start })
        }
      })
    },
  }), [answer])
  useEffect(() => {
    load().then(ms => { void ready(ms) }, e => { void failed(`the core didn't load: ${String(e)}`) })
  }, [ready, failed])
  return null
}
