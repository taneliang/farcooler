import type { ReactNode } from 'react'
import { ScrollView, StyleSheet } from 'react-native'

import { saysStatus } from '../account/words'
import { waitsForPress } from '../connection'
import { originOf } from '../runner/choice'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { SCHEME } from '../wiring/linking'
import { Button } from './Button'
import { useStatus } from './Connection'

/// How the connection to the runner stands (ov-1964). One that waits for the person has the button that tries it.
/// The daily screens say the same over what they show (screens/Connection.tsx).
/// `onConnect` is what follows the press: the app goes to Needs you (ov-2117).
export function Runner({ source, onConnect }: { source: RunnerSource | null; onConnect(): void }): ReactNode {
  const t = useTheme()
  const status = useStatus(source)
  const said = saysStatus(status, SCHEME)
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={[styles.home, { paddingHorizontal: t.edge }]} contentInsetAdjustmentBehavior="automatic">
      {source && <Text style={[t.type.detail, { color: t.textMuted }]}>{originOf(source.address) ?? source.address}</Text>}
      <Text style={[t.type.body, { color: t.text }]} accessibilityLiveRegion="polite">{said}</Text>
      {source?.again && waitsForPress(status) && <Button id="runner-again" title="Connect" onPress={() => { source.again!(); onConnect() }} filled />}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  home: { paddingVertical: space['4'], gap: space['3'] },
})
