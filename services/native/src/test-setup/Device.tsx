/// The device checks (ov-1945, ov-1965): the session key, a passkey sign-in to
/// the local test runner (src/signin/walk.ts), a local push, and which update is running. Each
/// result is shown and sent to the local test setup's log, so the report can
/// quote what the device said. `run` (farcooler-spike-test://device?run=1) runs
/// them all as the screen opens, for a headless emulator with no one to tap.
/// On iOS that is the session key, then the passkey with no runner: a Simulator
/// build is unsigned, so iOS refuses the passkey without a sheet, and the log
/// says how. Push stops at an alert no one is there to answer.
/// In a test build only (index.ts).

import * as Notifications from 'expo-notifications'
import * as Updates from 'expo-updates'
import { useEffect, useState, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import { BUILD_NOTE } from '../build-note'
import { sessionKey } from '../signin/device'
import { signInWalk } from '../signin/walk'
import { fromB64, toB64 } from '../signin/webauthn'
import { useTheme } from '../shared/theme'
import { alone } from './alone'
import { COMPUTER, note, post } from './note'

/// The checks' own key, never one a runner enrolls (ov-2044).
const ALIAS = 'fc-test-session'
/// Canary's app host, the one a test build may be listed for.
const RP_ID = 'app.canary.farcooler.com'
/// What the last `alone` made, for its Send button.
let sent = ''
const RUN = Platform.OS === 'ios' ? ['sessionKey', 'alone'] : ['sessionKey', 'push', 'update', 'passkey']

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
})

type Result = { ok: boolean; text: string }

export const CHECKS: Record<string, () => Promise<string>> = {
  /// The Keystore key signs a runner's challenge as an SSH login asks it to
  /// (raw bytes, r then s), and the runner checks it against the key's line:
  /// what an emulator can show, with no passkey to enroll it.
  async sessionKey() {
    const info = FcDevice.sessionKey(ALIAS)
    const key = sessionKey(FcDevice, ALIAS)
    const { challenge } = await post('/session/options', {})
    const signature = toB64(new Uint8Array(await key.sign(fromB64(challenge))))
    const { ok } = await post('/session/check', { line: key.line, challenge, signature, securityLevel: key.securityLevel })
    return `made ${info.made ? 'now' : 'earlier'} in ${info.securityLevel}${info.hardware ? ' (hardware)' : ''}, attestation chain ${info.chain ?? '–'}${info.root ? ` to ${info.root}` : ''}; the runner ${ok ? 'checked' : 'REFUSED'} its signature`
  },
  /// Device sign-in (ov-1965): the passkey made and signed in with through
  /// Credential Manager, the Keystore session key enrolled by that verified
  /// login, then two reconnects signed by the key alone.
  async passkey() {
    const walked = await signInWalk({ device: FcDevice, alias: ALIAS, post })
    return `signed in from ${walked.origin}; session key ${walked.securityLevel} enrolled, ${walked.reconnects} reconnects with no prompt`
  },
  /// The same sign-in with no computer beside the phone (alone.ts): what an
  /// iPhone from TestFlight can run, its answers then sent from the share sheet.
  async alone() {
    sent = ''
    const done = await alone(FcDevice, RP_ID, ALIAS)
    sent = JSON.stringify(done.sent, null, 2)
    return `a passkey signed a made-up login from ${done.origin}; the session key signed too. Send the result to have the runner's own code check it`
  },
  async push() {
    const { granted } = await Notifications.requestPermissionsAsync()
    if (!granted) throw new Error('notifications not allowed')
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('needs', { name: 'Needs you', importance: Notifications.AndroidImportance.HIGH })
    }
    const id = await Notifications.scheduleNotificationAsync({
      content: { title: 'Needs you · ov-1951', body: 'Allow `cargo test -p farcooler-client`?', data: { need: 'n-permission' } },
      trigger: Platform.OS === 'android' ? { channelId: 'needs', seconds: 1, type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL } : null,
    })
    return `scheduled ${id}`
  },
  async update() {
    const check = await Updates.checkForUpdateAsync()
    if (!check.isAvailable) return 'no newer update'
    const fetched = await Updates.fetchUpdateAsync()
    return fetched.isNew ? 'fetched a newer update: restart to run it' : 'nothing new fetched'
  },
}

export function Device(props: { run?: boolean }): ReactNode {
  const t = useTheme()
  const [results, setResults] = useState<Record<string, Result>>({})
  const runOne = async (name: string): Promise<void> => {
    setResults(r => ({ ...r, [name]: { ok: true, text: '…' } }))
    let result: Result
    try {
      result = { ok: true, text: await CHECKS[name]() }
    } catch (error) {
      const { message, cause } = error as Error
      result = { ok: false, text: `${message ?? error}${cause ? ` (${(cause as Error).message ?? cause})` : ''}` }
    }
    setResults(r => ({ ...r, [name]: result }))
    await note(`device: ${name}`, { platform: Platform.OS, ...result })
  }
  useEffect(() => {
    void note('launched', { platform: Platform.OS, buildNote: BUILD_NOTE, updateId: Updates.updateId, embedded: Updates.isEmbeddedLaunch, runtimeVersion: Updates.runtimeVersion })
    if (!props.run) return
    void (async () => { for (const name of RUN) await runOne(name) })()
  }, [props.run])

  const row = (name: string, label: string) => (
    <View key={name} style={[styles.card, { backgroundColor: t.bgCard }]}>
      <Pressable onPress={() => void runOne(name)} style={[styles.button, { backgroundColor: t.accent }]} accessibilityRole="button">
        <Text style={{ color: t.onAccent, fontWeight: '600' }}>{label}</Text>
      </Pressable>
      {results[name] && <Text testID={`result-${name}`} style={{ color: results[name].ok ? t.text : t.dangerText }}>{results[name].text}</Text>}
    </View>
  )
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.screen} contentInsetAdjustmentBehavior="automatic">
      <Text style={[styles.build, { color: t.text }]} testID="build-note">{BUILD_NOTE}</Text>
      <Text style={{ color: t.textMuted }}>
        {`Update ${Updates.updateId ?? '(none)'}\n${Updates.isEmbeddedLaunch ? 'Embedded in the build' : 'Downloaded'} · runtime ${Updates.runtimeVersion?.slice(0, 12) ?? '–'}`}
      </Text>
      {COMPUTER && row('sessionKey', 'Make the session key')}
      {COMPUTER && row('passkey', 'Sign in with a passkey')}
      {row('alone', 'Try a passkey with no runner')}
      {results.alone?.ok && sent !== '' && (
        <Pressable onPress={() => void Share.share({ message: sent })} style={[styles.button, { backgroundColor: t.bgCard }]} accessibilityRole="button">
          <Text style={{ color: t.text }}>Send the result</Text>
        </Pressable>
      )}
      {row('push', 'Send a local push')}
      {row('update', 'Check for an update')}
      <Pressable onPress={() => void Updates.reloadAsync()} style={[styles.button, { backgroundColor: t.bgCard }]} accessibilityRole="button">
        <Text style={{ color: t.text }}>Restart into the newest update</Text>
      </Pressable>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: { padding: 16, gap: 12 },
  build: { fontSize: 20, fontWeight: '700' },
  card: { borderRadius: 12, padding: 12, gap: 8 },
  button: { height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
})
