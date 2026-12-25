/// A sheet drawn by hand, where there is no system's: at the foot, over a shade that closes it. For the web export, and
/// for React Native's Modal (sheet.tsx).

import type { ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'

import { space, useTheme } from '../shared/theme'
import { useClear } from './room'

export function SheetBox({ onClose, children }: { onClose(): void; children: ReactNode }): ReactNode {
  const t = useTheme()
  const { paddingTop, paddingBottom, paddingLeft, paddingRight } = useClear(space['5'])
  return (
    <View style={[styles.around, { paddingTop }]}>
      <Pressable style={[styles.shade, { backgroundColor: t.scrim }]} onPress={onClose} accessible={false} accessibilityElementsHidden importantForAccessibility="no" />
      <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={[styles.box, { borderTopLeftRadius: t.radius.sheet, borderTopRightRadius: t.radius.sheet, backgroundColor: t.bgRaised }]}>
        <ScrollView contentContainerStyle={[styles.inside, { paddingLeft, paddingRight, paddingBottom }]} keyboardShouldPersistTaps="handled">{children}</ScrollView>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  around: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  shade: { ...StyleSheet.absoluteFill as object },
  box: { flexShrink: 1, width: '100%', maxWidth: 560, overflow: 'hidden' },
  inside: { paddingTop: space['5'], gap: space['3'] },
})
