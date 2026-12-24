/// The question a runner link asks before anything is sent to its address
/// (ov-2045; runner/choice.ts holds the rules). Back cancels.

import type { ReactNode } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native'

import { originOf } from '../runner/choice'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { useClear } from './room'

export function AskRunner({ asked, onConnect, onCancel }: { asked: string; onConnect: () => void; onCancel: () => void }): ReactNode {
  const t = useTheme()
  const origin = originOf(asked)
  const clear = useClear(24)
  const button = (id: string, title: string, press: () => void, filled: boolean) => (
    <Pressable testID={id} onPress={press} accessibilityRole="button"
      style={({ pressed }) => [styles.button, { minHeight: t.touch, borderRadius: t.radius.control, backgroundColor: filled ? t.accent : t.fill, opacity: pressed ? 0.7 : 1 }]}>
      <Text style={[t.type.button, { color: filled ? t.onAccent : t.text }]}>{title}</Text>
    </Pressable>
  )
  return (
    <Modal transparent animationType="fade" onRequestClose={onCancel} statusBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}>
      <View style={[styles.scrim, clear, { backgroundColor: t.scrim }]}>
        <ScrollView style={[styles.box, { borderRadius: t.radius.sheet, backgroundColor: t.bgRaised }]} contentContainerStyle={styles.inside}>
          <Text style={[t.type.title, { color: t.text }]} accessibilityRole="header">
            {origin ? 'Connect to another runner?' : "This link can't be used"}
          </Text>
          {origin && <Text testID="ask-runner-address" style={[t.type.body, styles.address, { color: t.text, borderRadius: t.radius.code, backgroundColor: t.fill }]} selectable>{origin}</Text>}
          <Text style={[t.type.detail, { color: t.textMuted }]}>
            {origin
              ? 'A link asked for this. The app would show what this address sends, and send it what you type. Connect only if you just started farcooler web yourself.'
              : "Its address isn't one that farcooler web prints. You're still on the same runner."}
          </Text>
          <View style={styles.buttons}>
            {button('ask-runner-cancel', origin ? 'Cancel' : 'Close', onCancel, false)}
            {origin && button('ask-runner-connect', 'Connect', onConnect, true)}
          </View>
        </ScrollView>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  scrim: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  box: { width: '100%', maxWidth: 420, flexGrow: 0 },
  inside: { padding: space['5'], gap: space['3'] },
  address: { padding: space['3'] },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, paddingTop: 4 },
  button: { minWidth: 96, paddingHorizontal: space['4'], alignItems: 'center', justifyContent: 'center' },
})
