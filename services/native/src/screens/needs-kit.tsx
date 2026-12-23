/// Needs you's kit in the app (ov-2005): what Android and iOS draw their own
/// way for the shared screen (shared/Needs.tsx). The list is a FlatList, which
/// a touch drives: a tap opens an item, so the list has no keyboard row; the
/// glyph is a dot, filled in its status's colour once an agent asks, is done or
/// failed; loading is the spinner. The Board's kit draws with both too.

import { useImperativeHandle, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native'

import type { NeedsKit, NeedsListProps } from '../shared/Needs'
import { useTheme } from '../shared/theme'

const none = (): void => {}

function List(props: NeedsListProps): ReactNode {
  useImperativeHandle(props.handle, () => ({ claim: none, give: none, idle: () => false }), [])
  const rows = Array.from({ length: props.count }, (_, i) => i)
  return (
    <FlatList data={rows} keyExtractor={i => props.keyOf(i)} renderItem={({ item }) => <>{props.row(item, false)}</>}
      accessibilityLabel={props.label} contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" />
  )
}

export function Glyph({ status }: { status: string }): ReactNode {
  const t = useTheme()
  const filled = status === 'ask' ? t.warn : status === 'done' ? t.ok : status === 'fail' ? t.danger : null
  return <View style={[styles.glyph, { borderColor: filled ?? t.textFaint, backgroundColor: filled ?? t.bgPanel }]} />
}

export function Loading({ label }: { label: string }): ReactNode {
  const t = useTheme()
  return <View style={styles.center}><ActivityIndicator /><Text style={{ color: t.textMuted, fontSize: 15 }}>{label}</Text></View>
}

export const needsKit: NeedsKit = { List, Glyph, Loading }

const styles = StyleSheet.create({
  glyph: { width: 10, height: 10, borderRadius: 5, borderWidth: 1.5 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
})
