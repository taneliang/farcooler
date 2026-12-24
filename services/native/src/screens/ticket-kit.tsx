/// A ticket's page in the app (ov-2072): what Android and iOS draw their own
/// way for the shared screen (shared/Ticket.tsx). The Activity is an inverted
/// FlatList, as the orchestrator pane's thread is, and a reply, a question's
/// card and the message box are the pane's own (thread-parts.tsx). The tabs
/// are one segmented row, ⋯ is in the page's header and opens a sheet, and Rename and Close are a dialog.

import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import { Icon } from '../icons/Icon'
import { useTheme, type Theme } from '../shared/theme'
import type { ActivityListProps, TicketDialogProps, TicketKit } from '../shared/Ticket'
import { headerButton, noHeaderButton } from './header'
import { useClear } from './room'
import { Glyph, MessageBox, Prose, Question, stylesFor as partsFor, threadPad, useKeptPlace, type Asking } from './thread-parts'

const none = (): void => {}
type Props<K extends keyof TicketKit> = ComponentProps<TicketKit[K]>

function List({ label, lines, row, onNearStart }: ActivityListProps): ReactNode {
  // Newest first, for the inverted list: it stays at the bottom as lines arrive.
  const newestFirst = useMemo(() => [...lines].reverse(), [lines])
  const { list, measured } = useKeptPlace(newestFirst)
  const renderItem = useCallback(({ item, index }: { item: string; index: number }) => (
    <View onLayout={event => measured(item, event)}>{row(newestFirst.length - 1 - index, false)}</View>
  ), [row, measured, newestFirst.length])
  return (
    <FlatList {...list} inverted data={newestFirst} keyExtractor={line => line} renderItem={renderItem} accessibilityLabel={label} testID="ticket-activity"
      onEndReached={onNearStart} onEndReachedThreshold={0.5} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={threadPad} />
  )
}

function Body({ row }: Props<'Body'>): ReactNode {
  const parts = partsFor(useTheme())
  return (
    <>
      {row.kind === 'prose' ? <Prose text={row.text} styles={parts} /> : row.text ? <Text style={row.kind === 'notice' ? parts.notice : parts.text} selectable>{row.text}</Text> : null}
      {row.files?.map(file => <Text key={`${file.from}:${file.index}`} style={parts.file}>{file.name}{file.size ? ` · ${file.size}` : ''}</Text>)}
    </>
  )
}

function Asked({ id, asks }: Props<'Question'>): ReactNode {
  const theme = useTheme()
  const shared = useMemo<Asking | null>(() => asks.words ? { ...asks, words: asks.words, styles: partsFor(theme), theme, onOpenNeeds: none } : null, [asks, theme])
  return shared && <Question id={id} shared={shared} />
}

function Composer({ compose, label, sendLabel }: Props<'Composer'>): ReactNode {
  const { actions } = useGlacier()
  const theme = useTheme()
  const { draftKey, draft, box, submit } = compose
  return <MessageBox box={box} text={draft.text} onText={text => actions.draft(draftKey, { text, pasted: [], notSent: false })} onSend={submit}
    label={label} sendLabel={sendLabel} sending={draft.sending} testID="ticket" styles={partsFor(theme)} theme={theme} />
}

