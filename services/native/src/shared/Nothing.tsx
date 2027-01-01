/// A place with nothing to show (ov-2345): empty, nothing opened, gone and failed are all this one part, in the shape of
/// iOS's own. A symbol where the platform has one, a title, a line, and what to do next where there is something to do.
/// On the web it is the design system's `ui-empty`.

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { look } from './look'
import { Text } from './text'
import { space, useTheme } from './theme'

export interface NothingProps {
  mark?: ReactNode
  title: string
  line?: string | null
  /// The next step: buttons, one under the other.
  children?: ReactNode
  /// Over the list it says this of, which keeps the focus and the touches: so it has no next step.
  over?: boolean
  testID?: string
  /// It is news: said by a screen reader as it comes.
  alert?: boolean
}

export function Nothing({ mark, title, line, children, over = false, testID, alert }: NothingProps): ReactNode {
  const t = useTheme()
  return (
    <View testID={testID} {...look([styles.box, over && styles.over, { paddingHorizontal: Math.max(t.edge, space['6']) }], { c: 'ui-empty' })}>
      {mark}
      <Text accessibilityRole={alert ? 'alert' : undefined} {...look([t.type.title, styles.words, { color: t.text }], { c: 'ui-empty-title', role: alert ? 'alert' : 'paragraph' })}>{title}</Text>
      {!!line && <Text {...look([t.type.body, styles.words, { color: t.textMuted }], { c: 'ui-empty-body', role: 'paragraph' })}>{line}</Text>}
      {!!children && <View {...look(styles.next)}>{children}</View>}
    </View>
  )
}

const styles = StyleSheet.create({
  box: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space['2'], paddingVertical: space['6'] },
  over: { position: 'absolute', pointerEvents: 'none', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1 },
  words: { textAlign: 'center', maxWidth: 440 },
  next: { alignSelf: 'stretch', maxWidth: 360, width: '100%', marginHorizontal: 'auto', gap: space['3'], paddingTop: space['3'] },
})
