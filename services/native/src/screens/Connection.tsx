/// The connection's line on every screen in daily use (ov-2111): Needs you,
/// the Board, Landings, a ticket and the orchestrator. While the runner isn't
/// connected it says so in the Runner page's words, with Connect where the
/// passkey is needed, which leaves the person on the screen they are on. What
/// was read before stays under it, said to be old. The kits' spinners ask
/// `useSpins`, so none turns once a connection has failed.
///
/// Coming back to the app, or opening it, is no loss (ov-2365). What was read before is on show at once, and one small
/// mark over it turns until it has been read again. The line comes only if that fails or takes ten seconds.

import { useIsFocused } from '@react-navigation/native'
import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { keptAt, writesHeld } from '@farcooler/glacier-core/select/kept'
import { CURRENT, HELD, HELD_SEND, HELD_SEND_UPDATING, HELD_UPDATING, saysRead, SIGN, STALE, UPDATING } from '../account/words'
import { BACK_MS, CONNECTED, lateLine, saidOf, type Pending, type Said } from '../connection'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { Button } from './Button'
import { BelowHeader, Clear, useClearOfHeader } from './header'
import { Spinner } from './spinner'

/// `front`: when the app last came to the front, which the reads that follow the connection are timed from too.
const Context = createContext<Said & { again?(): void; front?: number }>(CONNECTED)
/// A list beside this part of the window says the connection's line, so this part doesn't: it is said once (ov-2345).
export const SaidBeside = createContext(false)

const noStatus = (): (() => void) => () => {}
export function useStatus(source: RunnerSource | null): RunnerSource['status'] | null {
  return useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.status ?? null)
}

export function Connection({ source, children }: { source: RunnerSource | null; children: ReactNode }): ReactNode {
  const status = useStatus(source)
  const front = useRef<number | undefined>(undefined)
  const value = useMemo(() => {
    const said = saidOf(status)
    front.current = said.since ?? front.current
    return { ...said, again: source?.again, front: front.current }
  }, [status, source])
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

/// What the line says on a screen that reads the topic `topic` (its key); null while there is nothing to say. `'sign'`:
/// what is on show is from before the app came to the front, and is being read again.
function useLine(topic: string): Line | 'sign' | null {
  const { line, waits, again, since, front = since ?? undefined } = useContext(Context)
  const beside = useContext(SaidBeside)
  // A cursor comes with the first read, and stays through a loss.
  const read = useSelector(state => typeof state.topics[topic]?.cursor === 'string')
  // When the list on show was read, while it is the copy the app kept.
  const kept = useSelector(state => keptAt(state.topics[topic]?.cursor))
  // Connected again, and the list is still the one from before.
  const updating = useSelector(state => state.topics[topic]?.status === 'resyncing')
  // Or another is, and nothing can be sent yet: every screen says it is updating, a ticket's too.
  const held = useSelector(writesHeld)
  const pending: Pending = since !== undefined ? 'back' : line !== null ? 'lost' : read && (updating || held) ? 'updating' : null
  // The app has just come to the front, or is on its way there: it is given its time.
  const back = pending === 'back' || (pending === 'updating' && front !== undefined && Date.now() - front < BACK_MS)
  // What waits for the person, and a kept list's age, are said at once; a loss only once it has lasted (ov-2239).
  const now = waits || (!!kept && !back)
  const due = useLate(pending, now, pending === 'updating' ? front : since)
  if (beside) return null
  if (!due) return back && read ? 'sign' : null
  return { says: line ?? UPDATING, then: kept ? saysRead(kept, Date.now()) : read && line !== null ? STALE : null, again: waits ? again : undefined }
}
function useLate(pending: Pending, now: boolean, since?: number | null): boolean {
  const [, changed] = useReducer((n: number) => n + 1, 0)
  const [late] = useState(() => lateLine((run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) }, changed))
  useEffect(() => late.say(pending, now, since), [late, pending, now, since])
  useEffect(() => () => late.say(null), [late])
  return pending !== null && (now || late.due(pending, since))
}
interface Line { says: string; then: string | null; again?(): void }

/// The line itself, where no screen is under it: the orchestrator's pane.
export function ConnectionLine({ topic }: { topic: string }): ReactNode {
  const line = useLine(topic)
  return line === 'sign' ? <View style={styles.none}><Sign /></View> : line && <Drawn {...line} />
}

/// It takes no room and no touch, so nothing moves under a finger as it comes and goes.
function Sign(): ReactNode {
  const t = useTheme()
  return <View testID="connection-sign" pointerEvents="none" style={styles.over}><View style={[styles.sign, { backgroundColor: t.bgCard }]}><Spinner small label={SIGN} /></View></View>
}

/// A card as the rows are, on their edges (ov-2284), wherever it is said.
function Drawn({ says, then, again }: Line): ReactNode {
  const t = useTheme()
  return (
    <View testID="connection" style={[styles.card, { marginHorizontal: t.edge, borderRadius: t.radius.group, backgroundColor: t.bgCard }]}>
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
/// One whose list came in before there was a line has none to keep.
export function Connected({ topic, children }: { topic: string; children: ReactNode }): ReactNode {
  const says = useLine(topic), now = says === 'sign' ? null : says
  const beside = useContext(SaidBeside)
  const focused = useIsFocused()
  const kept = useSelector(state => keptAt(state.topics[topic]?.cursor) !== null)
  const stays = useRef(false)
  if (!focused) stays.current = false
  else if (kept && now) stays.current = true
  const said = useRef<string | null>(null)
  if (now === null) said.current = null
  else if (now.then !== null) said.current = now.then
  const line: Line | null = beside ? null : !stays.current ? now : now ? { ...now, then: now.then ?? said.current ?? STALE } : CURRENT
  const clear = useClearOfHeader()
  return (
    <View style={styles.screen}>
      {line && <BelowHeader><Drawn {...line} /></BelowHeader>}
      <Clear of={clear || line !== null}>{children}</Clear>
      {/* Last, so that iOS still finds the page's own list first (header.tsx's `InSides`). */}
      {says === 'sign' && !line && <View pointerEvents="none" style={styles.over}><BelowHeader><View style={styles.none}><Sign /></View></BelowHeader></View>}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  card: { flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingVertical: space['2'], marginVertical: space['2'], paddingHorizontal: space['4'], overflow: 'hidden' },
  words: { flex: 1, gap: space['1'] },
  none: { height: 0, zIndex: 1 },
  over: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1, alignItems: 'center' },
  sign: { marginTop: space['2'], padding: space['2'], borderRadius: 999 },
})
