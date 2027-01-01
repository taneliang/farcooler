/// The strip's long press (ov-2246): the workspaces, over the lists, each with how many things need the person there. One
/// chosen shows its lists, as it was left. Back, and a press beside it, closes it.
///
/// Where the app is says that it is open (navigation.ts's `menu`), and neither system's own menu can be told to open, or says
/// that it did. So this one is drawn, as Material's menu and iOS's are: a card by what was held.

import { useRef, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'

import { Icon } from '../icons/Icon'
import { Avatar } from '../screens/avatar'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import type { Wired } from './stack'

/// What the strip and the tabs under it take of the window's foot.
const FOOT = 116
const WIDE = 320

export function SpacesMenu({ app: { place, spaces: { rows }, loaded: { words }, frame: { insets, width } } }: { app: Wired }): ReactNode {
  const t = useTheme()
  /// A browser makes a click, wherever it is lifted, of the finger that held the strip. The systems' touches stay with what they began on.
  const began = useRef(Platform.OS !== 'web')
  if (!place.nav.menu) return null
  return (
    <View testID="strip-menu" accessibilityViewIsModal onAccessibilityEscape={place.back} style={StyleSheet.absoluteFill}>
      <Pressable testID="strip-menu-away" onPressIn={() => { began.current = true }} onPress={() => { if (!began.current) return; began.current = Platform.OS !== 'web'; place.back() }} accessibilityRole="button" accessibilityLabel="Close" style={[StyleSheet.absoluteFill, { backgroundColor: t.scrim }]} />
      <View accessibilityRole="menu" accessibilityLabel={words.switchWorkspace} style={[styles.card, { left: insets.left + t.edge, bottom: insets.bottom + FOOT, top: insets.top + space['4'], width: Math.min(WIDE, width - insets.left - insets.right - 2 * t.edge) }]} pointerEvents="box-none">
        <ScrollView style={[styles.list, { backgroundColor: t.bgRaised, borderRadius: t.radius.group, borderColor: t.border }]} contentContainerStyle={styles.rows}>
          {rows.map(row => {
            const on = row.id === place.nav.at
            return (
              <Pressable key={row.id} testID={`pick-${row.id}`} onPress={() => place.pick(row.id)} accessibilityRole="menuitem" aria-current={on || undefined} accessibilityState={{ selected: on }}
                accessibilityLabel={[row.name, row.detail, row.waiting].filter(Boolean).join(', ')} android_ripple={t.ripple ? { color: t.ripple } : undefined}
                style={({ pressed }) => [styles.row, { minHeight: t.touch + space['1'] }, pressed && !t.ripple && { backgroundColor: t.bgPressed }]}>
                <Avatar of={row} size={28} />
                <View style={styles.words}>
                  <Text numberOfLines={1} style={[t.type.body, { color: t.text }]}>{row.name}</Text>
                  {row.detail && <Text numberOfLines={1} style={[t.type.meta, { color: t.textMuted }]}>{row.detail}</Text>}
                </View>
                {row.needs > 0 && <Text style={[t.type.detail, styles.count, { color: t.warn }]}>{row.needs}</Text>}
                {on && <Icon of="check" like={{ ...t.type.body, color: t.accentText }} />}
              </Pressable>
            )
          })}
        </ScrollView>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  card: { position: 'absolute', justifyContent: 'flex-end' },
  list: { flexGrow: 0, borderWidth: StyleSheet.hairlineWidth },
  rows: { paddingVertical: space['1'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingHorizontal: space['3'] },
  words: { flex: 1, minWidth: 0 },
  count: { fontWeight: '600', fontVariant: ['tabular-nums'] },
})
