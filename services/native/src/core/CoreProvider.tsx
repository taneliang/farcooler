/// The core for the native tree (ov-1963, ov-1964): the hidden DOM component
/// that runs fc-web, and the bridge to it (bridge.ts) as context. `useCore()`
/// is the bridge; a call made while the wasm loads waits for it.
///
/// It holds the runner's channels too (runner/wire.ts): the component asks for
/// one with `wireOpen`, and each message from the runner goes back to it
/// through the handle's `wire`. Where they go is `useCore().runner.at`, set
/// once the launch token is traded (wiring/connection.ts). The component's `event`s are
/// handed to each of `runner.events`.
///
/// For a runner somewhere else (runner/remote.ts) the component asks for its
/// signaling and for the signers with `relay`, `passkeySign`, `sessionSign`
/// and `removalSign`; `useCore().runner.remote` answers them, and refuses when there is none.

import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import type { CoreHandle } from '../dom/GlacierCore'
import { CorePage } from '../dom/pages'
import type { Heard } from '../runner/pages'
import type { RemoteHost } from '../runner/remote'
import { makeWires, type Socket, type WireAt, type Wires } from '../runner/wire'
import { makeBridge, type Answer, type Bridge } from './bridge'

/// The runner's side of the component.
export interface RunnerHost {
  at: WireAt | null
  readonly wires: Wires
  readonly events: Set<(link: number, json: string) => void>
  remote: RemoteHost | null
  /// What each session tells the embedded pages (runner/pages.ts).
  readonly pages: Set<(link: number, heard: Heard) => void>
}

export type CoreValue = Bridge & { runner: RunnerHost }
const CoreContext = createContext<CoreValue | null>(null)

export function useCore(): CoreValue {
  const core = useContext(CoreContext)
  if (!core) throw new Error('useCore outside CoreProvider')
  return core
}

/// React Native's WebSocket takes headers as a third argument; the bridge wants its own origin.
type NativeSocket = new (url: string, protocols: string[], options: { headers: Record<string, string> }) => Socket
const socket = (url: string, protocols: string[], origin: string): Socket =>
  new (WebSocket as unknown as NativeSocket)(url, protocols, { headers: { origin } })

export function CoreProvider({ children }: { children: ReactNode }): ReactNode {
  const handle = useRef<CoreHandle>(null)
  const value = useMemo<CoreValue>(() => {
    const bridge = makeBridge((id, call, arg) => {
      const ask = handle.current?.ask
      if (typeof ask === 'function') ask(id, call, arg)
      else bridge.fail('the core went away')
    })
    const runner: RunnerHost = {
      at: null,
      remote: null,
      events: new Set(),
      pages: new Set(),
      wires: makeWires(() => runner.at, socket, (id, data) => handle.current?.wire?.(id, data)),
    }
    return Object.assign(bridge, { runner })
  }, [])
  // Stable, so the DOM component's page loads once.
  const answer = useCallback(async (a: Answer) => value.answer(a), [value])
  const ready = useCallback(async (ms: number) => value.ready(ms), [value])
  const failed = useCallback(async (why: string) => value.fail(why), [value])
  const wireOpen = useCallback((id: number) => value.runner.wires.open(id), [value])
  const wireSend = useCallback(async (id: number, data: string) => value.runner.wires.send(id, data), [value])
  const wireClose = useCallback(async (id: number) => value.runner.wires.close(id), [value])
  const event = useCallback(async (link: number, json: string) => {
    for (const listener of [...value.runner.events]) listener(link, json)
  }, [value])
  const relay = useCallback(async (route: string, body: string) => await value.runner.remote?.relay(route, JSON.parse(body)) ?? { status: 403, body: null }, [value])
  const passkeySign = useCallback(async (login: number, data: string) => await value.runner.remote?.passkeySign(login, data) ?? { error: 'refused' }, [value])
  const sessionSign = useCallback(async (login: number, data: string) => await value.runner.remote?.sessionSign(login, data) ?? { error: 'refused' }, [value])
  const removalSign = useCallback(async (removal: number, statement: string) => await value.runner.remote?.removalSign(removal, statement) ?? { error: 'refused' }, [value])
  const page = useCallback(async (link: number, heard: Heard) => {
    for (const listener of [...value.runner.pages]) listener(link, heard)
  }, [value])
  return (
    <CoreContext.Provider value={value}>
      {children}
      <View style={styles.hidden} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <CorePage ref={handle} answer={answer} ready={ready} failed={failed} wireOpen={wireOpen} wireSend={wireSend} wireClose={wireClose} event={event} page={page}
          relay={relay} passkeySign={passkeySign} sessionSign={sessionSign} removalSign={removalSign}
          style={styles.page} />
      </View>
    </CoreContext.Provider>
  )
}

// One pixel, not none: a WebView of no size may not be laid out, and its page not run.
const styles = StyleSheet.create({
  hidden: { position: 'absolute', left: 0, top: 0, width: 1, height: 1, opacity: 0, overflow: 'hidden' },
  page: { width: 1, height: 1 },
})
