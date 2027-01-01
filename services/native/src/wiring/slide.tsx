/// The chat over the work, moved as Music's player is (ov-2243): up with the finger from the strip, and down with it from
/// its own head. Let go, it goes on to where it was going, or back. The system has nothing for this that a page of React
/// Native's can be, so it is the one thing the app moves by itself (screens/motion.ts); with Reduce Motion on it follows
/// the finger and is otherwise simply there.
///
/// On a phone the system's own views follow the finger and spring (modules/fc-device's ChatSlide and ChatGrip, ov-2271):
/// JavaScript is busy just then, with the words that come and with what the turn itself redraws, and a move made there waited
/// for it. A browser, and a build from before them, has the same from here.
///
/// With a column of its own (`beside`, ov-2273) it is up, and nothing moves it. It comes there and goes from there at once.
///
/// The conversation is as it will be before the chat moves: it catches up in the same step that starts it, stays laid out
/// while it is down, and holds still until it is there (still-words.tsx). The work under it holds still as it moves.

import { createContext, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, PanResponder, Platform, StyleSheet, View, type GestureResponderHandlers, type StyleProp, type ViewProps, type ViewStyle } from 'react-native'

import { ChatGrip, ChatSlide, type SlideSaid } from '../../modules/fc-device/chat-slide'
import { testSetup } from '../test-setup'
import type { StillWords } from './still-words'

/// How far a finger goes before it is a drag and not a tap.
const SLOP = 8
/// Let go this much of the way, or this fast (px a millisecond), it goes on. ChatSlide.swift and ChatSlide.kt have the same.
const FAR = 0.25, FAST = 0.5
/// Still for this long before it is lifted, it isn't a flick.
const HELD_MS = 60

/// What a finger takes the chat by.
export interface Grip {
  /// The way it takes it.
  readonly up: boolean
  readonly on: boolean
  /// Where the system's own don't.
  readonly touches: GestureResponderHandlers
}

export interface Slide {
  /// Where it is told to be.
  readonly up: boolean
  readonly still: boolean
  /// For the strip, and for the chat's head.
  readonly lift: Grip
  readonly away: Grip
  heard(said: SlideSaid): void
  /// Where the system doesn't move it: how far down it is, 0 over everything and 1 out of sight under the window, and
  /// whether any of it shows.
  readonly down: Animated.Value
  readonly seen: boolean
}

/// Whether a drag let go at `far` of the way (0 to 1) at `fast` goes on.
export const goesOn = (far: number, fast: number): boolean => fast > FAST || (far > FAR && fast > -FAST)

