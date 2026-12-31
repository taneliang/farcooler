/// The account, its passkey and its runners (ov-2022), as a settings page (ov-2224): what there is and what can be done
/// are rows in groups, with what explains a group under it. Sign in, one touch of
/// the passkey for the runners it vouches for, then a runner to connect to.
/// Signing out deletes this phone's keys, and has the runner in use let go of its own. Notifications are turned on here
/// (ov-2075): iOS asks once, so it asks on a press. What went wrong on this phone
/// is listed here, with what the runner was sent (ov-2103). A runner whose
/// notifications can't say what they are about has why, and the button that
/// ends it (ov-2160). Who can reach the runner in use is here too, and a new
/// key's notification opens it on that key (ov-2206, Devices.tsx).

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ActivityIndicator, Linking, ScrollView, StyleSheet, View } from 'react-native'

import { phoneNow, relay, signOut } from '../account/native'
import type { Phone } from '../account/phone'
import { wordless } from '../account/renewal'
import { saysFailure, saysNotices, saysNoticesBriefly, saysWordless } from '../account/words'
import { faults } from '../faults/native'
import type { NewKey } from '../notices/shown'
import { leaveNotices, onStanding, standing, turnOn } from '../notices/native'
import type { Devices as Source } from '../runner/devices'
import type { RunnerSource } from '../runner/source'
import { WHAT_IS_SENT, saysFault } from '../faults/words'
import { space, useTheme } from '../shared/theme'
import { Devices } from './Devices'
import { useGoing } from './going'
import { useCovered } from './header'
import { Renew, type Renews, useOffer } from './KeyOffer'
import { Act, Apart, Foot, Head, Row } from './rows'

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
  const { scroll, section, onFound, onSaid } = useGoing(useCovered())
  useEffect(() => onKeySeen, [onKeySeen])
  const inUse = runners?.find(r => r.id === current)
  const many = !!runners?.length
  // What can be done about notifications from here.
  const about = !many ? null : saysNotices(notices)
  const turn = notices === 'ask' || notices === 'failed' ? { id: 'account-notices-on', title: notices === 'ask' ? 'Turn On Notifications' : 'Try Again', press: run(turnOn) }
    : notices === 'denied' ? { id: 'account-notices-settings', title: 'Open Settings', press: run(() => Linking.openSettings()) } : null
  return (
    <ScrollView {...scroll} style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.page} contentInsetAdjustmentBehavior="automatic">
      {!phone && <>
        <Apart />
        <Act id="account-sign-in" title="Sign In" onPress={run(() => relay.signIn())} disabled={busy} first last />
        <Foot>Sign in to connect to your runners.</Foot>
      </>}
      {phone && <>
        <Apart />
        <Row id="account-email" title={`Signed in${phone.account.email ? ` as ${phone.account.email}` : ''}`} bare whole first last />
        <Head title="Runners" />
        {runners!.map((r, i) => (
          <Row key={r.id} id={`account-runner-${r.label}`} title={r.label} value={r.id === current ? 'In use' : 'Connect'} selected={r.id === current} disabled={busy}
            bare first={i === 0} last={false} onPress={() => { if (r.id !== current) onKeySeen(); onRunner(r.id) }}
            handled={{ title: undefined, opens: r.id === current ? '' : 'Connect' }} />
        ))}
        <Act id="account-passkey" title={many ? 'Find Runners Again' : 'Use Your Passkey'} onPress={run(() => phone.usePasskey())} disabled={busy} first={!many} last />
        {!many && <Foot>Your passkey knows your runners. Use it once and they appear here.</Foot>}
        {about !== null && <>
          <Apart />
          <Row title="Notifications" value={saysNoticesBriefly(notices)} bare first last={!turn} />
          {turn && <Act id={turn.id} title={turn.title} onPress={turn.press} disabled={busy} first={false} last />}
          {notices !== 'on' && <Foot id="account-notices">{about}</Foot>}
        </>}
        {notices === 'on' && <Wordless phone={phone} current={current} source={source} onRenew={onRenew} />}
        {source?.devices && inUse && (
          <View onLayout={({ nativeEvent }) => { section.current = nativeEvent.layout.y }}>
            <Devices key={inUse.id} runner={inUse.label} others={runners!.filter(r => r !== inUse).map(r => r.label)} source={source as RunnerSource & { devices: Source }} wanted={newKey} onFound={onFound} onSaid={onSaid} />
          </View>
        )}
        <Apart />
        <Act id="account-sign-out" title="Sign Out" onPress={run(async () => { await source?.leave?.(); onSignOut(); await signOut(leaveNotices()) })} disabled={busy} danger first last />
      </>}
      {said !== null && <Foot id="account-said" bad>{said}</Foot>}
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
  const items = useSyncExternalStore(faults.onChange, () => faults.items)
  if (!items.length) return null
  return (
    <View testID="account-faults">
      <Head title="Problems on This Phone" />
      {[...items].reverse().map((item, i) => {
        const said = saysFault(item)
        return <Row key={i} title={said.title} sub={`${said.happened}\n${said.standing}`} bare whole first={i === 0} last={i === items.length - 1} />
      })}
      <Foot>{WHAT_IS_SENT}</Foot>
    </View>
  )
}

const styles = StyleSheet.create({
  page: { paddingBottom: space['6'] },
  busy: { minHeight: 24 },
})
