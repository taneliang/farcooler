/// The account, its passkey and its runners (ov-2022): sign in, one touch of
/// the passkey for the runners it vouches for, then a runner to connect to.
/// Signing out deletes this phone's keys. Notifications are turned on here
/// (ov-2075): iOS asks once, so it asks on a press.

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'

import { phoneNow, relay, signOut } from '../account/native'
import type { Phone } from '../account/phone'
import { saysFailure, saysNotices } from '../account/words'
import { leaveNotices, onStanding, standing, turnOn } from '../notices/native'
import { radius, space, useTheme } from '../shared/theme'

const none = (): (() => void) => () => {}
/// This phone, as the account signs in and out.
export function usePhone(): Phone | null {
  return useSyncExternalStore(listener => relay.onAccount(listener), phoneNow)
}
/// The runners it holds.
export function useRunners(phone: Phone | null): Phone['runners'] | null {
  return useSyncExternalStore(phone ? listener => phone.onChange(listener) : none, () => phone?.runners ?? null)
}

/// The account's button, which the runner's Connect is too (App.tsx).
export function Button({ id, title, onPress, filled = false, disabled = false }: { id: string; title: string; onPress: () => void; filled?: boolean; disabled?: boolean }): ReactNode {
  const t = useTheme()
  return (
    <Pressable testID={id} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.button, { backgroundColor: filled ? t.accent : t.bgCard, opacity: pressed || disabled ? 0.6 : 1 }]}>
      <Text style={[styles.buttonText, { color: filled ? t.onAccent : t.text }]}>{title}</Text>
    </Pressable>
  )
}

export function Account({ current, onRunner, onSignOut }: { current: string | null; onRunner: (id: string) => void; onSignOut: () => void }): ReactNode {
  const t = useTheme()
  const phone = usePhone()
  const runners = useRunners(phone)
  const notices = useSyncExternalStore(onStanding, standing)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  // A runner a browser added since, with no touch. The list on show stands if the relay can't say.
  useEffect(() => { void phone?.refresh().catch(() => {}) }, [phone])

  const run = (work: () => Promise<unknown>) => () => {
    setBusy(true)
    setSaid(null)
    void work().catch(e => setSaid(saysFailure((e as Error).message))).finally(() => setBusy(false))
  }
  const button = (id: string, title: string, press: () => void, filled = false) => (
    <Button key={id} id={id} title={title} onPress={press} filled={filled} disabled={busy} />
  )
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.page} contentInsetAdjustmentBehavior="automatic">
      {!phone && <>
        <Text style={[styles.text, { color: t.text }]}>Sign in to connect to your runners.</Text>
        {button('account-sign-in', 'Sign In', run(() => relay.signIn()), true)}
      </>}
      {phone && <>
        <Text testID="account-email" style={[styles.text, { color: t.textMuted }]}>{`Signed in${phone.account.email ? ` as ${phone.account.email}` : ''}`}</Text>
        {runners!.map(r => (
          <Pressable key={r.id} testID={`account-runner-${r.label}`} onPress={() => onRunner(r.id)} disabled={busy} accessibilityRole="button" accessibilityState={{ selected: r.id === current }}
            style={({ pressed }) => [styles.runner, { backgroundColor: pressed ? t.bgSelected : t.bgCard }]}>
            <Text style={[styles.name, { color: t.text }]}>{r.label}</Text>
            <Text style={{ color: t.textMuted }}>{r.id === current ? 'In use' : 'Connect'}</Text>
          </Pressable>
        ))}
        {!runners!.length && <Text style={[styles.text, { color: t.text }]}>Your passkey knows your runners. Use it once and they appear here.</Text>}
        {button('account-passkey', runners!.length ? 'Find Runners Again' : 'Use Your Passkey', run(() => phone.usePasskey()), !runners!.length)}
        {!!runners!.length && saysNotices(notices) !== null && <Text testID="account-notices" style={[styles.text, { color: t.textMuted }]}>{saysNotices(notices)}</Text>}
        {!!runners!.length && (notices === 'ask' || notices === 'failed') && button('account-notices-on', notices === 'ask' ? 'Turn On Notifications' : 'Try Again', run(turnOn))}
        {!!runners!.length && notices === 'denied' && button('account-notices-settings', 'Open Settings', run(() => Linking.openSettings()))}
        {button('account-sign-out', 'Sign Out', run(async () => { onSignOut(); await signOut(leaveNotices()) }))}
      </>}
      {said !== null && <Text testID="account-said" style={[styles.text, { color: t.dangerText }]} accessibilityLiveRegion="polite">{said}</Text>}
      <View style={styles.busy}>{busy && <ActivityIndicator />}</View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  text: { fontSize: 17, lineHeight: 23 },
  button: { minHeight: space['12'], paddingHorizontal: space['4'], borderRadius: radius.xl, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 17, fontWeight: '600' },
  runner: { borderRadius: 14, padding: 16, gap: 4 },
  name: { fontSize: 17, fontWeight: '600' },
  busy: { minHeight: 24 },
})
