/// The part of a page that goes with the keyboard: a conversation and its message box.
///
/// On an iPhone UIKit moves it (modules/fc-device/ios/KeyboardFollow.swift, ov-2314), up, down and under a finger, and
/// nothing here is laid out for that: it stays as tall as it is with no keyboard, and its far end goes up past its place.
/// What follows from that is told to what is round it and in it as the move begins, and the page catches up with where it is
/// once it rests. Before, React Native heard of the keyboard, laid the page out shorter and then moved it, so it began when
/// JavaScript was free to.
///
/// On Android, and in an iPhone build from before, the box round the page has all of it (above-keyboard.tsx).

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

import { KeyboardFollow, type Cover } from '../../modules/fc-device/keyboard-follow'
import { useStill } from './motion'

/// Whether UIKit moves it: then the box round the page gives up no height for the keyboard.
export const RISES = KeyboardFollow !== null

/// How tall that is, over the keyboard: what a message box and its conversation share. A box in no such page has no such limit.
export const PageRoom = createContext(Infinity)
/// How much of it the keyboard takes, where UIKit moves it, and who is to hear that: the page round it (above-keyboard.tsx).
export const Covers = createContext(0)
export const Covered = createContext<(covers: number | null) => void>(() => {})

/// `over` is for a page with more of itself over this, which its far end is not to go over: it is cut off there, and `over` is
/// drawn on it, in its place, for how tall this is over the keyboard. `onCovers` is for what is round it.
/// `still` is for a page that is read from its top, whose start would go out of sight (ov-2362): UIKit doesn't move it, and the
/// box round the page gives up the height.
export function Follows({ children, over, onCovers, still }: { children: ReactNode; over?(room: number): ReactNode; onCovers?(covers: number): void; still?: boolean }): ReactNode {
  const [room, setRoom] = useState(Infinity)
  const [{ covers, lifted }, setCover] = useState({ covers: 0, lifted: 0 })
  const covered = useContext(Covered)
  useEffect(() => {
    if (!KeyboardFollow || still) return
    covered(0)
    return () => covered(null)
  }, [covered, still])
  const onCover = ({ nativeEvent: { covers, rests } }: { nativeEvent: Cover }): void => {
    setCover(was => ({ covers, lifted: rests ? covers : was.lifted }))
    covered(covers)
    onCovers?.(covers)
  }
  const hidden = still ? 0 : covers
  const inside = <PageRoom.Provider value={room - hidden}><Covers.Provider value={hidden}>{children}</Covers.Provider></PageRoom.Provider>
  const onLayout = ({ nativeEvent: { layout } }: { nativeEvent: { layout: { height: number } } }): void => { if (layout.height) setRoom(layout.height) }
  if (!KeyboardFollow || still) return <View style={styles.fill} onLayout={onLayout}>{inside}</View>
  const moved = <KeyboardFollow style={[styles.fill, { top: -lifted }]} lifted={lifted} onCover={onCover} onLayout={onLayout}>{inside}</KeyboardFollow>
  return over ? <View collapsable={false} style={[styles.fill, styles.clips]}>{moved}{over(room - covers)}</View> : moved
}

/// What is centred where the conversation goes, in the part of it that is left over the keyboard: the rest is out of sight above
/// (ov-2314). It goes there beside UIKit's move and not in one step, which would show. `style` is its place, if not the page's rest.
/// What is in it has no say in the page's height, so it can't push the message box behind the keyboard.
/// With Reduce Motion it is there at once.
export function Uncovered({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }): ReactNode {
  const covers = useContext(Covers)
  const still = useStill()
  const was = useRef(covers)
  const [top] = useState(() => new Animated.Value(covers))
  useEffect(() => {
    if (was.current === covers) return
    was.current = covers
    if (still) top.setValue(covers)
    else Animated.timing(top, { toValue: covers, duration: MOVE_MS, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start()
  }, [top, covers, still])
  return <View style={[styles.fill, style]}><Animated.View style={[styles.left, { top }]}>{children}</Animated.View></View>
}
/// About as long as the keyboard's own.
const MOVE_MS = 250

/// What a page leaves out while little of it shows over the keyboard, as on the open iPhone Duo's side.
export const Spare = ({ children }: { children: ReactNode }): ReactNode => useContext(PageRoom) < SHORT ? null : children
const SHORT = 240

const styles = StyleSheet.create({ fill: { flex: 1, minHeight: 0 }, clips: { overflow: 'hidden' }, left: { position: 'absolute', right: 0, bottom: 0, left: 0 } })
