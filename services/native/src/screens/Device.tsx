/// The device checks (ov-1945, ov-1965): the session key, a passkey sign-in to
/// the local test runner (src/signin/walk.ts), a local push, and which update is running. Each
/// result is shown and sent to the local test setup's log, so the report can
/// quote what the device said. `run` (farcooler-spike://device?run=1) runs
/// them all as the screen opens, for a headless emulator with no one to tap.

import * as Notifications from 'expo-notifications'
import * as Updates from 'expo-updates'
import { useEffect, useState, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import { BUILD_NOTE } from '../build-note'
import { sessionKey } from '../signin/device'
import { signInWalk } from '../signin/walk'
import { fromB64, toB64 } from '../signin/webauthn'
import { useTheme } from '../shared/theme'

/// The local test setup, on the computer the device is plugged into or the
/// emulator runs on: `adb reverse tcp:8787 tcp:8787` makes the phone's own
/// 127.0.0.1 the computer's (ov-1965), which 10.0.2.2, the emulator's alias,
/// never is on a phone. The updates URL in app.json is still 10.0.2.2.
export const LOCAL = 'http://127.0.0.1:8787'
const ALIAS = 'fc-session'

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
})

async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(`${LOCAL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json()
  if (!res.ok) throw new Error(json.error ?? res.statusText)
  return json
}
export const note = (what: string, detail: object) => post('/note', { what, ...detail }).catch(() => {})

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
    return `${info.securityLevel}${info.hardware ? ' (hardware)' : ''}, attestation chain ${info.chain ?? '–'}${info.root ? ` to ${info.root}` : ''}; the runner ${ok ? 'checked' : 'REFUSED'} its signature`
  },
  /// Device sign-in (ov-1965): the passkey made and signed in with through
  /// Credential Manager, the Keystore session key enrolled by that verified
  /// login, then two reconnects signed by the key alone.
  async passkey() {
    const walked = await signInWalk({ device: FcDevice, alias: ALIAS, post })
    return `signed in from ${walked.origin}; session key ${walked.securityLevel} enrolled, ${walked.reconnects} reconnects with no prompt`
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
      result = { ok: false, text: String((error as Error)?.message ?? error) }
    }
    setResults(r => ({ ...r, [name]: result }))
    await note(`device: ${name}`, { platform: Platform.OS, ...result })
  }
  useEffect(() => {
    void note('launched', { platform: Platform.OS, buildNote: BUILD_NOTE, updateId: Updates.updateId, embedded: Updates.isEmbeddedLaunch, runtimeVersion: Updates.runtimeVersion })
    if (!props.run) return
    void (async () => { for (const name of ['sessionKey', 'push', 'update', 'passkey']) await runOne(name) })()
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
      {row('sessionKey', 'Make the session key')}
      {row('passkey', 'Sign in with a passkey')}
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
