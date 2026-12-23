/// The app's navigation in the shared Frame (ov-2025): tabs at the foot on a
/// phone, a 72 px rail at the side from 744 px or on a phone's side, and the
/// 232 px sidebar from 1280 px, by the same rules as the web's (glacier-core's
/// select/layout.ts). Its items are the
/// screens that are ported, the orchestrator (as Home) where it isn't docked,
/// and More, the app's own list. Words alone: an icon set would be a native
/// module, and this adds none.

import type { ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { NAV_WIDTH, type Layout } from '@farcooler/glacier-core/select/layout'
import { useTheme } from '../shared/theme'

export interface NavItem { id: string; label: string; count?: number }

export function AppNav({ items, current, nav, label, onGo }: {
  items: readonly NavItem[]
  current: string | null
  /// `tabs` at the foot of the window; the `rail` or the `full` sidebar down its side.
  nav: Layout['nav']
  label: string
  onGo(id: string): void
}): ReactNode {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const foot = nav === 'tabs'
  const full = nav === 'full'
  const edge = { backgroundColor: t.bgPanel, borderColor: t.border }
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label}
      style={foot ? [styles.foot, edge, { paddingBottom: insets.bottom, paddingLeft: insets.left + 4, paddingRight: insets.right + 4 }] : [styles.side, edge, { width: NAV_WIDTH[full ? 'full' : 'rail'] + insets.left, paddingLeft: insets.left, paddingTop: insets.top + 8, paddingBottom: insets.bottom }]}>
      {items.map(item => {
        const on = item.id === current
        return (
          <Pressable key={item.id} testID={`nav-${item.id}`} onPress={() => onGo(item.id)} accessibilityRole="tab" accessibilityState={{ selected: on }}
            accessibilityLabel={item.count ? `${item.label}, ${item.count}` : item.label}
            style={({ pressed }) => [foot ? styles.tab : full ? styles.row : styles.item, (on || pressed) && { backgroundColor: t.bgSelected }]}>
            <Text numberOfLines={full ? 1 : 2} maxFontSizeMultiplier={1.3} style={[full ? styles.rowLabel : styles.label, { color: on ? t.text : t.textMuted }]}>{item.label}</Text>
            {!!item.count && <Text maxFontSizeMultiplier={1.3} style={[styles.count, { color: t.textMuted }]}>{item.count}</Text>}
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  foot: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  side: { borderRightWidth: StyleSheet.hairlineWidth, gap: 4 },
  tab: { flex: 1, minHeight: 48, marginVertical: 4, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  item: { minHeight: 52, marginHorizontal: 2, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  row: { minHeight: 44, marginHorizontal: 8, paddingHorizontal: 12, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 8 },
  // One weight, lit or not: bold, "Needs you" filled the rail's 64 px edge to edge. Larger text wraps.
  label: { fontSize: 12, textAlign: 'center' },
  rowLabel: { flex: 1, fontSize: 15 },
  count: { fontSize: 12, fontVariant: ['tabular-nums'] },
})
