/// The chat over the work, moved as Music's player is (ov-2243): up with the finger from the strip, and down with it from
/// its own head. Let go, it goes on to where it was going, or back. The system has nothing for this that a page of React
/// Native's can be, so it is the one thing the app moves by itself (screens/motion.ts); with Reduce Motion on it follows
/// the finger and is otherwise simply there.

import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Animated, PanResponder, Platform, type GestureResponderHandlers } from 'react-native'

import { testSetup } from '../test-setup'

/// How far a finger goes before it is a drag and not a tap.
const SLOP = 8
/// Let go this much of the way, or this fast (px a millisecond), it goes on.
const FAR = 0.25, FAST = 0.5
/// Still for this long before it is lifted, it isn't a flick.
const HELD_MS = 60

export interface Slide {
  /// How far down the chat is: 0 over everything, 1 out of sight under the window.
  readonly down: Animated.Value
  /// Any of it shows.
  readonly seen: boolean
  /// For the strip, and for the chat's head.
  readonly up: GestureResponderHandlers
  readonly away: GestureResponderHandlers
}

/// Whether a drag let go at `far` of the way (0 to 1) at `fast` goes on.
export const goesOn = (far: number, fast: number): boolean => fast > FAST || (far > FAR && fast > -FAST)

/// `shows` is whether the chat is up, `over` whether it is so over the work, and `turn` changes that.
export function useSlide({ shows, over, height, still, turn }: { shows: boolean; over: boolean; height: number; still: boolean; turn(up: boolean): void }): Slide {
  const [down] = useState(() => new Animated.Value(shows ? 0 : 1))
  const [seen, setSeen] = useState(shows)
  const settle = useCallback((up: boolean): void => {
    if (still) { down.setValue(up ? 0 : 1); return setSeen(up) }
    testSetup?.slides.began('tap')
    // It never passes its end: over the top it would show the work under it.
    Animated.spring(down, { toValue: up ? 0 : 1, stiffness: 380, damping: 40, mass: 1, overshootClamping: true, useNativeDriver: Platform.OS !== 'web' })
      .start(({ finished }) => { if (!finished) return; testSetup?.slides.ended(up); if (!up) setSeen(false) })
  }, [down, still])
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (shows) setSeen(true)
    settle(shows)
  }, [shows, settle])

  /// When the finger last moved. One held still says nothing, and a drag's last speed stands until it is lifted.
  const last = useRef(0)
  const now = useRef({ shows, over, height, settle, turn })
  now.current = { shows, over, height, settle, turn }
  const [up, away] = useMemo(() => ([-1, 1] as const).map(way => PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dx, dy }) => (way < 0 ? !now.current.shows : now.current.over) && dy * way > SLOP && Math.abs(dy) > 2 * Math.abs(dx),
    onPanResponderGrant: () => { testSetup?.slides.began('drag'); down.stopAnimation(); setSeen(true) },
    onPanResponderMove: (_, { dy }) => { last.current = Date.now(); down.setValue(at(way, dy, now.current.height)) },
    onPanResponderRelease: (_, { dy, vy }) => {
      const { shows, turn, settle, height } = now.current, on = goesOn(dy * way / height, Date.now() - last.current > HELD_MS ? 0 : vy * way)
      // What the model says next has it go there. If nothing changes there, it goes back by itself.
      if (on) turn(way < 0)
      else settle(shows)
    },
    onPanResponderTerminate: () => now.current.settle(now.current.shows),
    onPanResponderTerminationRequest: () => false,
  }).panHandlers), [down])
  return { down, seen: shows || seen, up, away }
}

const at = (way: 1 | -1, dy: number, height: number): number => Math.min(1, Math.max(0, (way < 0 ? 1 : 0) + dy / height))

/// The strip's part of it, for wherever the strip is drawn.
export const Lift = createContext<GestureResponderHandlers>({})
