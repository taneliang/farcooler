/// What the system's bars leave of a tab with two columns: an empty view that says it (shell.tsx). Nothing is over the tab
/// but the bars: each column has a header of its own.

import type { ReactNode } from 'react'
import { Platform, StyleSheet, View, type LayoutRectangle } from 'react-native'
import { SafeAreaView } from 'react-native-screens/experimental'

export function Free({ onFree }: { onFree(room: LayoutRectangle): void }): ReactNode {
  const said = ({ nativeEvent: { layout } }: { nativeEvent: { layout: LayoutRectangle } }): void => onFree(layout)
  return Platform.OS === 'ios' ? <SafeAreaView edges={ALL} style={styles.fill} onLayout={said} /> : <View style={styles.fill} onLayout={said} />
}
const ALL = { top: true, right: true, bottom: true, left: true }

const styles = StyleSheet.create({ fill: { flex: 1 } })
