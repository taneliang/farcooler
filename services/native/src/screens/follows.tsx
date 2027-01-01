/// The part of a page that goes with the keyboard: a conversation and its message box.
///
/// On an iPhone UIKit moves it (modules/fc-device/ios/KeyboardFollow.swift, ov-2314), up, down and under a finger, and
/// nothing here is laid out for that: it stays as tall as it is with no keyboard, and its far end goes up past its place.
/// What follows from that is told to what is round it and in it as the move begins, and the page catches up with where it is
/// once it rests. Before, React Native heard of the keyboard, laid the page out shorter and then moved it, so it began when
/// JavaScript was free to.
///
/// On Android, and in an iPhone build from before, the box round the page has all of it (above-keyboard.tsx).

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { KeyboardFollow, type Cover } from '../../modules/fc-device/keyboard-follow'

/// Whether UIKit moves it: then the box round the page gives up no height for the keyboard.
export const RISES = KeyboardFollow !== null

/// How tall that is, over the keyboard: what a message box and its conversation share. A box in no such page has no such limit.
export const PageRoom = createContext(Infinity)
/// How much of it the keyboard takes, where UIKit moves it, and who is to hear that: the page round it (above-keyboard.tsx).
export const Covers = createContext(0)
export const Covered = createContext<(covers: number | null) => void>(() => {})

/// `over` is for a page with more of itself over this, which its far end is not to go over: it is cut off there, and `over` is
/// drawn on it, in its place, for how tall this is over the keyboard. `onCovers` is for what is round it.
export function Follows({ children, over, onCovers }: { children: ReactNode; over?(room: number): ReactNode; onCovers?(covers: number): void }): ReactNode {
  const [room, setRoom] = useState(Infinity)
  const [{ covers, lifted }, setCover] = useState({ covers: 0, lifted: 0 })
  const covered = useContext(Covered)
  useEffect(() => {
    if (!KeyboardFollow) return
    covered(0)
    return () => covered(null)
  }, [covered])
  const onCover = ({ nativeEvent: { covers, rests } }: { nativeEvent: Cover }): void => {
    setCover(was => ({ covers, lifted: rests ? covers : was.lifted }))
    covered(covers)
    onCovers?.(covers)
  }
  const inside = <PageRoom.Provider value={room - covers}><Covers.Provider value={covers}>{children}</Covers.Provider></PageRoom.Provider>
  const onLayout = ({ nativeEvent: { layout } }: { nativeEvent: { layout: { height: number } } }): void => { if (layout.height) setRoom(layout.height) }
  if (!KeyboardFollow) return <View style={styles.fill} onLayout={onLayout}>{inside}</View>
  const moved = <KeyboardFollow style={[styles.fill, { top: -lifted }]} lifted={lifted} onCover={onCover} onLayout={onLayout}>{inside}</KeyboardFollow>
  return over ? <View collapsable={false} style={[styles.fill, styles.clips]}>{moved}{over(room - covers)}</View> : moved
}

/// What a page leaves out while little of it shows over the keyboard, as on the open iPhone Duo's side.
export const Spare = ({ children }: { children: ReactNode }): ReactNode => useContext(PageRoom) < SHORT ? null : children
const SHORT = 240

const styles = StyleSheet.create({ fill: { flex: 1, minHeight: 0 }, clips: { overflow: 'hidden' } })
