/// The chat's button to its lists as this app draws it (ov-2282): the list's symbol, and beside it how many things wait,
/// with the app's orange only then. The web export's picture of iOS's (head-button.ios.tsx), and what stands in for it
/// where the system's can't be drawn.

import type { ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import type { Place } from '@farcooler/glacier-core/select/navigation'
import { Icon } from '../icons/Icon'
import { TAB_ICONS, type IconName } from '../shared/icons'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { chatButtonWords } from '../wiring/tab-names'
import { Plate } from './behind'

export interface HeadButtonProps {
  /// How many things wait on the person here.
  needing: number
  /// The list last open.
  place: Place
  words: { screens: Record<Place, string> }
  onPress(): void
}

/// How far the head's words grow with the person's text size, as the strip's and the workspace's name do.
export const GROWS = 1.3

/// Where it goes, as its symbol, the count beside it, and what a screen reader says.
export const saysOf = ({ needing, place, words }: HeadButtonProps): { icon: IconName; count: string | null; label: string } => ({
  icon: TAB_ICONS[needing ? 'needs' : place],
  count: needing > 99 ? '99+' : needing ? String(needing) : null,
  label: chatButtonWords(needing, words, place),
})

/// A round button before the chat's name (ov-2246): back to Workspaces, with how much waits there, and the full screen. On
/// the same plate as the rest of the head, which is the system's glass from iOS 26.
export function HeadMark({ id, icon, count = 0, label, onPress }: { id: string; icon: IconName; count?: number; label: string; onPress(): void }): ReactNode {
  const t = useTheme()
  return (
    <Plate testID={`${id}-plate`} style={styles.round}>
      <Pressable testID={id} onPress={onPress} accessibilityRole="button" accessibilityLabel={label} android_ripple={t.ripple ? { color: t.ripple, borderless: true, radius: t.touch / 2 } : undefined}
        style={({ pressed }) => [styles.button, styles.near, { height: t.touch, minWidth: t.touch }, pressed && !t.ripple && { opacity: 0.6 }]}>
        <Icon of={icon} like={{ ...t.type.button, color: t.text }} maxFontSizeMultiplier={GROWS} />
        {count > 0 && <View style={[styles.badge, { backgroundColor: t.warn }]}><Text testID={`${id}-count`} style={[t.type.small, styles.count, { color: t.onWarn }]} maxFontSizeMultiplier={GROWS}>{count > 99 ? '99+' : count}</Text></View>}
      </Pressable>
    </Plate>
  )
}

export function DrawnHeadButton(props: HeadButtonProps): ReactNode {
  const t = useTheme()
  const { icon, count, label } = saysOf(props)
  return (
    <Plate testID="chat-button" style={styles.round}>
      <Pressable testID="to-work" onPress={props.onPress} accessibilityRole="button" accessibilityLabel={label}
        style={({ pressed }) => [styles.button, { height: t.touch, minWidth: t.touch }, pressed && { opacity: 0.6 }]}>
        <Icon of={icon} like={{ ...t.type.button, color: count ? t.warn : t.text }} maxFontSizeMultiplier={GROWS} />
        {count && <Text testID="to-work-count" style={[t.type.button, styles.count, { color: t.text }]} maxFontSizeMultiplier={GROWS}>{count}</Text>}
      </Pressable>
    </Plate>
  )
}

const styles = StyleSheet.create({
  // A circle with a symbol alone, and a capsule with a count.
  round: { borderRadius: 999 },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space['1'], paddingHorizontal: space['3'] },
  near: { paddingHorizontal: space['2'] },
  badge: { minWidth: 20, borderRadius: 10, paddingHorizontal: space['1'], alignItems: 'center' },
  count: { fontVariant: ['tabular-nums'] },
})
