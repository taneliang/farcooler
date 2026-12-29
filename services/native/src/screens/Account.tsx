/// The account, its passkey and its runners (ov-2022): sign in, one touch of
/// the passkey for the runners it vouches for, then a runner to connect to.
/// Signing out deletes this phone's keys, and has the runner in use let go of its own. Notifications are turned on here
/// (ov-2075): iOS asks once, so it asks on a press. What went wrong on this phone
/// is listed here, with what the runner was sent (ov-2103). A runner whose
/// notifications can't say what they are about has why, and the button that
/// ends it (ov-2160). Who can reach the runner in use is here too, and a new
/// key's notification opens it on that key (ov-2206, Devices.tsx).

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native'

import { phoneNow, relay, signOut } from '../account/native'
import type { Phone } from '../account/phone'
import { wordless } from '../account/renewal'
import { saysFailure, saysNotices, saysWordless } from '../account/words'
import { faults } from '../faults/native'
import type { NewKey } from '../notices/shown'
import { leaveNotices, onStanding, standing, turnOn } from '../notices/native'
import type { Devices as Source } from '../runner/devices'
import type { RunnerSource } from '../runner/source'
import { WHAT_IS_SENT, saysFault } from '../faults/words'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { Button } from './Button'
import { Devices } from './Devices'
import { useCovered } from './header'
import { Renew, type Renews, useOffer } from './KeyOffer'

const none = (): (() => void) => () => {}
/// This phone, as the account signs in and out.
export function usePhone(): Phone | null {
  return useSyncExternalStore(listener => relay.onAccount(listener), phoneNow)
}
/// The runners it holds.
export function useRunners(phone: Phone | null): Phone['runners'] | null {
  return useSyncExternalStore(phone ? listener => phone.onChange(listener) : none, () => phone?.runners ?? null)
}

export function Account({ current, source, newKey, onKeySeen, onRenew, onRunner, onSignOut }: Renews & {
  /// What a tapped notification of a new key is about.
  newKey: NewKey | null
  /// The person has left it.
  onKeySeen: () => void
  onRunner: (id: string) => void
  onSignOut: () => void
}): ReactNode {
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
  const page = useRef<ComponentRef<typeof ScrollView>>(null)
  const devicesAt = useRef(0)
  const covered = useCovered()
  // Below iOS's header, which is over the page and which the scroll view's own sums leave out.
  const onFound = useCallback((y: number) => page.current?.scrollTo({ y: devicesAt.current + y - covered - space['4'] }), [covered])
  useEffect(() => onKeySeen, [onKeySeen])
  const inUse = runners?.find(r => r.id === current)
  return (
    <ScrollView ref={page} style={{ backgroundColor: t.bgPanel }} contentContainerStyle={[styles.page, { paddingHorizontal: t.edge }]} contentInsetAdjustmentBehavior="automatic">
      {!phone && <>
        <Text style={[t.type.body, { color: t.text }]}>Sign in to connect to your runners.</Text>
        {button('account-sign-in', 'Sign In', run(() => relay.signIn()), true)}
      </>}
      {phone && <>
        <Text testID="account-email" style={[t.type.body, { color: t.textMuted }]}>{`Signed in${phone.account.email ? ` as ${phone.account.email}` : ''}`}</Text>
        {runners!.map(r => (
          <Pressable key={r.id} testID={`account-runner-${r.label}`} onPress={() => { if (r.id !== current) onKeySeen(); onRunner(r.id) }} disabled={busy} accessibilityRole="button" accessibilityState={{ selected: r.id === current }}
            style={({ pressed }) => [styles.runner, { borderRadius: t.radius.group, backgroundColor: pressed ? t.bgSelected : t.bgCard }]}>
            <Text style={[t.type.heading, { color: t.text }]}>{r.label}</Text>
            <Text style={[t.type.detail, { color: t.textMuted }]}>{r.id === current ? 'In use' : 'Connect'}</Text>
          </Pressable>
        ))}
        {!runners!.length && <Text style={[t.type.body, { color: t.text }]}>Your passkey knows your runners. Use it once and they appear here.</Text>}
        {button('account-passkey', runners!.length ? 'Find Runners Again' : 'Use Your Passkey', run(() => phone.usePasskey()), !runners!.length)}
        {!!runners!.length && saysNotices(notices) !== null && <Text testID="account-notices" style={[t.type.body, { color: t.textMuted }]}>{saysNotices(notices)}</Text>}
        {!!runners!.length && (notices === 'ask' || notices === 'failed') && button('account-notices-on', notices === 'ask' ? 'Turn On Notifications' : 'Try Again', run(turnOn))}
        {!!runners!.length && notices === 'denied' && button('account-notices-settings', 'Open Settings', run(() => Linking.openSettings()))}
        {notices === 'on' && <Wordless phone={phone} current={current} source={source} onRenew={onRenew} />}
        {button('account-sign-out', 'Sign Out', run(async () => { await source?.leave?.(); onSignOut(); await signOut(leaveNotices()) }))}
        {source?.devices && inUse && (
          <View onLayout={({ nativeEvent }) => { devicesAt.current = nativeEvent.layout.y }}>
            <Devices key={inUse.id} runner={inUse.label} others={runners!.filter(r => r !== inUse).map(r => r.label)} source={source as RunnerSource & { devices: Source }} wanted={newKey} onFound={onFound} />
          </View>
        )}
      </>}
      {said !== null && <Text testID="account-said" style={[t.type.body, { color: t.dangerText }]} accessibilityLiveRegion="polite">{said}</Text>}
      <View style={styles.busy}>{busy && <ActivityIndicator />}</View>
      <Faults />
    </ScrollView>
  )
}

