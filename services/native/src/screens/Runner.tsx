/// How the connection to the runner stands (ov-1964), as a settings page (ov-2224): the runner and its state are rows of
/// one group, with the sentence that says why under it. One that waits for the person has the row that tries it.
/// The daily screens say the same over what they show (screens/Connection.tsx).
/// `onConnect` is what follows the press: the app goes to Needs you (ov-2117).

import type { ReactNode } from 'react'
import { ScrollView, StyleSheet } from 'react-native'

import { saysBriefly, saysStatus } from '../account/words'
import { waitsForPress } from '../connection'
import { originOf } from '../runner/choice'
import type { RunnerSource } from '../runner/source'
import { space, useTheme } from '../shared/theme'
import { useStatus } from './Connection'
import { Act, Apart, Foot, Row } from './rows'

/// What the runner is called on its own page and Home's row: a launch address is a developer's, and is shown only once
/// it has connected.
export function runnerCalled(source: RunnerSource | null, live: boolean): { title: string; value: string } | null {
  if (!source) return null
  // An account's runner goes by its name. A link may bring an address that isn't a launch address.
  if (!source.address.includes('://')) return { title: 'Name', value: source.address }
  const origin = originOf(source.address)
  return live && origin !== null ? { title: 'Address', value: origin } : null
}

export function Runner({ source, onConnect }: { source: RunnerSource | null; onConnect(): void }): ReactNode {
  const t = useTheme()
  const status = useStatus(source)
  const called = runnerCalled(source, status?.state === 'live')
  const again = source?.again && waitsForPress(status)
  return (
    <ScrollView testID="runner-page" style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.page} contentInsetAdjustmentBehavior="automatic">
      <Apart />
      <Row id="runner-state" title="Status" value={saysBriefly(status)} bare first last={!called} />
      {called && <Row id="runner-called" title={called.title} value={called.value} bare first={false} last />}
      <Foot id="runner-said" live>{saysStatus(status)}</Foot>
      {again && <>
        <Apart />
        <Act id="runner-again" title="Connect" onPress={() => { source.again!(); onConnect() }} first last />
      </>}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { paddingBottom: space['6'] },
})
