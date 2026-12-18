/// The core for the native tree (ov-1963): the hidden DOM component that runs
/// fc-web, and the bridge to it (bridge.ts) as context. `useCore()` is the
/// bridge; a call made while the wasm loads waits for it.

import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import GlacierCore, { type CoreHandle } from '../dom/GlacierCore'
import { makeBridge, type Answer, type Bridge } from './bridge'

const CoreContext = createContext<Bridge | null>(null)

export function useCore(): Bridge {
  const core = useContext(CoreContext)
  if (!core) throw new Error('useCore outside CoreProvider')
  return core
}

export function CoreProvider({ children }: { children: ReactNode }): ReactNode {
  const handle = useRef<CoreHandle>(null)
  const bridge = useMemo(() => makeBridge((id, call, arg) => {
    const ask = handle.current?.ask
    if (typeof ask === 'function') ask(id, call, arg)
    else bridge.fail('the core went away')
  }), [])
  // Stable, so the DOM component's page loads once.
  const answer = useCallback(async (a: Answer) => bridge.answer(a), [bridge])
  const ready = useCallback(async (ms: number) => bridge.ready(ms), [bridge])
  const failed = useCallback(async (why: string) => bridge.fail(why), [bridge])
  return (
    <CoreContext.Provider value={bridge}>
      {children}
      <View style={styles.hidden} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <GlacierCore ref={handle} answer={answer} ready={ready} failed={failed} dom={{ style: styles.page, matchContents: false }} />
      </View>
    </CoreContext.Provider>
  )
}

// One pixel, not none: a WebView of no size may not be laid out, and its page not run.
const styles = StyleSheet.create({
  hidden: { position: 'absolute', left: 0, top: 0, width: 1, height: 1, opacity: 0, overflow: 'hidden' },
  page: { width: 1, height: 1 },
})
