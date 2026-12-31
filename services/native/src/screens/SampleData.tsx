/// Over every screen while the Mac shows the stand-in runner's lists (ov-2302, mac/welcome.ts): a label at the top of the
/// window, in the room of its title bar. It takes no press, so what is under it is as it was.

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'

export function SampleData(): ReactNode {
  const t = useTheme()
  return (
    <View testID="sample-data" style={styles.over} pointerEvents="none">
      <View style={[styles.label, { backgroundColor: t.warn }]}>
        <Text style={[t.type.meta, styles.words]} maxFontSizeMultiplier={1.3}>Sample data. None of this is yours.</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  over: { position: 'absolute', top: space['1'], left: 0, right: 0, alignItems: 'center' },
  label: { paddingHorizontal: space['3'], paddingVertical: 2, borderRadius: 999 },
  // Black on amber reads in light and dark alike.
  words: { color: '#000', fontWeight: '600' },
})
