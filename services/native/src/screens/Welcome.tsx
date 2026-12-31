/// What a Mac opens on with no runner in use (ov-2302, mac/welcome.ts): the app's name and one button, which has the
/// focus, so Return presses it. Signed out it signs in. Signed in, it uses the passkey, and then each runner is a
/// button, the first with the focus. Under them, sample data, for who asks for it.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import { relay, signOut } from '../account/native'
import type { Phone } from '../account/phone'
import { saysFailure } from '../account/words'
import { next, returnKeys } from '../mac/welcome'
import { leaveNotices } from '../notices/native'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { useRunners } from './Account'
import { Button } from './Button'

export function Welcome({ phone, held, onRunner, onSample }: {
  phone: Phone | null
  /// Something is asked over the screen, and Return is its.
  held: boolean
  onRunner(id: string): void
  onSample(): void
}): ReactNode {
  const t = useTheme()
  const runners = useRunners(phone)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  // A runner a browser added since, with no touch.
  useEffect(() => { void phone?.refresh().catch(() => {}) }, [phone])
  useEffect(() => { FcDevice.nameWindow?.('Far Cooler') }, [])

  const run = (work: () => Promise<unknown>) => () => {
    setBusy(true)
    setSaid(null)
    void work().catch(e => setSaid(saysFailure((e as Error).message))).finally(() => setBusy(false))
  }
  const first = next(phone, runners)
  const press = first.kind === 'sign-in' ? run(() => relay.signIn()) : first.kind === 'passkey' ? run(() => phone!.usePasskey()) : () => onRunner(first.id)
  const title = first.kind === 'sign-in' ? 'Sign In' : first.kind === 'passkey' ? 'Use Your Passkey' : runners![0]!.label
  useReturn(busy || held ? null : title, press)

  return (
    <ScrollView testID="welcome" style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.page}>
      <View style={styles.column}>
        <Text accessibilityRole="header" style={[t.type.title, styles.middle, { color: t.text }]}>Far Cooler</Text>
        <Text style={[t.type.body, styles.middle, { color: t.textMuted }]}>
          {!phone ? 'Sign in to connect to your runners.'
            : runners?.length ? 'Choose a runner to connect to.'
            : 'Your passkey knows your runners. Use it once and they appear here.'}
        </Text>
        <View testID="welcome-focus" style={[styles.focus, { borderColor: t.accent, borderRadius: t.radius.control + space['1'] }]}>
          <Button id="welcome-go" title={title} onPress={press} filled disabled={busy} />
        </View>
        {runners?.slice(1).map(r => <Button key={r.id} id={`welcome-runner-${r.label}`} title={r.label} onPress={() => onRunner(r.id)} disabled={busy} />)}
        <View style={styles.busy}>{busy && <ActivityIndicator />}</View>
        {said !== null && <Text testID="welcome-said" accessibilityLiveRegion="polite" style={[t.type.detail, styles.middle, { color: t.dangerText }]}>{said}</Text>}
        {!!runners?.length && <Quiet id="welcome-passkey" title="Find Runners Again" onPress={run(() => phone!.usePasskey())} disabled={busy} />}
        {phone && <Quiet id="welcome-sign-out" title="Sign Out" onPress={run(() => signOut(leaveNotices()))} disabled={busy} />}
        <Quiet id="welcome-sample" title="Look Around With Sample Data" onPress={onSample} disabled={busy} />
      </View>
    </ScrollView>
  )
}

/// Return presses `title`'s button, and nothing while there is none to press.
function useReturn(title: string | null, press: () => void): void {
  const pressed = useRef(press)
  pressed.current = title === null ? () => {} : press
  useEffect(() => {
    const heard = FcDevice.addListener?.('onKey', ({ id }) => { if (id === 'welcome') pressed.current() })
    return () => { heard?.remove(); FcDevice.setKeys?.(returnKeys(null)) }
  }, [])
  useEffect(() => { FcDevice.setKeys?.(returnKeys(title)) }, [title])
}

/// A press that is only words.
function Quiet({ id, title, onPress, disabled }: { id: string; title: string; onPress(): void; disabled: boolean }): ReactNode {
  const t = useTheme()
  return (
    <Pressable testID={id} onPress={onPress} disabled={disabled} accessibilityRole="button" style={({ pressed }) => [styles.quiet, { opacity: pressed || disabled ? 0.6 : 1 }]}>
      <Text style={[t.type.detail, { color: t.accentText }]}>{title}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: space['6'] },
  column: { width: '100%', maxWidth: 320, gap: space['3'] },
  middle: { textAlign: 'center' },
  focus: { borderWidth: 2, padding: 2 },
  busy: { minHeight: 24 },
  quiet: { alignSelf: 'center', paddingVertical: space['1'] },
})
