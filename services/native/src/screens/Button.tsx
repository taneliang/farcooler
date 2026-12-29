/// The app's own button: the account's, the runner's Connect (Runner.tsx), and a failed screen's (faults/Held.tsx).

import type { ReactNode } from 'react'
import { Pressable, StyleSheet } from 'react-native'

import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'

export function Button({ id, title, onPress, filled = false, disabled = false }: { id: string; title: string; onPress: () => void; filled?: boolean; disabled?: boolean }): ReactNode {
  const t = useTheme()
  return (
    <Pressable testID={id} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.button, { minHeight: t.touch, borderRadius: t.radius.control, backgroundColor: filled ? t.primary.fill : t.fill, opacity: pressed || disabled ? 0.6 : 1 }]}>
      <Text style={[t.type.button, { color: filled ? t.primary.words : t.text }]}>{title}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: { paddingHorizontal: space['4'], alignItems: 'center', justifyContent: 'center' },
})
