/// What is over the work (ov-2246, docs/app-navigation.md): Workspaces and the chat, side by side where there is room for two
/// columns, else one of them; the chat alone where the person chose the full screen, and from the strip. Both are made once
/// and kept, and only their places move, so a fold, the full screen and the way between them keep what each has.
///
/// With one column the chat comes in over the list from the side and goes back the same way, as a conversation does in the
/// systems' own messages: by Back, and on iOS with a finger from the window's start (Android's own is its Back).
///
/// On the Mac and iPhone Duo the two are the system's split view (split-front.tsx, ov-2370), and nothing here moves them. Elsewhere they are
/// drawn here.
///
/// Where the chat has a column of its own beside the work (`aside`, ov-2273), this is no wider than that, and has the chat alone.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, PanResponder, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

import { columnsOf } from '@farcooler/glacier-core/select/layout'
import { useStill } from '../screens/motion'
import { EmptyMark } from '../screens/needs-kit'
import { SPLIT_FRONT } from '../screens/split'
import { SCREEN_ICONS } from '../shared/icons'
import { Nothing } from '../shared/Nothing'
import { useTheme } from '../shared/theme'
import { goesOn, Slid, type Slide } from './slide'
import { SplitFront } from './split-front'
import type { Wired } from './stack'
import { frontOf, isAside, isUp } from './ways'

type Insets = Wired['frame']['insets']
/// A part of the front: its insets, and how wide it is. `hides` is set where the system has its own way to hide what is beside it.
export interface Part { insets: Insets; width: number; hides?: boolean }
/// The two in the window. `apart` is how they are parted, by a line at the list's side or one over the other.
export interface Parts { list: Part & { box: ViewStyle }; chat: Part & { box: ViewStyle }; apart: 'side' | 'over' | null }

/// How near the window's start a finger begins to take the chat back, and how long the chat is on its way.
const EDGE = 28, SLOP = 8, MOVE_MS = 280
/// How far the list goes as the chat covers it, of the window's width.
const UNDER = 0.3

/// Where the two are, in the window. `list` is null where the chat has all of it.
export function partsOf({ width, height, insets, layout, fold, beside }: Pick<Wired['frame'], 'width' | 'height' | 'insets' | 'layout' | 'fold' | 'beside'>, front: 'both' | 'list' | 'chat', aside = false): Parts {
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

export function Front({ app, slide, onTouch, list, children }: {
  app: Wired
  slide: Slide
  /// Told of each touch that starts on it, where the work is beside it.
  onTouch?(): boolean
  list(part: Part): ReactNode
  /// The chat, in its part. Null with no workspace on show.
  children(part: Part): ReactNode
}): ReactNode {
  const { frame, loaded: { words: { chats, pane } }, place } = app
  const t = useTheme(), { screen, down } = place, covers = isUp(screen), aside = isAside(screen), shows = covers || aside
  // As it goes down it stays as it was: what the work is at is no matter of its.
  const held = useRef(frontOf(screen, place.nav.columns))
  if (shows) held.current = frontOf(screen, place.nav.columns)
  const front = held.current
  const parts = useMemo(() => partsOf(frame, front, aside), [frame.width, frame.height, frame.insets, frame.layout, frame.fold, frame.beside, front, aside]) // eslint-disable-line react-hooks/exhaustive-deps

  const listed = front !== 'chat', talks = front !== 'list'
  const workspaces = (part: Part, style?: StyleProp<ViewStyle>): ReactNode => (
    <Animated.View testID="workspaces" accessibilityLabel={chats.title} {...hidden(listed)} pointerEvents={listed ? 'auto' : 'none'} collapsable={false} style={[styles.part, style ?? WHOLE]}>{list(part)}</Animated.View>
  )
  const chat = (part: Part, style?: StyleProp<ViewStyle>): ReactNode => (
    <Animated.View testID="chat" accessibilityLabel={pane} {...hidden(talks)} pointerEvents={talks ? 'auto' : 'none'} collapsable={false}
      style={[styles.part, { backgroundColor: t.bgPanel }, style ?? WHOLE, aside && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: t.border }]}>
      {place.nav.at === null ? <Nothing testID="nothing-opened" mark={<EmptyMark of={SCREEN_ICONS.home} />} title="Nothing opened" line={chats.nothing} /> : children(part)}
    </Animated.View>
  )
  const Columns = SPLIT_FRONT ? SplitFront : OwnFront
  return (
    <Slid slide={slide} height={frame.height} beside={aside ? frame.beside : null} testID="front" onStartShouldSetResponderCapture={onTouch} pointerEvents={shows ? 'auto' : 'none'} accessibilityViewIsModal={covers} {...hidden(shows)} onAccessibilityEscape={screen === 'over' ? down : undefined} style={{ backgroundColor: t.bgPanel }}>
      <Columns app={app} front={front} parts={parts} shows={shows} seen={slide.seen} list={workspaces} chat={chat} />
    </Slid>
  )
}
const hidden = (on: boolean): object => ({ accessibilityElementsHidden: !on, importantForAccessibility: on ? 'auto' : 'no-hide-descendants', 'aria-hidden': !on })
const WHOLE: ViewStyle = { top: 0, bottom: 0, left: 0, right: 0 }

/// The two where the system has no such part: on Android, the web, an iPad, any other iPhone, and before iOS 26.
function OwnFront({ app: { frame: { width }, place }, front, parts, shows, list, chat }: {
  app: Wired; front: 'both' | 'list' | 'chat'; parts: Parts; shows: boolean
  list(part: Part, style: StyleProp<ViewStyle>): ReactNode
  chat(part: Part, style: StyleProp<ViewStyle>): ReactNode
}): ReactNode {
  const t = useTheme(), still = useStill(), { screen, back } = place, one = front !== 'both' && place.nav.columns === 1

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
  takes.current = one && front === 'chat' && shows && screen !== 'over' && Platform.OS !== 'android'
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

  const gone = (on: boolean): ViewStyle | false => !on && !(one && moving) && GONE
  const moved = (from: number, to: number): object | false => one && { transform: [{ translateX: across.interpolate({ inputRange: [0, 1], outputRange: [from, to] }) }] }
  return (
    <View {...drag} style={styles.fill}>
      {list(parts.list, [parts.list.box, parts.apart === 'side' && { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.border }, moved(-width * UNDER, 0), gone(front !== 'chat')])}
      {chat(parts.chat, [parts.chat.box, moved(0, width), gone(front !== 'list')])}
    </View>
  )
}
/// Out of sight, and laid out all the same in a browser, as slide.tsx has it.
const GONE = (Platform.OS === 'web' ? { visibility: 'hidden' } : { display: 'none' }) as ViewStyle

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  part: { position: 'absolute' },
})
