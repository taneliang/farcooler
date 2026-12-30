/// A menu as a sheet of choices (ov-2109), and the button that opens one. Each system's own menu is menu.ios.tsx's and
/// menu.android.tsx's. This is what ov-2088 names where that fails: the system's part didn't draw, or the menu has to
/// know when it opens, which SwiftUI's never says.

import { useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

import { Icon } from '../icons/Icon'
import type { IconName } from '../shared/icons'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { useOnShow } from './on-show'
import { Sheet } from './sheet'
import { Spinner } from './spinner'

export type Choice =
  | { separator: true; id: string }
  | { separator?: false; id: string; label: string; icon?: IconName; danger?: boolean; disabled?: boolean; /** Still being looked up. */ loading?: boolean; /** One of several to be on, and whether it is. */ on?: boolean }

export interface MenuProps {
  /// The button's name to VoiceOver and TalkBack.
  name: string
  /// The menu's own, where it has a title: the button's, unless that says more.
  title?: string
  /// The button's name to a test.
  id?: string
  entries: readonly Choice[]
  onSelect(id: string): void
  /// Its choices are looked up as it opens, and dropped as it closes.
  onOpenChange?(open: boolean): void
  /// A sheet's way out.
  cancel?: string
  disabled?: boolean
  /// The button is a round mark: on Android it ripples in its circle.
  round?: boolean
  /// The button's box, and what is drawn in it: marks and words the name says.
  style?: StyleProp<ViewStyle>
  children: ReactNode
}

/// What says where a button goes among its neighbours, and not what its own box is.
const PLACE: ReadonlySet<string> = new Set([
  'alignSelf', 'flex', 'flexGrow', 'flexShrink', 'flexBasis', 'maxWidth', 'maxHeight', 'position', 'top', 'right', 'bottom', 'left', 'start', 'end', 'zIndex',
  'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'marginStart', 'marginEnd', 'marginHorizontal', 'marginVertical',
] satisfies (keyof ViewStyle)[])

/// A button's style in two, for one drawn inside a system's host: its page lays out the host and never sees the view in it.
/// So `place` is the host's, and `box` the view's.
export function split(style: StyleProp<ViewStyle>): { place: ViewStyle; box: ViewStyle } {
  const all = Object.entries(StyleSheet.flatten(style) ?? {})
  return { place: Object.fromEntries(all.filter(([name]) => PLACE.has(name))), box: Object.fromEntries(all.filter(([name]) => !PLACE.has(name))) }
}

/// The button of a menu that React Native draws.
export function Opener({ name, id, disabled, style, round, onPress, children }: Pick<MenuProps, 'name' | 'id' | 'disabled' | 'style' | 'round' | 'children'> & { onPress(): void }): ReactNode {
  const t = useTheme()
  // A round mark ripples in its circle, where Material has a ripple. Any other changes its fill.
  const ripple = round && t.ripple ? { color: t.ripple, borderless: true, radius: t.touch / 2 } : undefined
  return (
    <Pressable testID={id} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={name} aria-haspopup="menu" aria-disabled={!!disabled} android_ripple={ripple}
      style={({ pressed }) => [style, pressed && !ripple && { backgroundColor: t.bgPressed }, disabled && styles.off]}>
      {children}
    </Pressable>
  )
}

export function ChoiceMenu({ name, title = name, entries, onSelect, onOpenChange, cancel, ...opener }: MenuProps): ReactNode {
  const t = useTheme()
  const [open, setOpen] = useState(false)
  // A pane has no page, and so no route: its sheet goes with its place.
  const shows = useOnShow()
  const change = (to: boolean): void => { setOpen(to); onOpenChange?.(to) }
  const choose = (id: string): void => {
    setOpen(false)
    onSelect(id)
    onOpenChange?.(false)
  }
  const row = [styles.row, { borderRadius: t.radius.control }]
  return (
    <>
      <Opener {...opener} name={name} onPress={() => change(true)} />
      <Sheet open={open && shows} onClose={() => change(false)}>
        <Text style={[t.type.title, { color: t.text }]} accessibilityRole="header">{title}</Text>
        <View style={styles.list} accessibilityRole="menu" accessibilityLabel={title}>
          {entries.map(entry => {
            if (entry.separator) return <View key={entry.id} style={[styles.rule, { backgroundColor: t.border }]} />
            const off = !!entry.disabled || !!entry.loading
            const color = entry.danger ? t.dangerText : off ? t.textMuted : t.text
            return (
              <Pressable key={entry.id} testID={`choice-${entry.id}`} onPress={() => choose(entry.id)} disabled={off} accessibilityRole={entry.on === undefined ? 'menuitem' : 'radio'} aria-checked={entry.on} aria-disabled={off} aria-busy={!!entry.loading}
                style={({ pressed }) => [row, pressed && { backgroundColor: t.bgPressed }]}>
                {entry.loading && <Spinner small />}
                {entry.icon && <Icon of={entry.icon} like={t.type.body} color={color} />}
                <Text style={[t.type.body, styles.label, { color }]}>{entry.label}</Text>
                {entry.on && <Icon of="check" like={t.type.body} color={t.accentText} />}
              </Pressable>
            )
          })}
        </View>
        {cancel !== undefined && (
          <Pressable testID="choices-cancel" onPress={() => change(false)} accessibilityRole="button" style={({ pressed }) => [row, styles.cancel, { backgroundColor: pressed ? t.bgPressed : t.fill }]}>
            <Text style={[t.type.button, { color: t.text }]}>{cancel}</Text>
          </Pressable>
        )}
      </Sheet>
    </>
  )
}

const styles = StyleSheet.create({
  // The labels start where the title does; the press shows round them.
  list: { marginHorizontal: -space['3'] },
  row: { minHeight: space['12'], paddingHorizontal: space['3'], flexDirection: 'row', alignItems: 'center', gap: space['3'] },
  label: { flex: 1 },
  cancel: { justifyContent: 'center' },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: space['1'], marginHorizontal: space['3'] },
  off: { opacity: 0.45 },
})
