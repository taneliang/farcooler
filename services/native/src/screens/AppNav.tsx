/// The app's navigation in the shared Frame (ov-2025): tabs at the foot on a
/// phone, a 72 px rail at the side from 744 px or on a phone's side, and the
/// 232 px sidebar from 1280 px, by the same rules as the web's (glacier-core's
/// select/layout.ts). Its items are the
/// screens that are ported, the orchestrator where it isn't docked,
/// and Home, the app's own. Each has its icon (shared/icons.ts, ov-2090):
/// over its name at the foot and on the rail, with its count at the icon's
/// corner, and beside its name in the sidebar.

import type { ComponentProps, ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { NAV_WIDTH, type Layout } from '@farcooler/glacier-core/select/layout'
import { Icon } from '../icons/Icon'
import { TAB_ICONS, type TabName } from '../shared/icons'
import { Text } from '../shared/text'
import { useTheme } from '../shared/theme'

export interface NavItem { id: string; icon: TabName; label: string; count?: number }

/// A name under its icon. One of two words takes two lines, and one of a single word stays on one, whole: a long one, as
/// "Orchestrator", has the rail's width at the usual size, so it doesn't grow, and gives way where a phone's font is wider.
const LONG = 9
const under = (label: string): Pick<ComponentProps<typeof Text>, 'numberOfLines' | 'adjustsFontSizeToFit' | 'maxFontSizeMultiplier'> =>
  label.includes(' ') ? { numberOfLines: 2, maxFontSizeMultiplier: 1.3 } : { numberOfLines: 1, adjustsFontSizeToFit: true, maxFontSizeMultiplier: label.length > LONG ? 1 : 1.3 }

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
        const icon = <Icon of={TAB_ICONS[item.icon]} like={full ? t.type.detail : styles.over} color={on ? t.text : t.textMuted} maxFontSizeMultiplier={1.3} />
        const count = !!item.count && <Text maxFontSizeMultiplier={1.3} style={[t.type.small, styles.count, full ? { color: t.textMuted } : [styles.badge, { color: t.text, backgroundColor: t.bgCard, borderColor: t.border }]]}>{item.count}</Text>
        return (
          <Pressable key={item.id} testID={`nav-${item.id}`} onPress={() => onGo(item.id)} accessibilityRole="tab" accessibilityState={{ selected: on }}
            accessibilityLabel={item.count ? `${item.label}, ${item.count}` : item.label}
            style={({ pressed }) => [foot ? styles.tab : full ? styles.row : styles.item, { borderRadius: t.radius.control }, (on || pressed) && { backgroundColor: t.bgSelected }]}>
            {full ? icon : <View>{icon}{count}</View>}
            <Text {...(full ? { numberOfLines: 1, maxFontSizeMultiplier: 1.3 } : under(item.label))} style={[full ? [t.type.detail, styles.rowLabel] : [t.type.small, styles.label], { color: on ? t.text : t.textMuted }]}>{item.label}</Text>
            {full && count}
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  foot: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  side: { borderRightWidth: StyleSheet.hairlineWidth, gap: 4 },
  tab: { flex: 1, minHeight: 48, marginVertical: 4, alignItems: 'center', justifyContent: 'center' },
  item: { minHeight: 52, marginHorizontal: 2, alignItems: 'center', justifyContent: 'center' },
  row: { minHeight: 44, marginHorizontal: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  // One weight, lit or not: bold, "Needs you" filled the rail's 64 px edge to edge.
  label: { textAlign: 'center' },
  // What an icon over a name goes by: 24 px, as each system's own tab bar has it.
  over: { fontSize: 20 },
  rowLabel: { flex: 1 },
  count: { fontVariant: ['tabular-nums'] },
  badge: { position: 'absolute', top: -4, left: '65%', minWidth: 18, paddingHorizontal: 4, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', textAlign: 'center' },
})
