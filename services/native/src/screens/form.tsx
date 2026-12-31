/// What a sheet that asks for words holds (ov-2109): what it is about, the field, and the two answers. A question with
/// no words to give is an alert instead (ask.tsx).

import type { ReactNode } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'

import { useAnswerSize } from '../shared/Action'
import { Selectable } from '../shared/selectable'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { KitButton } from './kit-button'

export interface Question {
  title: string
  /// What it is about, on a line of its own: a landing's name, a runner's address.
  about?: string
  text?: string
  /// Why the last try didn't do it.
  failed?: string | null
  /// The way out, and the answer that does it. With no answer to give there is only the way out.
  dismiss: string
  primary: string | null
  /// It ends something.
  destructive?: boolean
  disabled?: boolean
  busy?: boolean
  onClose(): void
  onSubmit(): void
  /// The parts' names to a test, after this.
  id: string
}

export interface FormField { label: string; value: string; onChange(value: string): void; /** More than a line. */ long?: boolean }

export function Form({ field, ...ask }: Question & { field?: FormField }): ReactNode {
  const t = useTheme()
  const off = !!ask.disabled || !!ask.busy
  const size = useAnswerSize(ask.primary === null ? [ask.dismiss] : [ask.dismiss, ask.primary])
  return (
    <>
      <Text style={[t.type.title, { color: t.text }]} accessibilityRole="header">{ask.title}</Text>
      {!!ask.about && <Selectable testID={`${ask.id}-about`} style={[t.type.body, { color: t.text }]}>{ask.about}</Selectable>}
      {!!ask.text && <Text style={[t.type.detail, { color: t.textMuted }]}>{ask.text}</Text>}
      {field && (
        <View style={styles.labeled}>
          {/* The field says it itself to a screen reader. */}
          <Text style={[t.type.detail, { color: t.textMuted }]} accessibilityElementsHidden importantForAccessibility="no" aria-hidden>{field.label}</Text>
          <TextInput value={field.value} onChangeText={field.onChange} accessibilityLabel={field.label} multiline={!!field.long} autoFocus={!field.long} selectTextOnFocus={!field.long}
            {...(!field.long && { returnKeyType: 'done', onSubmitEditing: () => { if (!off) ask.onSubmit() } })} placeholderTextColor={t.placeholder}
            style={[styles.field, field.long && styles.long, { minHeight: field.long ? 88 : t.touch, borderRadius: t.radius.field, fontSize: t.type.body.fontSize, color: t.text, backgroundColor: t.fill, borderColor: t.controlEdge }]} />
        </View>
      )}
      {!!ask.failed && <Text style={[t.type.detail, { color: t.dangerText }]} accessibilityRole="alert">{ask.failed}</Text>}
      <View style={styles.answers}>
        <KitButton id={`${ask.id}-dismiss`} variant="secondary" label={ask.dismiss} answer={size} onPress={ask.onClose} />
        {/* One that ends something isn't the filled button a hand goes to. */}
        {ask.primary !== null && (
          <KitButton id={`${ask.id}-primary`} variant={ask.destructive ? 'secondary' : 'primary'} destructive={ask.destructive} label={ask.primary} answer={size}
            disabled={off} busy={ask.busy} onPress={ask.onSubmit} />
        )}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  labeled: { gap: space['2'] },
  field: { paddingHorizontal: space['3'], borderWidth: StyleSheet.hairlineWidth },
  long: { paddingVertical: space['3'], textAlignVertical: 'top' },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: space['2'], paddingTop: space['1'], width: '100%' },
})
