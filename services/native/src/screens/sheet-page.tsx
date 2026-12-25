/// What is round a sheet's content on a phone or a tablet. The sheet itself, its corners, its shade and its grabber are
/// the system's (sheet.tsx).

import type { NativeStackNavigationOptions } from '@react-navigation/native-stack'
import type { ReactNode } from 'react'
import { Platform, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { space, useTheme } from '../shared/theme'
import { SheetBox } from './sheet-box'

export const WEB_OPTIONS: NativeStackNavigationOptions = {}

/// `over`: in React Native's Modal, which has no sheet of the system's round it.
export function SheetPage({ over, onClose, children }: { over?: boolean; onClose(): void; children: ReactNode }): ReactNode {
  const t = useTheme()
  const { height } = useWindowDimensions()
  const { top, bottom } = useSafeAreaInsets()
  if (over) return <SheetBox onClose={onClose}>{children}</SheetBox>
  // The sheet takes this view's height, so past the window's it scrolls: with large text, or on a phone on its side. iOS
  // adds the home indicator's edge under its sheet by itself.
  return (
    <ScrollView style={{ maxHeight: height - top - space['6'], backgroundColor: t.bgRaised }} contentContainerStyle={[styles.inside, { paddingBottom: space['5'] + (Platform.OS === 'ios' ? 0 : bottom) }]}
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets nestedScrollEnabled alwaysBounceVertical={false} testID="sheet">
      {children}
    </ScrollView>
  )
}

/// What takes a failed sheet's place (faults/Held.tsx) fills its room, and a sheet has none of its own.
export function SheetRoom({ children }: { children: ReactNode }): ReactNode {
  return <View style={styles.room}>{children}</View>
}

const styles = StyleSheet.create({
  // The grabber is over the first of it.
  inside: { paddingTop: space['6'], paddingHorizontal: space['5'], gap: space['3'] },
  room: { minHeight: 160 },
})