/// `shows` is whether the chat is up, `over` whether it is so over the work, and `turn` changes that. `words` is what the
/// conversation reads, and `work` what the work does.
export function useSlide({ shows, over, beside, height, still: calm, words, work, turn }: { shows: boolean; over: boolean; beside: boolean; height: number; still: boolean; words: StillWords; work: StillWords; turn(up: boolean): void }): Slide {
  const [down] = useState(() => new Animated.Value(shows ? 0 : 1))
  const [seen, setSeen] = useState(shows)
  const [up, setUp] = useState(shows)
  /// The last move was to its own column or from it.
  const [placed, setPlaced] = useState(beside)
  const was = useRef(beside)
  const still = calm || beside || placed
  /// Where it is or is going, which a finger that let go says before the app does, and whether it is there.
  const at = useRef({ to: shows, moving: false })
  const now = useRef({ shows, over, height, turn })
  now.current = { shows, over, height, turn }

  const heard = useCallback((said: SlideSaid): void => {
    const { shows, turn } = now.current
    switch (said.what) {
      case 'touched': return void (!shows && !at.current.moving && words.catchUp())
      case 'moves':
        at.current.moving = true
        words.follow(false)
        work.follow(false)
        setSeen(true)
        return testSetup?.slides.began('drag')
      case 'let':
        at.current.to = said.up
        if (said.up !== shows) turn(said.up)
        return
      case 'rests':
        // Told to go elsewhere meanwhile, it isn't there yet.
        if (said.up !== at.current.to) return
        at.current.moving = false
        testSetup?.slides.ended(said.up, said)
        words.follow(said.up && shows)
        work.follow(true)
        if (!said.up) setSeen(false)
    }
  }, [words, work])

  const settle = useCallback((to: boolean): void => {
    const rests = (): void => heard({ what: 'rests', up: to })
    if (still) { down.setValue(to ? 0 : 1); return rests() }
    // It never passes its end: over the top it would show the work under it.
    Animated.spring(down, { toValue: to ? 0 : 1, stiffness: 380, damping: 40, mass: 1, overshootClamping: true, useNativeDriver: Platform.OS !== 'web' })
      .start(({ finished }) => { if (finished) rests() })
  }, [down, still, heard])

  // The app has it up or down, and drew what that changes. Only then does it move, in one step with the words it has to catch up on.
  const first = useRef(true), goesByItself = useRef(false)
  useLayoutEffect(() => {
    if (first.current) { first.current = false; return }
    setUp(shows)
    setPlaced(was.current)
    const { to, moving } = at.current
    // Let go by a finger, it was on its way already, or is there.
    if (to === shows) return moving ? undefined : words.follow(shows)
    if (shows && !moving) words.catchUp()
    else words.follow(false)
    work.follow(false)
    at.current = { to: shows, moving: true }
    goesByItself.current = true
    if (shows) setSeen(true)
  }, [shows, words, work])
  useLayoutEffect(() => { was.current = beside }, [beside])
  useLayoutEffect(() => {
    // `settle` is new with `still` too, as the chat leaves its own column: `up` isn't told yet then.
    if (!goesByItself.current || up !== at.current.to) return
    goesByItself.current = false
    testSetup?.slides.began('tap')
    if (!ChatSlide) settle(up)
  }, [up, settle])

  /// When the finger last moved. One held still says nothing, and a drag's last speed stands until it is lifted.
  const last = useRef(0)
  const goes = useRef(settle)
  goes.current = settle
  const [upward, downward] = useMemo(() => ([-1, 1] as const).map(way => {
    const release = (to: boolean): void => {
      heard({ what: 'let', up: to })
      goes.current(to)
    }
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: () => { heard({ what: 'touched' }); return false },
      onMoveShouldSetPanResponder: (_, { dx, dy }) => (way < 0 ? !now.current.shows : now.current.over) && dy * way > SLOP && Math.abs(dy) > 2 * Math.abs(dx),
      onPanResponderGrant: () => { down.stopAnimation(); heard({ what: 'moves' }) },
      onPanResponderMove: (_, { dy }) => { last.current = Date.now(); down.setValue(placeOf(way, dy, now.current.height)) },
      onPanResponderRelease: (_, { dy, vy }) => {
        const { shows, height } = now.current
        release(goesOn(dy * way / height, Date.now() - last.current > HELD_MS ? 0 : vy * way) ? way < 0 : shows)
      },
      onPanResponderTerminate: () => release(now.current.shows),
      onPanResponderTerminationRequest: () => false,
    }).panHandlers
  }), [down, heard])
  const lift = useMemo((): Grip => ({ up: true, on: !shows, touches: upward }), [shows, upward])
  const away = useMemo((): Grip => ({ up: false, on: over, touches: downward }), [over, downward])
  return { up, still, lift, away, heard, down, seen: shows || seen }
}

const placeOf = (way: 1 | -1, dy: number, height: number): number => Math.min(1, Math.max(0, (way < 0 ? 1 : 0) + dy / height))

/// The chat's own layer: over the whole window, or `beside`, as wide as its column at the window's right. The layer itself is
/// that wide, and not only what is in it: on Android the system's view takes every touch within it, whatever
/// `pointerEvents` says, as React Native asks that only of views of its own.
export function Slid({ slide, height, beside, style, children, ...rest }: ViewProps & { slide: Slide; height: number; beside: number | null; style?: StyleProp<ViewStyle> }): ReactNode {
  const { up, still, heard, down, seen } = slide
  const layer = [StyleSheet.absoluteFill, beside !== null && { left: 'auto' as const, width: beside }]
  if (ChatSlide) return (
    <ChatSlide pointerEvents="box-none" style={layer} up={up} still={still} counts={testSetup !== null} onSlide={({ nativeEvent }) => heard(nativeEvent)}>
      <View {...rest} collapsable={false} style={[StyleSheet.absoluteFill, style]}>{children}</View>
    </ChatSlide>
  )
  return <Animated.View {...rest} collapsable={false} style={[layer, style, { transform: [{ translateY: down.interpolate({ inputRange: [0, 1], outputRange: [0, height] }) }] }, !seen && GONE]}>{children}</Animated.View>
}
/// Out of sight and not read aloud. A browser keeps its layout, as the system's own views do.
const GONE = (Platform.OS === 'web' ? { visibility: 'hidden' } : { display: 'none' }) as ViewStyle

/// A part of the app that a finger takes the chat by.
export function Gripped({ grip, children, ...rest }: ViewProps & { grip: Grip }): ReactNode {
  return ChatGrip ? <ChatGrip {...rest} up={grip.up} on={grip.on}>{children}</ChatGrip> : <View {...rest} {...grip.touches}>{children}</View>
}

/// The strip's part of it, for wherever the strip is drawn.
export const Lift = createContext<Grip>({ up: true, on: false, touches: {} })
