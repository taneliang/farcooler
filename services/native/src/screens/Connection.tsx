/// The connection's line on every screen in daily use (ov-2111): Needs you,
/// the Board, Landings, a ticket and the orchestrator. While the runner isn't
/// connected it says so in The runner's own words, with Connect where the
/// passkey is needed, which leaves the person on the screen they are on. What
/// was read before stays under it, said to be old. The kits' spinners ask
/// `useSpins`, so none turns once a connection has failed.

import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'

import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { STALE, UPDATING } from '../account/words'
import { CONNECTED, saidOf, type Said } from '../connection'
import type { RunnerSource } from '../runner/source'
import { useTheme } from '../shared/theme'

const Context = createContext<Said & { again?(): void }>(CONNECTED)

const noStatus = (): (() => void) => () => {}
export function useStatus(source: RunnerSource | null): RunnerSource['status'] | null {
  return useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.status ?? null)
}

/// `scheme` is the app's own, for the words.
export function Connection({ source, scheme, children }: { source: RunnerSource | null; scheme: string; children: ReactNode }): ReactNode {
  const status = useStatus(source)
  const value = useMemo(() => ({ ...saidOf(status, scheme), again: source?.again }), [status, scheme, source])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

/// Whether what isn't read yet may still be on its way.
export const useSpins = (): boolean => useContext(Context).spins

/// The line itself, for a screen that reads the topic `topic` (its key).
export function ConnectionLine({ topic }: { topic: string }): ReactNode {
  const t = useTheme()
  const { line, waits, again } = useContext(Context)
  // A cursor comes with the first read, and stays through a loss.
  const read = useSelector(state => typeof state.topics[topic]?.cursor === 'string')
  // Connected again, and the list is still the one from before.
  const updating = useSelector(state => state.topics[topic]?.status === 'resyncing')
  if (line === null && !(read && updating)) return null
  return (
    <View testID="connection" style={[styles.line, { backgroundColor: t.bgCard, borderBottomColor: t.border }]}>
      <View style={styles.words} accessibilityLiveRegion="polite">
        <Text style={[styles.text, { color: t.text }]}>{line ?? UPDATING}</Text>
        {read && line !== null && <Text testID="connection-stale" style={[styles.stale, { color: t.textMuted }]}>{STALE}</Text>}
      </View>
      {waits && again && (
        <Pressable testID="connection-again" onPress={again} accessibilityRole="button"
          style={({ pressed }) => [styles.button, { backgroundColor: t.bgPanel, borderColor: t.borderStrong, opacity: pressed ? 0.6 : 1 }]}>
          <Text style={[styles.buttonText, { color: t.accentText }]}>Connect</Text>
        </Pressable>
      )}
    </View>
  )
}

/// A screen under its line. The box is always there, so a connection lost or made again never makes the screen again.
export function Connected({ topic, children }: { topic: string; children: ReactNode }): ReactNode {
  return <View style={styles.screen}><ConnectionLine topic={topic} />{children}</View>
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  words: { flex: 1, gap: 2 },
  text: { fontSize: 14, lineHeight: 19 },
  stale: { fontSize: 13, lineHeight: 18 },
  button: { minHeight: 44, paddingHorizontal: 16, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 15, fontWeight: '600' },
})
