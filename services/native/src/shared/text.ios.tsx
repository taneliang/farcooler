/// Text that grows as iOS's own does (ov-2089). Each of iOS's text styles has a
/// curve of its own: a title grows less than what is read, and small print stays
/// legible at the smallest setting. React Native grows everything by one factor
/// unless it is told the style, and that is a prop, not a style. iOS's styles
/// each have their own size (theme.ios.ts draws in no other), so the size names it.

import type { ComponentProps, ReactNode } from 'react'
import { Platform, StyleSheet, Text as Plain } from 'react-native'

type Props = ComponentProps<typeof Plain>
const RAMP: Record<number, Props['dynamicTypeRamp']> = {
  12: 'caption1', 13: 'footnote', 15: 'subheadline', 16: 'callout', 17: 'body', 20: 'title3', 22: 'title2',
}

/// Words inside other words with no size of their own have their parent's.
export function Text(props: Props): ReactNode {
  const size = StyleSheet.flatten(props.style)?.fontSize
  // The last line of what wraps isn't one word alone (ov-2233).
  // A Mac's sizes (theme-apple.ts) are not iOS's styles' sizes, and nothing grows them.
  return <Plain lineBreakStrategyIOS="push-out" dynamicTypeRamp={size === undefined || (Platform as { isMacCatalyst?: boolean }).isMacCatalyst ? undefined : RAMP[size]} {...props} />
}
