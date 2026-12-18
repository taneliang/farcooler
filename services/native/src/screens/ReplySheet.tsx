/// A reply to a Needs you item, in a native form sheet (ov-1945). The words
/// live in the store's `ui.replies`, as on the web, so closing the sheet
/// keeps them; Send answers the item and closes it.

import { useCallback, type ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'

import { useGlacier, useSelector } from '../../../web/src/client/glacier/select/hooks'
import { needOf, type NeedsWords } from '../../../web/src/client/glacier/select/needs'
import { useTheme } from '../theme'

export function ReplySheet(props: { need: string; words: NeedsWords; onDone(): void }): ReactNode {
  const { need: id, words } = props
  const t = useTheme()
  const { actions } = useGlacier()
  const need = useSelector(useCallback(needOf(id), [id]))
  const text = useSelector(useCallback(state => state.ui.replies[id] ?? '', [id]))
  const send = (): void => {
    const body = text.trim()
    if (!body || !need?.reply) return
    void actions.answer(id, { how: 'decide', task: need.reply.task, body })
    props.onDone()
  }
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: t.bgPanel }}>
      <View style={styles.sheet}>
        <Text style={{ color: t.textMuted, fontSize: 14 }} numberOfLines={2}>{need?.title}</Text>
        <TextInput autoFocus multiline value={text} placeholder={words.replyLabel} placeholderTextColor={t.textFaint}
          accessibilityLabel={words.replyLabel} onChangeText={value => actions.reply(id, value)}
          style={[styles.field, { color: t.text, borderColor: t.borderStrong, backgroundColor: t.bgCard }]} />
        <View style={styles.row}>
          <Pressable onPress={() => { actions.reply(id, null); props.onDone() }} style={styles.button} accessibilityRole="button">
            <Text style={{ color: t.text, fontSize: 16 }}>{words.cancel}</Text>
          </Pressable>
          <Pressable onPress={send} disabled={!text.trim()} accessibilityRole="button"
            style={[styles.button, { backgroundColor: t.accent, opacity: text.trim() ? 1 : 0.4 }]}>
            <Text style={{ color: t.onAccent, fontSize: 16, fontWeight: '600' }}>{words.send}</Text>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  sheet: { padding: 16, gap: 12 },
  field: { minHeight: 120, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12, fontSize: 16, textAlignVertical: 'top' },
  row: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  button: { height: 44, paddingHorizontal: 18, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
})
