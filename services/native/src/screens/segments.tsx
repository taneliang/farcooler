/// A segmented control: the system's own on a phone (segments.ios.tsx,
/// segments.android.tsx). This one is drawn, for the app's web export, which
/// has neither.

import type { ComponentProps, ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import type { BoardKit } from '../shared/Board'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'

export type SegmentsProps = ComponentProps<BoardKit['Tabs']>

export function Segments({ label, items, value, onChange }: SegmentsProps): ReactNode {
  const t = useTheme()
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={[styles.tabs, { borderRadius: t.radius.control, backgroundColor: t.fill }]}>
      {items.map(item => {
        const on = item.id === value
        return (
          <Pressable key={item.id} testID={`tab-${item.id}`} onPress={() => onChange(item.id)} accessibilityRole="tab" aria-selected={on}
            hitSlop={{ top: 6, bottom: 6 }} style={({ pressed }) => [styles.tab, { borderRadius: t.radius.control }, (on || pressed) && { backgroundColor: on ? t.segment : t.bgPressed }]}>
            <Text numberOfLines={1} maxFontSizeMultiplier={1.6} style={[t.type.detail, { color: on ? t.text : t.textMuted }]}>{item.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: space['0'], padding: space['0'] },
  tab: { flex: 1, minHeight: 36, paddingHorizontal: space['2'], alignItems: 'center', justifyContent: 'center' },
})