/// The runners whose notifications keep the relay's fixed words here, while notifications are on: nothing when none does.
/// The one whose key the offer above the screen (KeyOffer.tsx) is about has both reasons there, so it isn't offered twice.
function Wordless({ phone, ...renews }: Renews & { phone: Phone }): ReactNode {
  const above = useOffer(phone, false)?.runner.id
  return wordless(phone, Date.now()).filter(({ runner }) => runner.id !== above).map(({ runner, why, ends }) => (
    <View key={runner.id} testID={`account-wordless-${runner.label}`}>
      <Renew id={`account-renew-${runner.label}`} runner={runner.id} words={saysWordless(runner.label, why, ends)} makes={why === 'none'} {...renews} />
    </View>
  ))
}

/// What went wrong on this phone, and what its runner was sent of it (ov-2103): newest first, nothing when nothing did.
function Faults(): ReactNode {
  const t = useTheme()
  const items = useSyncExternalStore(faults.onChange, () => faults.items)
  if (!items.length) return null
  return (
    <View testID="account-faults" style={styles.faults}>
      <Text style={[t.type.heading, { color: t.text }]} accessibilityRole="header">Problems on This Phone</Text>
      <Text style={[t.type.detail, { color: t.textMuted }]}>{WHAT_IS_SENT}</Text>
      {items.map((item, i) => {
        const said = saysFault(item)
        return (
          <View key={i} style={[styles.runner, { borderRadius: t.radius.group, backgroundColor: t.bgCard }]}>
            <Text style={[t.type.heading, { color: t.text }]}>{said.title}</Text>
            <Text style={[t.type.detail, { color: t.textMuted }]}>{said.happened}</Text>
            <Text style={[t.type.detail, { color: t.textMuted }]}>{said.standing}</Text>
          </View>
        )
      }).reverse()}
    </View>
  )
}

const styles = StyleSheet.create({
  page: { paddingVertical: space['4'], gap: space['3'] },
  runner: { padding: space['4'], gap: space['1'] },
  busy: { minHeight: 24 },
  faults: { gap: space['3'] },
})
