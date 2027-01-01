/// Whose list this is, over it (ov-2246): the workspace's name, and its branch or repository where two are called the same.
/// By itself, since a test build's own shell has it too, and can't have the chat's file (test-setup/Split.tsx).

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { GROWS } from '../screens/head-button-drawn'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import type { Wired } from './stack'

export const spaceOf = ({ spaces: { rows }, workspace }: Pick<Wired, 'spaces' | 'workspace'>, id: string): ReactNode => {
  const row = rows.find(each => each.id === workspace)
  return row && <Whose name={row.detail ? `${row.name} · ${row.detail}` : row.name} id={id} />
}
function Whose({ name, id }: { name: string; id: string }): ReactNode {
  const t = useTheme()
  return <View testID={`${id}-workspace`} style={styles.whose}><Text numberOfLines={1} maxFontSizeMultiplier={GROWS} style={[t.type.detail, styles.named, { color: t.textMuted }]}>{name}</Text></View>
}

const styles = StyleSheet.create({
  // The title's own edge, which is this at every width, where Material's `edge` grows on a wide window.
  whose: { paddingVertical: space['1'], paddingHorizontal: space['4'] },
  named: { fontWeight: '500' },
})
