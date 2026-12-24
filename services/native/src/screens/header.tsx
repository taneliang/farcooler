/// A button in a page's header (ov-2090), and the one way to make one. It
/// always has a symbol and a title: iPhone Duo keeps the system's bars at the
/// side, where a button of words alone can't go. iOS draws it as its own bar
/// item; elsewhere the title is its name to a screen reader. Back is the
/// system's own, with its chevron and the title of the page before.

import type { NativeStackNavigationOptions } from '@react-navigation/native-stack'
import type { ReactNode } from 'react'
import { Pressable, StyleSheet } from 'react-native'

import { Icon } from '../icons/Icon'
import { ICONS, type IconName } from '../shared/icons'
import { useTheme } from '../shared/theme'

export interface HeaderButton { of: IconName; title: string; id: string; onPress(): void }

export const headerButton = (button: HeaderButton): NativeStackNavigationOptions => ({
  headerRight: () => <Drawn {...button} />,
  unstable_headerRightItems: () => [{
    type: 'button', label: button.title, accessibilityLabel: button.title, identifier: button.id,
    icon: { type: 'sfSymbol', name: ICONS[button.of].ios }, onPress: button.onPress,
  }],
})
export const noHeaderButton: NativeStackNavigationOptions = { headerRight: undefined, unstable_headerRightItems: undefined }

function Drawn({ of, title, id, onPress }: HeaderButton): ReactNode {
  const t = useTheme()
  return (
    <Pressable onPress={onPress} testID={id} accessibilityRole="button" accessibilityLabel={title}
      style={({ pressed }) => [styles.button, pressed && { backgroundColor: t.bgPressed }]}>
      <Icon of={of} like={{ fontSize: 20, color: t.text }} maxFontSizeMultiplier={1.3} />
    </Pressable>
  )
}

const styles = StyleSheet.create({ button: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' } })
