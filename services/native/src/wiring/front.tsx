/// What is over the work (ov-2246, docs/app-navigation.md): Workspaces and the chat, side by side where there is room for two
/// columns, else one of them; the chat alone where the person chose the full screen, and from the strip. Both are made once
/// and kept, and only their places move, so a fold, the full screen and the way between them keep what each has.
///
/// With one column the chat comes in over the list from the side and goes back the same way, as a conversation does in the
/// systems' own messages: by Back, and on iOS with a finger from the window's start (Android's own is its Back).
///
/// Where the chat has a column of its own beside the work (`aside`, ov-2273), this is no wider than that, and has the chat alone.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, PanResponder, Platform, StyleSheet, View, type ViewStyle } from 'react-native'

import { columnsOf } from '@farcooler/glacier-core/select/layout'
import { useStill } from '../screens/motion'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { goesOn, Slid, type Slide } from './slide'
import type { Wired } from './stack'

type Insets = Wired['frame']['insets']
/// A part of the front: its insets, and how wide it is.
export interface Part { insets: Insets; width: number }

/// How near the window's start a finger begins to take the chat back, and how long the chat is on its way.
const EDGE = 28, SLOP = 8, MOVE_MS = 280
/// How far the list goes as the chat covers it, of the window's width.
const UNDER = 0.3

/// Where the two are, in the window. `list` is null where the chat has all of it.
export function partsOf({ width, height, insets, layout, fold, beside }: Pick<Wired['frame'], 'width' | 'height' | 'insets' | 'layout' | 'fold' | 'beside'>, front: 'both' | 'list' | 'chat', aside = false): { list: Part & { box: ViewStyle }; chat: Part & { box: ViewStyle }; apart: 'side' | 'over' | null } {
  const whole = { insets, width, box: { top: 0, bottom: 0, left: 0, right: 0 } }
  if (aside && beside !== null) return { apart: null, list: whole, chat: { ...whole, insets: { ...insets, left: 0 }, width: beside } }
  const here = layout.list === undefined ? null : columnsOf(layout.list, { left: insets.left, width: width - insets.left - insets.right, height }, fold)
  if (front === 'both' && here?.stack) {
    const { top, gap } = here.stack
    // As with a list and what is open from it: what is read is over the fold, and the list is under it, where a hand is.
    return { apart: 'over', chat: { insets: { ...insets, bottom: 0 }, width, box: { top: 0, left: 0, right: 0, height: top } }, list: { insets: { ...insets, top: 0 }, width, box: { left: 0, right: 0, bottom: 0, top: top + gap } } }
  }
  if (front === 'both' && here) {
    const list = insets.left + here.list, left = list + here.gap
    return { apart: here.gap ? null : 'side', list: { insets: { ...insets, right: 0 }, width: list, box: { top: 0, bottom: 0, left: 0, width: list } }, chat: { insets: { ...insets, left: 0 }, width: width - left, box: { top: 0, bottom: 0, right: 0, left } } }
  }
  // Partly folded, nothing is on the fold: a chat alone is after one that parts the columns, and over one that runs across.
  const chat = !fold?.active || !here ? whole : here.stack ? { ...whole, insets: { ...insets, bottom: height - here.stack.top } } : here.gap ? { ...whole, insets: { ...insets, left: fold.x + fold.width } } : whole
  return { apart: null, list: whole, chat }
}

