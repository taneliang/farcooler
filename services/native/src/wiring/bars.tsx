/// What the system's bars leave of a page: empty views that say it, for what is laid over them (shell.tsx).

import { useHeaderHeight } from '@react-navigation/elements'
import type { ReactNode } from 'react'
import { Platform, StyleSheet, View, type LayoutRectangle } from 'react-native'
import { SafeAreaView } from 'react-native-screens/experimental'

const IOS = Platform.OS === 'ios'

/// The orchestrator's empty page, and the room the system's bars and the device leave in it, from the page's own corner.
/// SafeAreaView's edges are a margin of its own, so it is asked for its box: a view inside it is at 0, 0 (ov-2121).
/// iOS's header is over the page and in its safe area. Android's is above the page, and the frame has its sides.
export function Room({ bar, onRoom }: { bar: boolean; onRoom(room: LayoutRectangle): void }): ReactNode {
  const header = useHeaderHeight()
  const above = IOS ? 0 : header
  const said = ({ nativeEvent: { layout } }: { nativeEvent: { layout: LayoutRectangle } }): void => onRoom({ ...layout, y: layout.y + above })
  // Asked again when the header's height comes: it moves the page and not its box.
  return IOS || bar ? <SafeAreaView key={above} edges={IOS ? ALL : FOOT} style={styles.fill} onLayout={said} /> : <View key={above} style={styles.fill} onLayout={said} />
}
/// The same of a tab with two columns. Nothing is over it but the bars: each column has a header of its own.
export function Free({ onFree }: { onFree(room: LayoutRectangle): void }): ReactNode {
  const said = ({ nativeEvent: { layout } }: { nativeEvent: { layout: LayoutRectangle } }): void => onFree(layout)
  return IOS ? <SafeAreaView edges={ALL} style={styles.fill} onLayout={said} /> : <View style={styles.fill} onLayout={said} />
}
const ALL = { top: true, right: true, bottom: true, left: true }
const FOOT = { bottom: true }

const styles = StyleSheet.create({ fill: { flex: 1 } })
