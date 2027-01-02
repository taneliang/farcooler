/// Whose list it is, as its first row (ov-2246). In every list the name is as far under the page's title, and what follows
/// is as far under the name: as the Board's tabs are, by their own space. A group's `head` has more than that over its
/// words (shared/group.ts), so it is drawn up. Rows all of one group have no head, and drawn up the first would cover the name (ov-2362).

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { space } from '../shared/theme'

export const Over = ({ head, children }: { head: boolean; children: ReactNode }): ReactNode => <View style={head ? styles.head : styles.card}>{children}</View>

const styles = StyleSheet.create({
  card: { marginBottom: space['2'] },
  head: { marginBottom: space['2'] - space['5'] },
})
