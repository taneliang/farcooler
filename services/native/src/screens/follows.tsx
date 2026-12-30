/// The part of a page that goes down with the keyboard (ov-2236): a conversation and its message box. A finger that swipes
/// the conversation down takes the keyboard with it, and iOS says nothing of that until it lets go, so the box follows in
/// the app's own Swift (modules/fc-device/ios/KeyboardFollow.swift). The box round the page has the rest
/// (above-keyboard.tsx). Android has no such swipe, and neither has Google Messages.

import { createContext, useContext, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { KeyboardFollow } from '../../modules/fc-device/keyboard-follow'

/// How tall that is, over the keyboard: what a message box and its conversation share. A box in no such page has no such limit.
export const PageRoom = createContext(Infinity)

export function Follows({ children }: { children: ReactNode }): ReactNode {
  const Box = KeyboardFollow ?? View
  const [room, setRoom] = useState(Infinity)
  return <Box style={styles.fill} onLayout={({ nativeEvent: { layout } }) => { if (layout.height) setRoom(layout.height) }}><PageRoom.Provider value={room}>{children}</PageRoom.Provider></Box>
}

/// What a page leaves out while little of it shows over the keyboard, as on the open iPhone Duo's side.
export const Spare = ({ children }: { children: ReactNode }): ReactNode => useContext(PageRoom) < SHORT ? null : children
const SHORT = 240

const styles = StyleSheet.create({ fill: { flex: 1, minHeight: 0 } })
