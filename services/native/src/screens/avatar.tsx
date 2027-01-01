/// A workspace's round mark (ov-2246): the first letter of its name on a color of its own, as Messages and Google Messages
/// draw a contact with no photo. The same wherever it is drawn. Said by nothing: its name is beside it.

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { avatarOf } from '@farcooler/glacier-core/select/chats'
import { Text } from '../shared/text'

/// White letters are read on each, in light and in dark, by 4.5 to 1 and more.
// token-lint: allow eight marks told apart, which are no part of the theme
export const AVATARS = ['#3563c9', '#7c4dbd', '#b23a48', '#9a5412', '#2c7449', '#0c7080', '#a1397a', '#59636f'] as const // token-lint: allow as above
export const LETTER = '#ffffff' // token-lint: allow as above

export function Avatar({ of, size }: { of: { id: string; name: string }; size: number }): ReactNode {
  const { letter, color } = avatarOf(of, AVATARS.length)
  return (
    <View style={[styles.round, { width: size, height: size, borderRadius: size / 2, backgroundColor: AVATARS[color] }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <Text maxFontSizeMultiplier={1.2} style={[styles.letter, { fontSize: Math.round(size * 0.44), lineHeight: Math.round(size * 0.6) }]}>{letter}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  round: { alignItems: 'center', justifyContent: 'center' },
  letter: { color: LETTER, fontWeight: '600' },
})
