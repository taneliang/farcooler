/// A ticket's page in the app (ov-2072): what Android and iOS draw their own
/// way for the shared screen (shared/Ticket.tsx). The Activity is an inverted
/// FlatList, as the orchestrator pane's thread is, and a reply, a question's
/// card and the message box are the pane's own (thread-parts.tsx). The tabs
/// are one segmented row, ⋯ is in the page's header and opens a sheet, and Rename and Close are a dialog.

import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { useCallback, useLayoutEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native'

import { Icon } from '../icons/Icon'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import type { ActivityListProps, TicketDialogProps, TicketKit } from '../shared/Ticket'
import { headerButton, noHeaderButton } from './header'
import { useSpins } from './Connection'
import { useOnShow } from './on-show'
import { useClear } from './room'
import { Sheet } from './sheet'
import { Glyph, MessageBox, Prose, Question, stylesFor as partsFor, threadPad, useKeptPlace, type Asking } from './thread-parts'

const none = (): void => {}
type Props<K extends keyof TicketKit> = ComponentProps<TicketKit[K]>

function List({ label, lines, row, onNearStart }: ActivityListProps): ReactNode {
  // Newest first, for the inverted list: it stays at the bottom as lines arrive.
  const newestFirst = useMemo(() => [...lines].reverse(), [lines])
  const { list, measured } = useKeptPlace(newestFirst, useOnShow())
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

function Composer({ compose, label, sendLabel, files, attach }: Props<'Composer'>): ReactNode {
  const theme = useTheme()
  return <MessageBox compose={compose} label={label} sendLabel={sendLabel} files={files} attach={attach} testID="ticket" styles={partsFor(theme)} theme={theme} />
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
  const [open, setOpen] = useState(false)
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, undefined>>>()
  useLayoutEffect(() => {
    navigation.setOptions(headerButton({ of: 'ellipsis', title: label, id: 'ticket-more', onPress: () => setOpen(true) }))
    return () => navigation.setOptions(noHeaderButton)
  }, [navigation, label])
  return <Sheet open={open} onClose={() => setOpen(false)} entries={entries} onSelect={onSelect} />
}

function Dialog({ title, primary, dismiss, close, busy, disabled, field, body, failed, onClose, onSubmit }: TicketDialogProps): ReactNode {
  const theme = useTheme()
  const s = stylesFor(theme)
  const off = disabled || busy
  const clear = useClear(24)
  const shows = useOnShow()
  return (
    <Modal visible={shows} transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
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
            returnKeyType="done" onSubmitEditing={() => { if (!off) onSubmit() }} placeholderTextColor={theme.placeholder} />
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
              <Text style={s.choiceText}>{item.label}</Text>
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
  const theme = useTheme()
  return <View style={[marks.box, { height: theme.type.body.lineHeight }]}><Glyph glyph={status} progress={progress} theme={theme} /></View>
}
function Mark({ of, like }: Props<'Icon'>): ReactNode {
  return <View style={marks.column}><Icon of={of} like={like} /></View>
}

function Loading({ label }: { label: string }): ReactNode {
  return <View style={marks.center}>{useSpins() && <ActivityIndicator accessibilityLabel={label} />}</View>
}

export const ticketKit: TicketKit = {
  List, Body, Question: Asked, Composer, Tabs, Menu, Dialog, Picker, Button, Glyph: State, Icon: Mark, Loading,
  // The navigator draws Back.
  Back: () => null,
  Scroll: ({ label, children }: Props<'Scroll'>) => <ScrollView accessibilityLabel={label} contentContainerStyle={[marks.page, { paddingHorizontal: useTheme().edge }]} testID="ticket-brief">{children}</ScrollView>,
}

const marks = StyleSheet.create({
  box: { width: 16, alignItems: 'center' },
  /// As wide as a glyph's box, so the words after either line up; a larger icon stands out of it evenly.
  column: { width: 16, alignItems: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  page: { paddingTop: space['2'], paddingBottom: space['6'] },
})

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  tabs: { flexDirection: 'row', borderRadius: t.radius.control, padding: space['0'], backgroundColor: t.fill },
  // As wide as its words need, so four fit a page beside the docked orchestrator.
  tab: { flexGrow: 1, minHeight: 44, paddingHorizontal: space['1'], borderRadius: t.radius.control, alignItems: 'center', justifyContent: 'center' },
  tabOn: { backgroundColor: t.segment },
  tabText: { ...t.type.detail, color: t.textMuted },
  // The same weight, so the tabs hold still as one is picked.
  tabTextOn: { color: t.text },
  count: { color: t.textFaint, fontWeight: '400', fontVariant: ['tabular-nums'] },
  pressed: { backgroundColor: t.bgPressed },
  more: { width: t.touch, height: t.touch, borderRadius: t.touch / 2, alignItems: 'center', justifyContent: 'center' },
  scrim: { ...StyleSheet.absoluteFill as object, backgroundColor: t.scrim },
  over: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  dialog: { width: '100%', maxWidth: 420, padding: space['5'], gap: space['4'], borderRadius: t.radius.sheet, backgroundColor: t.bgRaised },
  // The close icon ends at the content's edge, inside its box.
  dialogHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space['2'], marginTop: -space['2'], marginRight: -(t.touch / 2 - 8) },
  closeText: { color: t.textMuted, fontSize: 17 },
  labeled: { gap: space['2'] },
  label: { ...t.type.detail, color: t.textMuted },
  dialogTitle: { ...t.type.title, flex: 1, paddingVertical: Math.floor((t.touch - t.type.title.lineHeight) / 2), color: t.text },
  dialogActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space['2'] },
  field: { minHeight: t.touch, borderRadius: t.radius.field, paddingHorizontal: space['3'], fontSize: t.type.body.fontSize, color: t.text, backgroundColor: t.fill, borderWidth: StyleSheet.hairlineWidth, borderColor: t.controlEdge },
  text: { ...t.type.body, color: t.text },
  danger: { color: t.dangerText },
  // As wide as its card: the choices wrap in it, and what comes after is on a row below, 12 px down with the card's gap.
  picker: { width: '100%', gap: space['2'], marginBottom: space['1'] },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space['2'] },
  choice: { minHeight: t.touch, paddingHorizontal: space['4'], borderRadius: t.radius.control, justifyContent: 'center', borderWidth: 1, borderColor: t.borderStrong },
  choiceOn: { borderColor: t.accent, backgroundColor: t.accentSoft },
  choiceText: { ...t.type.detail, color: t.text },
  button: { minHeight: t.touch, paddingHorizontal: space['4'], paddingVertical: space['2'], borderRadius: t.radius.control, alignItems: 'center', justifyContent: 'center' },
  secondary: { backgroundColor: t.fill },
  primary: { minWidth: 96, backgroundColor: t.accent },
  primaryPressed: { backgroundColor: t.accentPressed },
  primaryText: { color: t.onAccent },
  buttonText: { ...t.type.button, color: t.text },
  off: { opacity: 0.45 },
})
