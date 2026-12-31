/// The connection's line on every screen in daily use (ov-2111): Needs you,
/// the Board, Landings, a ticket and the orchestrator. While the runner isn't
/// connected it says so in the Runner page's words, with Connect where the
/// passkey is needed, which leaves the person on the screen they are on. What
/// was read before stays under it, said to be old. The kits' spinners ask
/// `useSpins`, so none turns once a connection has failed.

import { useIsFocused } from '@react-navigation/native'
import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { keptAt, writesHeld } from '@farcooler/glacier-core/select/kept'
import { CURRENT, HELD, HELD_SEND, HELD_SEND_UPDATING, HELD_UPDATING, saysRead, STALE, UPDATING } from '../account/words'
import { CONNECTED, lateLine, saidOf, type Pending, type Said } from '../connection'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { Button } from './Button'
import { BelowHeader, Clear, useClearOfHeader } from './header'

const Context = createContext<Said & { again?(): void }>(CONNECTED)

const noStatus = (): (() => void) => () => {}
export function useStatus(source: RunnerSource | null): RunnerSource['status'] | null {
  return useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.status ?? null)
}

export function Connection({ source, children }: { source: RunnerSource | null; children: ReactNode }): ReactNode {
  const status = useStatus(source)
  const value = useMemo(() => ({ ...saidOf(status), again: source?.again }), [status, source])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

/// Whether what isn't read yet may still be on its way.
export const useSpins = (): boolean => useContext(Context).spins

/// Why an answer can't be pressed on a row of Needs you now, or null: the runner isn't connected, or its list isn't
/// read again yet (ov-2207). The button says it, with `behindSays` for the second.
export function useHeld(behindSays: string = HELD_UPDATING): string | null {
  const { line } = useContext(Context)
  const behind = useSelector(state => { const topic = state.topics.needs; return !!topic && topic.status !== 'live' && typeof topic.cursor === 'string' })
  const held = useSelector(writesHeld)
  return line !== null ? HELD : behind || held ? behindSays : null
}

/// Why nothing can be sent to the conversation now, or null: a kept list is still on show (ov-2207).
export function useSendHeld(): string | null {
  const { line } = useContext(Context)
  return useSelector(writesHeld) ? line !== null ? HELD_SEND : HELD_SEND_UPDATING : null
}

/// What the line says on a screen that reads the topic `topic` (its key); null while there is nothing to say.
function useLine(topic: string): Line | null {
  const { line, waits, again } = useContext(Context)
  // A cursor comes with the first read, and stays through a loss.
  const read = useSelector(state => typeof state.topics[topic]?.cursor === 'string')
  // When the list on show was read, while it is the copy the app kept.
  const kept = useSelector(state => keptAt(state.topics[topic]?.cursor))
  // Connected again, and the list is still the one from before.
  const updating = useSelector(state => state.topics[topic]?.status === 'resyncing')
  // Or another is, and nothing can be sent yet: every screen says it is updating, a ticket's too.
  const held = useSelector(writesHeld)
  const pending: Pending = line !== null ? 'lost' : read && (updating || held) ? 'updating' : null
  // What waits for the person, and a kept list's age, are said at once; a loss only once it has lasted (ov-2239).
  const now = waits || !!kept
  const due = useLate(pending, now)
  if (!due) return null
  return { says: line ?? UPDATING, then: kept ? saysRead(kept, Date.now()) : read && line !== null ? STALE : null, again: waits ? again : undefined }
}
function useLate(pending: Pending, now: boolean): boolean {
  const [, changed] = useReducer((n: number) => n + 1, 0)
  const [late] = useState(() => lateLine((run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) }, changed))
  useEffect(() => late.say(pending, now), [late, pending, now])
  useEffect(() => () => late.say(null), [late])
  return pending !== null && (now || late.due())
}
interface Line { says: string; then: string | null; again?(): void }

/// The line itself, where nothing is drawn over it: the orchestrator's pane.
export function ConnectionLine({ topic }: { topic: string }): ReactNode {
  const line = useLine(topic)
  return line && <Drawn {...line} />
}

/// `card`: over a list, it is a card as the rows are, on their edges (ov-2284). Over the conversation it is a band.
function Drawn({ says, then, again, card = false }: Line & { card?: boolean }): ReactNode {
  const t = useTheme()
  const shape = card
    ? [styles.card, { marginHorizontal: t.edge, borderRadius: t.radius.group }]
    : [styles.band, { paddingHorizontal: t.edge, borderBottomColor: t.border }]
  return (
    <View testID="connection" style={[styles.line, shape, { backgroundColor: t.bgCard }]}>
      <View style={styles.words} accessibilityLiveRegion="polite">
        <Text style={[t.type.detail, { color: t.text }]}>{says}</Text>
        {then !== null && <Text testID="connection-stale" style={[t.type.meta, { color: t.textMuted }]}>{then}</Text>}
      </View>
      {again && <Button id="connection-again" title="Connect" onPress={again} />}
    </View>
  )
}

/// A screen under its line, which is below iOS's header (ov-2089). The boxes are always there, so a connection lost or
/// made again never makes the screen again.
///
/// A screen that opened on a kept list keeps its line once the runner's list is in, saying so, until it is left: the
/// line going would move every row up under the finger (ov-2207). For the same reason the line keeps its second
/// sentence until then: the lists come in one at a time, and this screen's may be first, with another still to come.
export function Connected({ topic, children }: { topic: string; children: ReactNode }): ReactNode {
  const now = useLine(topic)
  const focused = useIsFocused()
  const kept = useSelector(state => keptAt(state.topics[topic]?.cursor) !== null)
  const stays = useRef(false)
  if (!focused) stays.current = false
  else if (kept) stays.current = true
  const said = useRef<string | null>(null)
  if (now === null) said.current = null
  else if (now.then !== null) said.current = now.then
  const line: Line | null = !stays.current ? now : now ? { ...now, then: now.then ?? said.current ?? STALE } : CURRENT
  const clear = useClearOfHeader()
  return (
    <View style={styles.screen}>
      {line && <BelowHeader><Drawn {...line} card /></BelowHeader>}
      <Clear of={clear || line !== null}>{children}</Clear>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  line: { flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingVertical: space['2'] },
  band: { borderBottomWidth: StyleSheet.hairlineWidth },
  card: { marginVertical: space['2'], paddingHorizontal: space['4'], overflow: 'hidden' },
  words: { flex: 1, gap: space['1'] },
})
