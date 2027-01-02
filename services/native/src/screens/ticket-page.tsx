/// A ticket with what it was opened for, a question or a landing, as one page that scrolls (ov-2362): that, where the ticket
/// is, the tabs, which stay at the top once reached, and the Activity under them. Each was a box of its own before, and on
/// the open iPhone Duo's side the Activity had 40 points.
///
/// It is the app's one list (kept-list.tsx), the right way up: it starts at the question, and what came last is at its foot.
/// So it keeps the newest in view by itself, where the person is at it, which an inverted list does by being one.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { StyleSheet, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import { space, useTheme } from '../shared/theme'
import type { ActivityListProps } from '../shared/Ticket'
import { EARLIER } from '../shared/words'
import { Edge, FADE } from './faded'
import { FootAnswers } from './foot-answers'
import { KeptList, type KeptListHandle } from './kept-list'
import { useKeyboard } from './keyboard'
import { KitButton } from './kit-button'
import { AnswersFoot, AnswersPage } from './long'
import { useNewest } from './outgoing'
import { useReveals } from './reveal'
import { ViewerHost } from './viewer'

type Event = NativeSyntheticEvent<NativeScrollEvent>

/// How far the Activity or the Brief has been scrolled from where it rests, for the page's title (large-title.ts).
export const Scrolled = createContext<(y: number) => void>(() => {})
export const useScrolled = (): ((event: Event) => void) => {
  const say = useContext(Scrolled)
  return useCallback(event => say(event.nativeEvent.contentOffset.y), [say])
}

/// Whether the keyboard leaves no room for the tabs: on a phone on its side (ov-2338).
export function useCramped(): boolean {
  const { width, height } = useWindowDimensions(), keyboard = useKeyboard()
  return keyboard > 0 && width > height && height - keyboard < BOTH
}
/// What a window has over its keyboard for the header (54), the state line and tabs (124), a message of two lines (84) and a line of the Activity (44).
const BOTH = 306

const TOP = 'page:top', STATE = 'page:state', TABS = 'page:tabs', OLDER = 'page:earlier', EMPTY = 'page:empty'
/// This near its end, the page is at the newest line.
const NEAR = 24
/// How long rows may still be laid out after it was sent to its end.
const LAID_MS = 1000

export function TicketPage({ label, lines, row, over }: ActivityListProps & { over: NonNullable<ActivityListProps['over']> }): ReactNode {
  const t = useTheme(), scrolled = useScrolled(), cramped = useCramped(), keyboard = useKeyboard()
  const list = useRef<KeptListHandle>(null), box = useRef<ComponentRef<typeof View>>(null), page = useRef<ComponentRef<typeof View>>(null)
  const { onScroll, reveals } = useReveals(offset => list.current?.goTo(offset), box)
  const [foot] = useState(() => new FootAnswers())
  const answers = useMemo(() => ({ foot, page }), [foot])

  const at = useRef({ tall: 0, total: 0, newest: false, going: null as ReturnType<typeof setTimeout> | null }).current
  const { go, toNewest, stop } = useMemo(() => {
    const go = (): void => { if (at.going && at.tall) list.current?.goTo(Math.max(0, at.total - at.tall)) }
    const stop = (): void => { if (at.going) clearTimeout(at.going); at.going = null }
    return { go, stop, toNewest: () => { stop(); at.going = setTimeout(stop, LAID_MS); go() } }
  }, [at])
  useEffect(() => stop, [stop])
  // What arrives is seen by who is at the newest, and the keyboard covers none of it.
  const last = lines.at(-1), was = useRef(last)
  useEffect(() => {
    if (last !== was.current && at.newest) toNewest()
    was.current = last
  }, [at, last, toNewest])
  useEffect(() => { if (keyboard > 0 && at.newest) toNewest() }, [at, keyboard, toNewest])
  const sent = useRef<KeptListHandle>({ goTo: toNewest, show: line => list.current?.reveal(line), reveal: line => list.current?.reveal(line) })
  useNewest(sent, useMemo(() => [...lines].reverse(), [lines]))

  const { top, state, tabs, onEarlier, empty, reply } = over
  // Another question of the same ticket, or one being replied to in its Activity, is read from its start.
  const asked = useRef(top.key)
  useLayoutEffect(() => {
    if (asked.current !== top.key || reply?.current) { stop(); list.current?.goTo(0) }
    asked.current = top.key
    if (reply) reply.current = false
  }, [top.key, reply, stop])
  const heads = [TOP, state && STATE, tabs && TABS, onEarlier && OLDER, empty && EMPTY].filter(head => !!head).join(' ')
  const keys = useMemo(() => [...heads.split(' '), ...lines], [heads, lines])
  const before = keys.length - lines.length
  const draw = useCallback((index: number): ReactNode => {
    switch (keys[index]) {
      case TOP: return <View ref={page} testID="ticket-top" onLayout={() => foot.measure?.()}><AnswersPage.Provider value={answers}>{reveals(top)}</AnswersPage.Provider></View>
      case STATE: return state
      // What goes up under them isn't read through them.
      case TABS: return <View testID="ticket-tabs" style={{ backgroundColor: t.bgPanel }}>{tabs}</View>
      case OLDER: return <View style={styles.older}><KitButton id="ticket-earlier" variant="ghost" label={EARLIER} onPress={onEarlier!} /></View>
      case EMPTY: return <View style={styles.empty}>{empty}</View>
      default: return row(index - before, false)
    }
  }, [keys, before, top, state, tabs, onEarlier, empty, row, t, foot, answers, reveals])
  const stuck = cramped ? -1 : keys.indexOf(TABS)
  return (
    <View ref={box} collapsable={false} style={styles.fill}>
      <ViewerHost>
        <KeptList ref={list} lines={keys} row={draw} steady fromStart stickyHeaderIndices={useMemo(() => stuck < 0 ? undefined : [stuck], [stuck])} contentContainerStyle={styles.page} accessibilityLabel={label} testID="ticket-activity"
          onScroll={event => {
            const { contentOffset: { y }, layoutMeasurement: { height }, contentSize } = event.nativeEvent
            at.newest = y > 2 && y + height >= contentSize.height - NEAR
            foot.scrolled(y)
            onScroll(event)
            scrolled(event)
          }}
          onScrollBeginDrag={stop}
          onLayout={({ nativeEvent: { layout: { height } } }) => { if (height) { at.tall = height; foot.sized(height); go() } }}
          onContentSizeChange={(_, tall) => { at.total = tall; go() }}
          keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" />
      </ViewerHost>
      <Edge at="bottom" />
      <AnswersFoot of={foot} />
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  page: { paddingBottom: FADE },
  older: { flexDirection: 'row', justifyContent: 'center', paddingBottom: space['2'] },
  empty: { height: 200 },
})
