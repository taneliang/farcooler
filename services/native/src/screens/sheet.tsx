/// A sheet of choices: a ticket's ⋯ (ticket-kit.tsx) and where a message's
/// files come from (attaching.tsx, ov-2112). What opens it is the caller's.

import { useRef, type ReactNode } from 'react'
import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { Icon } from '../icons/Icon'
import type { IconName } from '../shared/icons'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { useOnShow } from './on-show'

export type SheetEntry = { separator: true; id: string } | { separator?: false; id: string; label: string; icon?: IconName; danger?: boolean }

export function Sheet({ open, onClose, entries, onSelect }: {
  open: boolean; onClose(): void; entries: readonly SheetEntry[]; onSelect(id: string): void
}): ReactNode {
  const s = stylesFor(useTheme())
  const shows = useOnShow()
  const { left: fromLeft, right: fromRight, bottom } = useSafeAreaInsets()
  // iOS shows no second sheet or dialog while one is still leaving: what is picked runs once this one has left.
  const picked = useRef<string | null>(null)
  const pick = (id: string): void => {
    onClose()
    if (Platform.OS === 'ios') picked.current = id
    else onSelect(id)
  }
  const left = (): void => {
    const id = picked.current
    picked.current = null
    if (id !== null) onSelect(id)
  }
  return (
    <Modal visible={open && shows} transparent animationType="fade" onRequestClose={onClose} onDismiss={left} supportedOrientations={['portrait', 'landscape']}>
      <Pressable style={s.scrim} onPress={onClose} accessibilityElementsHidden importantForAccessibility="no" />
      <View style={[s.sheet, { left: fromLeft, right: fromRight, paddingBottom: Math.max(12, bottom) }]} accessibilityViewIsModal onAccessibilityEscape={onClose} accessibilityRole="menu">
        {entries.map(entry => entry.separator ? <View key={entry.id} style={s.rule} /> : (
          <Pressable key={entry.id} onPress={() => pick(entry.id)} accessibilityRole="menuitem" style={({ pressed }) => [s.entry, pressed && s.pressed]}>
            {entry.icon && <Icon of={entry.icon} like={s.entryText} color={entry.danger ? s.danger.color : undefined} />}
            <Text style={[s.entryText, entry.danger && s.danger]}>{entry.label}</Text>
          </Pressable>
        ))}
      </View>
    </Modal>
  )
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  pressed: { backgroundColor: t.bgPressed },
  scrim: { ...StyleSheet.absoluteFill as object, backgroundColor: t.scrim },
  sheet: { position: 'absolute', bottom: 0, maxWidth: 560, marginHorizontal: 'auto', paddingTop: space['3'], paddingHorizontal: space['2'], borderTopLeftRadius: t.radius.sheet, borderTopRightRadius: t.radius.sheet, backgroundColor: t.bgRaised },
  entry: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingHorizontal: space['4'], borderRadius: t.radius.control },
  entryText: { ...t.type.body, flexShrink: 1, color: t.text },
  danger: { color: t.dangerText },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: space['1'], marginHorizontal: space['4'], backgroundColor: t.border },
})
