/// The strip's long press (ov-2246): the workspaces, over the lists, each with how many things need the person there. One
/// chosen shows its lists, as it was left. Back, and a press beside it, closes it.
///
/// Where the app is says that it is open (navigation.ts's `menu`), and neither system's own menu can be told to open, or says
/// that it did. So this one is drawn, as Material's menu and iOS's are: a card by what was held (strip-held.ts).
///
/// Where the chat has its own column there is no strip, and the button in the chat's head opens it, under that head (ov-2273),
/// as wide as the chat's rows, so that it starts where the button does.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native'

import { Icon } from '../icons/Icon'
import { Avatar } from '../screens/avatar'
import { HEAD } from '../screens/header'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { LARGE } from '../screens/workspaces-drawn'
import type { Wired } from './stack'
import { isAside } from './ways'
import { menuAt, stripHeld, type Box } from './strip-held'

const WIDE = 320
/// The lists are laid out in steps as the window turns, or folds, so the strip is asked again after them.
const LATER_MS = [0, 50, 400]

/// Where the strip that was held is, in the window, while the menu is open: undefined until it has said.
function useStripBox(open: boolean, width: number, height: number): Box | null | undefined {
  const [box, setBox] = useState<Box | null | undefined>(undefined)
  useLayoutEffect(() => {
    if (!open) return setBox(undefined)
    let on = true
    const ask = (): void => {
      if (!stripHeld.view) return setBox(null)
      stripHeld.view.measureInWindow((x, y, wide, tall) => { if (on) setBox(was => was && was.x === x && was.y === y && was.width === wide && was.height === tall ? was : { x, y, width: wide, height: tall }) })
    }
    ask()
    const again = LATER_MS.map(ms => setTimeout(ask, ms))
    // One that is gone may never say.
    const none = setTimeout(() => setBox(was => was ?? null), LATER_MS[1])
    return () => { on = false; again.forEach(clearTimeout); clearTimeout(none) }
  }, [open, width, height])
  return box
}

export function SpacesMenu({ app: { place, spaces: { rows }, loaded: { words }, frame: { insets, width, height, beside } } }: { app: Wired }): ReactNode {
  const t = useTheme()
  /// A browser makes a click, wherever it is lifted, of the finger that held the strip. The systems' touches stay with what they began on.
  const began = useRef(Platform.OS !== 'web')
  const open = place.nav.menu, aside = isAside(place.screen) && beside !== null, strip = useStripBox(open && !aside, width, height), large = useWindowDimensions().fontScale >= LARGE
  // Where the finger was is no matter once the window has turned.
  const size = useRef('')
  if (!open) size.current = `${width} ${height}`
  if (!open) return null
  const head = aside ? { right: insets.right + t.edge, top: insets.top + HEAD, bottom: insets.bottom + space['4'], width: beside - StyleSheet.hairlineWidth - insets.right - 2 * t.edge, justifyContent: 'flex-start' as const } : null
  const at = head ?? (strip === undefined ? null : menuAt({ strip, card: stripHeld.card, finger: size.current === `${width} ${height}` ? stripHeld.finger : null, width, height, insets, edge: t.edge, gap: space['2'], touch: t.touch, most: large ? width : WIDE }))
  return (
    <View testID="strip-menu" accessibilityViewIsModal onAccessibilityEscape={place.back} style={StyleSheet.absoluteFill}>
      <Pressable testID="strip-menu-away" onPressIn={() => { began.current = true }} onPress={() => { if (!began.current) return; began.current = Platform.OS !== 'web'; place.back() }} accessibilityRole="button" accessibilityLabel="Close" style={[StyleSheet.absoluteFill, { backgroundColor: t.scrim }]} />
      {at && <View testID="strip-menu-card" accessibilityRole="menu" accessibilityLabel={words.switchWorkspace} style={[styles.card, { top: insets.top + space['4'] }, at]} pointerEvents="box-none">
        <ScrollView style={[styles.list, { backgroundColor: t.bgRaised, borderRadius: t.radius.group, borderColor: t.border }]} contentContainerStyle={styles.rows}>
          {rows.map(row => {
            const on = row.id === place.nav.at
            // Beside the largest text there is no room for it: it is under the name, as the name's line is its own.
            const count = row.needs > 0 && <Text style={[t.type.detail, styles.count, { color: t.warn }]}>{row.needs}</Text>
            return (
              <Pressable key={row.id} testID={`pick-${row.id}`} onPress={() => place.pick(row.id)} accessibilityRole="menuitem" aria-current={on || undefined} accessibilityState={{ selected: on }}
                accessibilityLabel={[row.name, row.detail, row.waiting].filter(Boolean).join(', ')} android_ripple={t.ripple ? { color: t.ripple } : undefined}
                style={({ pressed }) => [styles.row, { minHeight: t.touch + space['1'] }, pressed && !t.ripple && { backgroundColor: t.bgPressed }]}>
                <Avatar of={row} size={28} />
                <View style={styles.words}>
                  <Text testID={`menu-name-${row.id}`} style={[t.type.body, { color: t.text }]}>{row.name}</Text>
                  {row.detail && <Text style={[t.type.meta, { color: t.textMuted }]}>{row.detail}</Text>}
                  {large && count}
                </View>
                {!large && count}
                {on && <Icon of="check" like={{ ...t.type.body, color: t.accentText }} maxFontSizeMultiplier={1.3} />}
              </Pressable>
            )
          })}
        </ScrollView>
      </View>}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { position: 'absolute', justifyContent: 'flex-end' },
  list: { flexGrow: 0, borderWidth: StyleSheet.hairlineWidth },
  rows: { paddingVertical: space['1'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingHorizontal: space['3'], paddingVertical: space['1'] },
  words: { flex: 1, minWidth: 0 },
  count: { fontWeight: '600', fontVariant: ['tabular-nums'] },
})