export function Front({ app: { frame, loaded: { words: { chats, pane } }, place }, slide, onTouch, list, children }: {
  app: Wired
  slide: Slide
  /// Told of each touch that starts on it, where the work is beside it.
  onTouch?(): boolean
  list(part: Part): ReactNode
  /// The chat, in its part. Null with no workspace on show.
  children(part: Part): ReactNode
}): ReactNode {
  const t = useTheme(), still = useStill()
  const { width, height } = frame, { chat: covers, over, aside, down, back } = place, shows = covers || aside
  // As it goes down it stays as it was: what the work is at is no matter of its.
  const held = useRef(place.front)
  if (shows) held.current = place.front
  const front = held.current, one = front !== 'both' && place.nav.columns === 1
  const parts = useMemo(() => partsOf(frame, front, aside), [frame.width, frame.height, frame.insets, frame.layout, frame.fold, frame.beside, front, aside]) // eslint-disable-line react-hooks/exhaustive-deps

  /// 0 with the chat over the list, and 1 with it out at the window's end.
  const [across] = useState(() => new Animated.Value(front === 'list' ? 1 : 0))
  const [moving, setMoving] = useState(false)
  const was = useRef({ front, one, shows })
  const settle = useRef<(to: 0 | 1) => void>(() => {})
  settle.current = to => {
    if (still) { across.setValue(to); return setMoving(false) }
    Animated.timing(across, { toValue: to, duration: MOVE_MS, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: Platform.OS !== 'web' }).start(({ finished }) => { if (finished) setMoving(false) })
  }
  useLayoutEffect(() => {
    const before = was.current, to = front === 'list' ? 1 : 0
    was.current = { front, one, shows }
    if (before.front === front) return
    // Only what the person sees go goes: a fold, and what came up with the front, is there at once.
    if (one && before.one && before.shows && shows) { setMoving(true); settle.current(to) }
    else { across.stopAnimation(); across.setValue(to); setMoving(false) }
  }, [front, one, shows, across])
  useEffect(() => () => across.stopAnimation(), [across])

  const takes = useRef(false)
  takes.current = one && front === 'chat' && shows && !over && Platform.OS !== 'android'
  const now = useRef({ width, back })
  now.current = { width, back }
  const drag = useMemo(() => {
    const let_ = (to: boolean): void => { if (to) now.current.back(); else settle.current(0) }
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, { x0, dx, dy }) => takes.current && x0 < EDGE && dx > SLOP && dx > 2 * Math.abs(dy),
      onPanResponderGrant: () => { across.stopAnimation(); setMoving(true) },
      onPanResponderMove: (_, { dx }) => across.setValue(Math.min(1, Math.max(0, dx / now.current.width))),
      onPanResponderRelease: (_, { dx, vx }) => let_(goesOn(dx / now.current.width, vx)),
      onPanResponderTerminate: () => let_(false),
      onPanResponderTerminationRequest: () => false,
    }).panHandlers
  }, [across])

  const listed = front !== 'chat', talks = front !== 'list'
  const chat = place.nav.at === null ? null : children(parts.chat)
  const hidden = (on: boolean): object => ({ accessibilityElementsHidden: !on, importantForAccessibility: on ? 'auto' : 'no-hide-descendants', 'aria-hidden': !on })
  return (
    <Slid slide={slide} height={height} beside={aside ? frame.beside : null} testID="front" onStartShouldSetResponderCapture={onTouch} pointerEvents={shows ? 'auto' : 'none'} accessibilityViewIsModal={covers} {...hidden(shows)} onAccessibilityEscape={over ? down : undefined} style={[{ backgroundColor: t.bgPanel }, aside && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: t.border }]}>
      <View {...drag} style={styles.fill}>
        <Animated.View testID="workspaces" accessibilityLabel={chats.title} {...hidden(listed)} pointerEvents={listed ? 'auto' : 'none'} collapsable={false}
          style={[styles.part, parts.list.box, parts.apart === 'side' && { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.border }, one && { transform: [{ translateX: across.interpolate({ inputRange: [0, 1], outputRange: [-width * UNDER, 0] }) }] }, !listed && !(one && moving) && GONE]}>
          {list(parts.list)}
        </Animated.View>
        <Animated.View testID="chat" accessibilityLabel={pane} {...hidden(talks)} pointerEvents={talks ? 'auto' : 'none'} collapsable={false}
          style={[styles.part, parts.chat.box, { backgroundColor: t.bgPanel }, one && { transform: [{ translateX: across.interpolate({ inputRange: [0, 1], outputRange: [0, width] }) }] }, !talks && !(one && moving) && GONE]}>
          {chat ?? <View testID="nothing-opened" style={styles.nothing}><Text style={[t.type.body, { color: t.textMuted }]}>Nothing opened</Text><Text style={[t.type.detail, styles.hint, { color: t.textMuted }]}>{chats.nothing}</Text></View>}
        </Animated.View>
      </View>
    </Slid>
  )
}
/// Out of sight, and laid out all the same in a browser, as slide.tsx has it.
const GONE = (Platform.OS === 'web' ? { visibility: 'hidden' } : { display: 'none' }) as ViewStyle

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  part: { position: 'absolute' },
  nothing: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space['6'], gap: space['2'] },
  hint: { textAlign: 'center' },
})
