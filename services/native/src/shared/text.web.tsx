/// Text in the app's web export, which only the screenshot scripts draw (theme.web.ts). With
/// `localStorage['fc.text'] = 'largest'` it is as large as the phone's largest setting makes it (ov-2095): on iOS each
/// style by its own curve, as text.ios.tsx has it, and on Android twice. The script says the same as `fontScale`
/// (scripts/every-screen.mjs). A field's text is the browser's, and doesn't grow.
///
/// Words don't give way to what is beside them unless their style says so, as on a phone: a browser would shrink them.
///
/// Metro gives this to its web bundles alone. The web client gets text.tsx.

import type { ComponentProps, ReactNode } from 'react'
import { StyleSheet, Text as Plain } from 'react-native'

type Props = ComponentProps<typeof Plain>
/// iOS's text styles at the largest accessibility size (Apple's Human Interface Guidelines, Typography), by their size at the default one.
const LARGEST: Record<number, number> = { 11: 40, 12: 43, 13: 44, 15: 49, 16: 51, 17: 53, 20: 55, 22: 56, 28: 58, 34: 60 }

const setting = (name: string): string | null => typeof localStorage === 'undefined' ? null : localStorage.getItem(name)
const large = setting('fc.text') === 'largest'
const android = setting('fc.look') === 'android'

const KEEPS = { flexShrink: 0 } as const

/// Words inside other words with no size of their own have their parent's.
export function Text({ style, ...props }: Props): ReactNode {
  const { fontSize, lineHeight } = StyleSheet.flatten(style) ?? {}
  if (!large || fontSize === undefined) return <Plain {...props} style={[KEEPS, style]} />
  const by = Math.min(android ? 2 : (LARGEST[fontSize] ?? fontSize * 3.1) / fontSize, props.maxFontSizeMultiplier || Infinity)
  return <Plain {...props} style={[KEEPS, style, { fontSize: fontSize * by }, lineHeight !== undefined && { lineHeight: lineHeight * by }]} />
}
