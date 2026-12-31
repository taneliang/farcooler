/// Words that can be selected and copied (ov-2263). A phone's `selectable` text copies the whole of it from a long press,
/// which is all a finger needs. On a Mac a drag selects a part, and React Native's text has none of that: there the words
/// are a text view that can't be edited. Words with a link in them stay `Text`, since a text view would not press it.

import type { ComponentProps, ReactNode } from 'react'
import { Platform, StyleSheet, TextInput } from 'react-native'

import { Text } from './text'

const MAC = Platform.OS === 'ios' && (Platform as { isMacCatalyst?: boolean }).isMacCatalyst === true

export function Selectable({ children, linked, ...props }: ComponentProps<typeof Text> & { linked?: boolean }): ReactNode {
  if (!MAC || linked) return <Text {...props} selectable>{children}</Text>
  const { style, testID, accessible, accessibilityLabel, accessibilityRole } = props
  return (
    <TextInput multiline editable={false} scrollEnabled={false} style={flush(style)} testID={testID}
      accessible={accessible} accessibilityLabel={accessibilityLabel} accessibilityRole={accessibilityRole}>
      <Text>{children}</Text>
    </TextInput>
  )
}

/// A text view has padding of its own, which text has not: it is taken off where the caller sets none. A `paddingTop`
/// beats the `padding` shorthand whatever their order, so one is added only to a style that says nothing of the top.
function flush(style: ComponentProps<typeof Text>['style']) {
  const own = StyleSheet.flatten(style)
  const top = own?.padding ?? own?.paddingVertical ?? own?.paddingTop
  return [{ padding: 0 }, top === undefined && { paddingTop: 0 }, style]
}