function Tabs({ label, items, value, onChange }: Props<'Tabs'>): ReactNode {
  const s = stylesFor(useTheme())
  return (
    <View style={s.tabs} accessibilityRole="tablist" accessibilityLabel={label}>
      {items.map(item => {
        const on = item.id === value
        return (
          <Pressable key={item.id} testID={`ticket-tab-${item.id}`} onPress={() => onChange(item.id)} accessibilityRole="tab" aria-selected={on}
            style={({ pressed }) => [s.tab, on && s.tabOn, pressed && !on && s.pressed]}>
            <Text style={[s.tabText, on && s.tabTextOn]} numberOfLines={1} maxFontSizeMultiplier={1.3}>{item.label}{item.count ? <Text style={s.count}> {item.count}</Text> : null}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

function Menu({ label, entries, onSelect }: Props<'Menu'>): ReactNode {
  const s = stylesFor(useTheme())
  const { left: fromLeft, right: fromRight, bottom } = useSafeAreaInsets()
  const [open, setOpen] = useState(false)
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, undefined>>>()
  useLayoutEffect(() => {
    navigation.setOptions(headerButton({ of: 'ellipsis', title: label, id: 'ticket-more', onPress: () => setOpen(true) }))
    return () => navigation.setOptions(noHeaderButton)
  }, [navigation, label])
  const close = (): void => setOpen(false)
  // iOS shows no second sheet or dialog while one is still leaving: what is picked runs once this one has left.
  const picked = useRef<string | null>(null)
  const pick = (id: string): void => {
    close()
    if (Platform.OS === 'ios') picked.current = id
    else onSelect(id)
  }
  const left = (): void => {
    const id = picked.current
    picked.current = null
    if (id !== null) onSelect(id)
  }
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close} onDismiss={left} supportedOrientations={['portrait', 'landscape']}>
      <Pressable style={s.scrim} onPress={close} accessibilityElementsHidden importantForAccessibility="no" />
      <View style={[s.sheet, { left: fromLeft, right: fromRight, paddingBottom: Math.max(12, bottom) }]} accessibilityViewIsModal onAccessibilityEscape={close} accessibilityRole="menu">
        {entries.map(entry => entry.separator ? <View key={entry.id} style={s.rule} /> : (
          <Pressable key={entry.id} onPress={() => pick(entry.id)} accessibilityRole="menuitem" style={({ pressed }) => [s.entry, pressed && s.pressed]}>
            <Icon of={entry.icon} like={s.entryText} color={entry.danger ? s.danger.color : undefined} />
            <Text style={[s.entryText, entry.danger && s.danger]}>{entry.label}</Text>
          </Pressable>
        ))}
      </View>
    </Modal>
  )
}

function Dialog({ title, primary, dismiss, close, busy, disabled, field, body, failed, onClose, onSubmit }: TicketDialogProps): ReactNode {
  const theme = useTheme()
  const s = stylesFor(theme)
  const off = disabled || busy
  const clear = useClear(24)
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <KeyboardAvoidingView behavior="padding" style={[s.over, clear]}>
        <Pressable style={s.scrim} onPress={onClose} accessibilityElementsHidden importantForAccessibility="no" />
        <View style={s.dialog} accessibilityViewIsModal onAccessibilityEscape={onClose}>
          <View style={s.dialogHead}>
            <Text style={s.dialogTitle} accessibilityRole="header">{title}</Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={close} style={({ pressed }) => [s.more, pressed && s.pressed]}>
              <Icon of="x" like={s.closeText} />
            </Pressable>
          </View>
          {field && <View style={s.labeled}>
            {/* The field says it itself to a screen reader. */}
            <Text style={s.label} accessibilityElementsHidden importantForAccessibility="no" aria-hidden>{field.label}</Text>
            <TextInput style={s.field} value={field.value} onChangeText={field.onChange} accessibilityLabel={field.label} autoFocus selectTextOnFocus
            returnKeyType="done" onSubmitEditing={() => { if (!off) onSubmit() }} placeholderTextColor={theme.textFaint} />
          </View>}
          {body && <Text style={s.text}>{body}</Text>}
          {failed && <Text style={s.danger} accessibilityRole="alert">{failed}</Text>}
          <View style={s.dialogActions}>
            <Pressable onPress={onClose} accessibilityRole="button" style={({ pressed }) => [s.button, pressed && s.pressed]}>
              <Text style={s.buttonText}>{dismiss}</Text>
            </Pressable>
            <Pressable onPress={onSubmit} disabled={off} accessibilityRole="button" aria-disabled={off} aria-busy={busy} style={[s.button, s.primary, off && s.off]}>
              {busy ? <ActivityIndicator color={theme.onAccent} /> : <Text style={[s.buttonText, s.primaryText]}>{primary}</Text>}
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

function Picker({ label, items, value, disabled, onChange }: Props<'Picker'>): ReactNode {
  const s = stylesFor(useTheme())
  return (
    <View style={s.picker}>
      {/* The group says it itself to a screen reader. */}
      <Text style={s.label} accessibilityElementsHidden importantForAccessibility="no" aria-hidden>{label}</Text>
      <View style={s.choices} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {items.map(item => {
          const on = item.id === value
          const off = disabled || !!item.unavailable
          return (
            <Pressable key={item.id} onPress={() => onChange(item.id)} disabled={off} accessibilityRole="radio" aria-checked={on} aria-disabled={off}
              style={[s.choice, on && s.choiceOn, off && s.off]}>
              <Text style={s.buttonText}>{item.label}</Text>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}

function Button({ label, name, primary, ghost, disabled, loading, onPress }: Props<'Button'>): ReactNode {
  const theme = useTheme()
  const s = stylesFor(theme)
  const off = !!disabled || !!loading
  return (
    <Pressable onPress={onPress} disabled={off} accessibilityRole="button" accessibilityLabel={name ?? label} aria-disabled={off} aria-busy={!!loading}
      style={({ pressed }) => [s.button, primary ? s.primary : !ghost && s.secondary, pressed && (primary ? s.primaryPressed : s.pressed), disabled && !loading && s.off]}>
      {loading ? <ActivityIndicator color={primary ? theme.onAccent : theme.text} /> : <Text style={[s.buttonText, primary && s.primaryText]}>{label}</Text>}
    </Pressable>
  )
}

function State({ status, progress }: Props<'Glyph'>): ReactNode {
  return <View style={marks.box}><Glyph glyph={status} progress={progress} theme={useTheme()} /></View>
}
function Mark({ of, like }: Props<'Icon'>): ReactNode {
  return <View style={marks.column}><Icon of={of} like={like} /></View>
}

function Loading({ label }: { label: string }): ReactNode {
  return <View style={marks.center}><ActivityIndicator accessibilityLabel={label} /></View>
}

export const ticketKit: TicketKit = {
  List, Body, Question: Asked, Composer, Tabs, Menu, Dialog, Picker, Button, Glyph: State, Icon: Mark, Loading,
  // The navigator draws Back.
  Back: () => null,
  Scroll: ({ label, children }: Props<'Scroll'>) => <ScrollView accessibilityLabel={label} contentContainerStyle={marks.page} testID="ticket-brief">{children}</ScrollView>,
}

const marks = StyleSheet.create({
  box: { width: 16, height: 21, alignItems: 'center' },
  /// As wide as a glyph's box, so the words after either line up; a larger icon stands out of it evenly.
  column: { width: 16, alignItems: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  page: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24 },
})

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  tabs: { flexDirection: 'row', borderRadius: 10, padding: 2, backgroundColor: t.bgCard },
  // As wide as its words need, so four fit a page beside the docked orchestrator.
  tab: { flexGrow: 1, minHeight: 44, paddingHorizontal: 4, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  tabOn: { backgroundColor: t.bgSelected },
  tabText: { color: t.textMuted, fontSize: 14 },
  // The same weight, so the tabs hold still as one is picked.
  tabTextOn: { color: t.text },
  count: { color: t.textFaint, fontWeight: '400', fontVariant: ['tabular-nums'] },
  pressed: { backgroundColor: t.bgPressed },
  more: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  scrim: { ...StyleSheet.absoluteFill as object, backgroundColor: t.scrim },
  sheet: { position: 'absolute', bottom: 0, maxWidth: 560, marginHorizontal: 'auto', paddingTop: 12, paddingHorizontal: 8, borderTopLeftRadius: 16, borderTopRightRadius: 16, backgroundColor: t.bgRaised },
  entry: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, borderRadius: 10 },
  entryText: { flexShrink: 1, color: t.text, fontSize: 17 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4, marginHorizontal: 16, backgroundColor: t.border },
  over: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  dialog: { width: '100%', maxWidth: 420, padding: 20, gap: 14, borderRadius: 16, backgroundColor: t.bgRaised },
  // The close icon ends at the content's edge, inside its 44 px.
  dialogHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: -8, marginRight: -14 },
  closeText: { color: t.textMuted, fontSize: 17 },
  labeled: { gap: 6 },
  label: { color: t.textMuted, fontSize: 14, lineHeight: 20 },
  dialogTitle: { flex: 1, paddingVertical: 10, lineHeight: 24, color: t.text, fontSize: 18, fontWeight: '600' },
  dialogActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  field: { minHeight: 44, borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: t.text, backgroundColor: t.bgCard, borderWidth: StyleSheet.hairlineWidth, borderColor: t.controlEdge },
  text: { color: t.text, fontSize: 15, lineHeight: 21 },
  danger: { color: t.dangerText },
  // As wide as its card: the choices wrap in it, and what comes after is on a row below, 12 px down with the card's gap.
  picker: { width: '100%', gap: 6, marginBottom: 4 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { minHeight: 44, paddingHorizontal: 14, borderRadius: 10, justifyContent: 'center', borderWidth: 1, borderColor: t.borderStrong },
  choiceOn: { borderColor: t.accent, backgroundColor: t.accentSoft },
  button: { minHeight: 44, paddingHorizontal: 14, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  secondary: { backgroundColor: t.bgPanel, borderWidth: StyleSheet.hairlineWidth, borderColor: t.borderStrong },
  primary: { minWidth: 96, backgroundColor: t.accent },
  primaryPressed: { backgroundColor: t.accentPressed },
  primaryText: { color: t.onAccent },
  buttonText: { color: t.text, fontSize: 15, fontWeight: '500' },
  off: { opacity: 0.45 },
})
