/// The app's navigation in the shared Frame (ov-2025): tabs at the foot on a
/// phone, a rail at the side from 744 px or on a phone's side, by the same
/// rules as the web's (glacier-core's select/layout.ts). Its items are the
/// screens that are ported, the orchestrator (as Home) where it isn't docked,
/// and More, the app's own list. Words alone: an icon set would be a native
/// module, and this adds none.

import type { ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { useTheme } from '../shared/theme'

export interface NavItem { id: string; label: string; count?: number }

export function AppNav({ items, current, foot, label, onGo }: {
  items: readonly NavItem[]
  current: string | null
  /// At the foot of the window; else down its side.
  foot: boolean
  label: string
  onGo(id: string): void
}): ReactNode {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const edge = { backgroundColor: t.bgPanel, borderColor: t.border }
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label}
      style={foot ? [styles.foot, edge, { paddingBottom: insets.bottom }] : [styles.side, edge, { width: 72 + insets.left, paddingLeft: insets.left, paddingTop: insets.top + 8 }]}>
      {items.map(item => {
        const on = item.id === current
        return (
          <Pressable key={item.id} testID={`nav-${item.id}`} onPress={() => onGo(item.id)} accessibilityRole="tab" accessibilityState={{ selected: on }}
            accessibilityLabel={item.count ? `${item.label}, ${item.count}` : item.label}
            style={({ pressed }) => [foot ? styles.tab : styles.item, (on || pressed) && { backgroundColor: t.bgSelected }]}>
            <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.label, { color: on ? t.text : t.textMuted }, on && styles.on]}>{item.label}</Text>
            {!!item.count && <Text maxFontSizeMultiplier={1.3} style={[styles.count, { color: t.textMuted }]}>{item.count}</Text>}
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  foot: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 4 },
  side: { borderRightWidth: StyleSheet.hairlineWidth, gap: 4 },
  tab: { flex: 1, minHeight: 48, marginVertical: 4, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  item: { minHeight: 52, marginHorizontal: 4, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 12 },
  on: { fontWeight: '600' },
  count: { fontSize: 12, fontVariant: ['tabular-nums'] },
})
