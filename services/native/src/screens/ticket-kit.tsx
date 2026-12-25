/// A ticket's page in the app (ov-2072): what Android and iOS draw their own
/// way for the shared screen (shared/Ticket.tsx). The Activity is an inverted
/// list, as the orchestrator pane's thread is, and a reply, a question's
/// card and the message box are the pane's own (thread-parts.tsx). The tabs
/// are the system's segments, ⋯ is a menu in the page's header, Rename is a sheet and Close an alert (ov-2109).

import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { useCallback, useLayoutEffect, useMemo, useRef, type ComponentProps, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native'

import { Icon } from '../icons/Icon'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import type { ActivityListProps, TicketDialogProps, TicketKit } from '../shared/Ticket'
import { Ask } from './ask'
import { useSpins } from './Connection'
import { Form } from './form'
import { headerMenu, noHeaderButton } from './header'
import { KeptList } from './kept-list'
import { Menu as SystemMenu } from './menu'
import { useOnShow } from './on-show'
import { Segments } from './segments'
import { Sheet } from './sheet'
import { Glyph, MessageBox, Prose, Question, stylesFor as partsFor, threadPad, type Asking } from './thread-parts'

const none = (): void => {}
type Props<K extends keyof TicketKit> = ComponentProps<TicketKit[K]>

function List({ label, lines, row, onNearStart }: ActivityListProps): ReactNode {
  // Newest first, for the inverted list: it stays at the bottom as lines arrive.
  const newestFirst = useMemo(() => [...lines].reverse(), [lines])
  const drawn = useCallback((index: number) => row(newestFirst.length - 1 - index, false), [row, newestFirst.length])
  return (
    <KeptList {...threadPad} inverted lines={newestFirst} row={drawn} accessibilityLabel={label} testID="ticket-activity"
      onEndReached={onNearStart} onEndReachedThreshold={0.5} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" />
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

const Tabs = (props: Props<'Tabs'>): ReactNode => <Segments {...props} id="ticket-tab" />

/// ⋯ is in the page's header: the header's own menu on iOS, and elsewhere a button there with the system's under it.
function Menu({ label, entries, onSelect }: Props<'Menu'>): ReactNode {
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, undefined>>>()
  const now = useRef({ entries, onSelect })
  now.current = { entries, onSelect }
  // The page hands in new entries with every draw, and the header is asked for again only when they say something else.
  const said = JSON.stringify(entries)
  useLayoutEffect(() => {
    navigation.setOptions(headerMenu({ of: 'ellipsis', title: label, id: 'ticket-more', entries: now.current.entries, onSelect: id => now.current.onSelect(id) }))
    return () => navigation.setOptions(noHeaderButton)
  }, [navigation, label, said])
  return null
}

/// A name is typed in a sheet. What only needs a yes is an alert.
function Dialog({ title, primary, dismiss, busy, disabled, destructive, field, body, failed, onClose, onSubmit }: TicketDialogProps): ReactNode {
  const ask = { id: 'ticket-ask', title, primary, dismiss, busy, disabled, destructive, text: body, failed, onClose, onSubmit }
  return field ? <Sheet open onClose={onClose}><Form {...ask} field={field} /></Sheet> : <Ask {...ask} />
}

/// A menu, as an agent that can't start is one of the choices, and iOS's segments can't be turned off one by one.
function Picker({ label, items, value, disabled, onChange }: Props<'Picker'>): ReactNode {
  const s = stylesFor(useTheme())
  const chosen = items.find(item => item.id === value)?.label ?? ''
  return (
    <View style={s.picker}>
      {/* The button says it itself to a screen reader. */}
      <Text style={s.label} accessibilityElementsHidden importantForAccessibility="no" aria-hidden>{label}</Text>
      <SystemMenu name={`${label}, ${chosen}`} title={label} id="ticket-agent" disabled={disabled} onSelect={onChange} style={s.choice}
        entries={items.map(item => ({ id: item.id, label: item.label, on: item.id === value, disabled: item.unavailable }))}>
        <Text style={s.choiceText}>{chosen}</Text>
        <Icon of="chevrons-up-down" like={s.choiceText} />
      </SystemMenu>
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
  pressed: { backgroundColor: t.bgPressed },
  label: { ...t.type.detail, color: t.textMuted },
  // As wide as its card: what comes after is on a row below, 12 px down with the card's gap.
  picker: { width: '100%', gap: space['2'], marginBottom: space['1'] },
  choice: { alignSelf: 'flex-start', minHeight: t.touch, maxWidth: '100%', paddingHorizontal: space['4'], borderRadius: t.radius.control, flexDirection: 'row', alignItems: 'center', gap: space['2'], backgroundColor: t.fill },
  choiceText: { ...t.type.button, flexShrink: 1, color: t.text },
  button: { minHeight: t.touch, paddingHorizontal: space['4'], paddingVertical: space['2'], borderRadius: t.radius.control, alignItems: 'center', justifyContent: 'center' },
  secondary: { backgroundColor: t.fill },
  primary: { minWidth: 96, backgroundColor: t.accent },
  primaryPressed: { backgroundColor: t.accentPressed },
  primaryText: { color: t.onAccent },
  buttonText: { ...t.type.button, color: t.text },
  off: { opacity: 0.45 },
})
