/// The web export, for its pictures, has no system sheet: this draws one at the page's foot, over the page.

import type { NativeStackNavigationOptions } from '@react-navigation/native-stack'
import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { SheetBox } from './sheet-box'

export const WEB_OPTIONS: NativeStackNavigationOptions = { presentation: 'transparentModal', contentStyle: { backgroundColor: 'transparent' } }

export function SheetPage({ over, onClose, children }: { over?: boolean; onClose(): void; children: ReactNode }): ReactNode {
  // React Native's Modal says it is a dialog itself.
  return <View {...(!over && { role: 'dialog', 'aria-modal': true })} style={styles.room}><SheetBox onClose={onClose}>{children}</SheetBox></View>
}

export function SheetRoom({ children }: { children: ReactNode }): ReactNode {
  return <View style={styles.room}>{children}</View>
}

const styles = StyleSheet.create({ room: { flex: 1 } })
