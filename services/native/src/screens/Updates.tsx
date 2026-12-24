/// Which update is running, how old it is, and a warning when checks have
/// stopped succeeding (N-9, ov-2050): the rules are updates.ts's.

import * as SecureStore from 'expo-secure-store'
import * as Updates from 'expo-updates'
import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'

import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { CheckLog, saysUpdates } from '../updates'

/// No secret, only times: kept with what the app keeps already, so this needs
/// no new native module. Readable while the phone is locked, as the app may start then.
const OPTIONS: SecureStore.SecureStoreOptions = { keychainService: 'fc.updates', keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }

const log = new CheckLog({
  get: key => SecureStore.getItem(key, OPTIONS),
  set: (key, value) => SecureStore.setItem(key, value, OPTIONS),
})

/// Keeps each check's result, from the one expo-updates makes as the app
/// starts. Drawn once, at the app's root, so it counts whichever screen is open.
export function UpdateWatch(): null {
  const seen = Updates.useUpdates()
  useEffect(() => { if (Updates.isEnabled) log.saw(seen) }, [seen])
  return null
}

export function UpdateStatus(): ReactNode {
  const t = useTheme()
  const checks = useSyncExternalStore(log.onChange, () => log.checks)
  const said = saysUpdates({ enabled: Updates.isEnabled, embedded: Updates.isEmbeddedLaunch, createdAt: Updates.createdAt }, checks)
  return (
    <View style={styles.lines}>
      <Text testID="update-running" style={[t.type.body, { color: t.text }]}>{said.running}</Text>
      <Text testID="update-checked" style={[t.type.detail, { color: t.textMuted }]}>{said.checked}</Text>
      {said.warning !== null && <Text testID="update-warning" accessibilityRole="alert" style={[t.type.body, { color: t.dangerText }]}>{said.warning}</Text>}
    </View>
  )
}

/// "This device" in a normal build. A test build's has the checks as well (test-setup/Device.tsx).
export function ThisDevice(): ReactNode {
  const t = useTheme()
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={[styles.page, { paddingHorizontal: t.edge }]} contentInsetAdjustmentBehavior="automatic">
      <UpdateStatus />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { paddingVertical: space['4'] },
  lines: { gap: space['2'] },
})
