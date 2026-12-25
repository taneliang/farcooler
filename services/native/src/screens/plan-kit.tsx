/// The Plan's kit in the app (ov-2074): what Android and iOS draw their own way
/// for the shared screen (shared/Plan.tsx). The list is kept-list.tsx's, of
/// rows as tall as what they hold; a touch drives it, so it has no keyboard
/// row. The buttons are the page's own, and the Next line's field is the
/// system's.

import type { ComponentProps, ReactNode } from 'react'
import { Pressable, StyleSheet, TextInput, View } from 'react-native'

import { Icon } from '../icons/Icon'
import { SCREEN_ICONS } from '../shared/icons'
import type { PlanKit, PlanListProps } from '../shared/Plan'
import { space, useTheme } from '../shared/theme'
import { KeptList } from './kept-list'
import { KitButton } from './kit-button'
import { EmptyMark, LineGlyph, Loading } from './needs-kit'

function List({ lines, row, label }: PlanListProps): ReactNode {
  return (
    <KeptList testID="plan-list" lines={lines} row={index => row(index, false)} style={styles.list} contentContainerStyle={styles.rows}
      accessibilityLabel={label} contentInsetAdjustmentBehavior="automatic" automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" />
  )
}

function Button({ label, kind, hint, busy, pressed, onPress }: ComponentProps<PlanKit['Button']>): ReactNode {
  return <KitButton id={kind === 'reorder' ? 'plan-reorder' : undefined} label={label} hint={hint} variant={kind === 'keep' || pressed ? 'secondary' : 'ghost'} busy={busy} onPress={onPress} />
}

function Move({ up, label, off, onPress }: ComponentProps<PlanKit['Move']>): ReactNode {
  const t = useTheme()
  return (
    <Pressable onPress={onPress} disabled={off} accessibilityRole="button" accessibilityLabel={label} aria-disabled={off}
      android_ripple={t.ripple ? { color: t.ripple, borderless: true } : undefined}
      style={({ pressed }) => [styles.move, { width: t.touch, height: t.touch }, off && styles.off, pressed && !t.ripple && styles.pressed]}>
      <Icon of={up ? 'arrow-up' : 'arrow-down'} like={t.type.body} color={t.textMuted} maxFontSizeMultiplier={1.3} />
    </Pressable>
  )
}

function NextLine({ value, onChange, words, busy, onSubmit, onClose }: ComponentProps<PlanKit['NextLine']>): ReactNode {
  const t = useTheme()
  return (
    <View style={styles.next}>
      <TextInput value={value} onChangeText={onChange} accessibilityLabel={words.next} placeholder={words.nextHint} placeholderTextColor={t.placeholder}
        maxLength={500} autoFocus editable={!busy} returnKeyType="done" onSubmitEditing={onSubmit}
        style={[styles.field, { minHeight: t.touch, borderRadius: t.radius.field, fontSize: t.type.body.fontSize, color: t.text, backgroundColor: t.fill, borderColor: t.controlEdge }]} />
      <View style={styles.acts}>
        <KitButton label={words.save} variant="secondary" busy={busy} onPress={onSubmit} />
        <KitButton label={words.cancel} variant="ghost" onPress={onClose} />
      </View>
    </View>
  )
}

export const planKit: PlanKit = {
  List,
  Glyph: LineGlyph,
  Icon: ({ of }) => {
    const t = useTheme()
    return <View style={styles.icon}><Icon of={of} like={t.type.body} color={t.textMuted} maxFontSizeMultiplier={1.3} /></View>
  },
  EmptyMark: () => <EmptyMark of={SCREEN_ICONS.plan} />,
  Loading: ({ label }) => <View style={styles.over}><Loading label={label} /></View>,
  Button,
  Move,
  NextLine,
}

const styles = StyleSheet.create({
  list: { flex: 1 },
  rows: { paddingBottom: space['6'] },
  over: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  // As wide as a status dot's place, so every row's words start on one edge.
  icon: { width: 16, alignItems: 'center', overflow: 'visible' },
  move: { alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.45 },
  pressed: { opacity: 0.6 },
  next: { gap: space['2'], paddingHorizontal: space['4'], paddingBottom: space['3'] },
  field: { paddingHorizontal: space['3'], borderWidth: StyleSheet.hairlineWidth },
  acts: { flexDirection: 'row', flexWrap: 'wrap', gap: space['2'] },
})
