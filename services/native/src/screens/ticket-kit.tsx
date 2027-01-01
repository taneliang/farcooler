/// A ticket's page in the app (ov-2072): what Android and iOS draw their own
/// way for the shared screen (shared/Ticket.tsx). The Activity is an inverted
/// list, as the orchestrator pane's thread is, and a reply, a question's
/// card and the message box are the pane's own (thread-parts.tsx). The tabs
/// are the system's segments, ⋯ is a menu in the page's header, Rename is a
/// sheet and Close an alert (ov-2109). The buttons, state marks, spinner and
/// empty places are the ones Needs you and the Board have (ov-2093).

import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, type ComponentProps, type ComponentRef, type ReactNode } from 'react'
import { ScrollView, StyleSheet, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import { DELIVERED } from '../drafts/words'
import { Icon } from '../icons/Icon'
import { useLarge } from '../shared/large'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import type { ActivityListProps, TicketDialogProps, TicketKit } from '../shared/Ticket'
import { Ask } from './ask'
import { Edge, Faded, fadeOf } from './faded'
import { Form } from './form'
import { headerMenu, noHeaderButton, useHeader } from './header'
import { Follows, Spare, Uncovered } from './follows'
import { useKeyboard } from './keyboard'
import { KeptList, type KeptListHandle } from './kept-list'
import { KitButton } from './kit-button'
import { useLeftScroll } from './left-at'
import { Menu as SystemMenu } from './menu'
import { EmptyMark, LineGlyph, Loading } from './needs-kit'
import { OutgoingBubble, State, useNewest } from './outgoing'
import { Segments } from './segments'
import { Sheet } from './sheet'
import { MessageBox, Question, QuietLine, RowBody, Words, stylesFor as partsFor, type Asking } from './thread-parts'
import { ViewerHost } from './viewer'

const none = (): void => {}
/// Half of that, or more, is the conversation's.
const fadeUnder = (room: number): ReactNode => <Edge at="top" tall={fadeOf(room / 2)} />
/// The tabs and the question are over the conversation, which goes up under them with the keyboard.
const Together = ({ children }: { children: ReactNode }): ReactNode => <Follows over={fadeUnder}>{children}</Follows>
/// Over the list, which has no lines then and is still there to be pulled.
const Clear = ({ children }: { children: ReactNode }): ReactNode => <Uncovered style={marks.clear}>{children}</Uncovered>

type Props<K extends keyof TicketKit> = ComponentProps<Required<TicketKit>[K]>

/// How far the Activity or the Brief has been scrolled from where it rests, for the page's title (large-title.ts).
export const Scrolled = createContext<(y: number) => void>(none)
const useScrolled = (): ((event: NativeSyntheticEvent<NativeScrollEvent>) => void) => {
  const say = useContext(Scrolled)
  return useCallback(event => say(event.nativeEvent.contentOffset.y), [say])
}

function List({ label, lines, row, onNearStart }: ActivityListProps): ReactNode {
  const scrolled = useScrolled()
  // Newest first, for the inverted list: it stays at the bottom as lines arrive.
  const newestFirst = useMemo(() => [...lines].reverse(), [lines])
  const list = useRef<KeptListHandle>(null)
  useNewest(list, newestFirst)
  const drawn = useCallback((index: number) => row(newestFirst.length - 1 - index, false), [row, newestFirst.length])
  return (
    <Faded>{pad => <ViewerHost>
      <KeptList ref={list} {...pad} inverted fromStart onScroll={scrolled} lines={newestFirst} row={drawn} accessibilityLabel={label} testID="ticket-activity"
        onEndReached={onNearStart} onEndReachedThreshold={0.5} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" />
    </ViewerHost>}</Faded>
  )
}

const Body = ({ row, terminal, words }: Props<'Body'>): ReactNode => <RowBody row={row} terminal={terminal} words={words} styles={partsFor(useTheme())} />

function Quiet({ rows, open, onToggle, terminal, words }: Props<'Quiet'>): ReactNode {
  const theme = useTheme()
  return <QuietLine rows={rows} open={open} onToggle={onToggle} terminal={terminal} words={words} styles={partsFor(theme)} theme={theme} />
}

function Asked({ id, asks }: Props<'Question'>): ReactNode {
  const theme = useTheme()
  const shared = useMemo<Asking | null>(() => asks.words ? { ...asks, words: asks.words, styles: partsFor(theme), theme, onOpenNeeds: none } : null, [asks, theme])
  return shared && <Question id={id} shared={shared} />
}

function Composer({ compose, label, sendLabel, files, attach }: Props<'Composer'>): ReactNode {
  const theme = useTheme()
  return <MessageBox compose={compose} label={label} sendLabel={sendLabel} files={files} attach={attach} testID="ticket" styles={partsFor(theme)} />
}

function Outgoing(props: Props<'Outgoing'>): ReactNode {
  const { turn, turnText } = partsFor(useTheme())
  return <OutgoingBubble {...props} bubble={turn} said={turnText} />
}

const Tabs = (props: Props<'Tabs'>): ReactNode => <Segments {...props} id="ticket-tab" />

/// ⋯ is in the page's header: the header's own menu on iOS, and elsewhere a button there with the system's under it.
function Menu({ label, entries, onSelect }: Props<'Menu'>): ReactNode {
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, undefined>>>()
  const now = useRef({ entries, onSelect })
  now.current = { entries, onSelect }
  // The page hands in new entries with every draw, and the header is asked for again only when they say something else.
  const said = JSON.stringify(entries)
  useHeader(useMemo(() => headerMenu({ of: 'ellipsis', title: label, id: 'ticket-more', entries: now.current.entries, onSelect: id => now.current.onSelect(id) }), [label, said]))
  useLayoutEffect(() => () => navigation.setOptions(noHeaderButton), [navigation])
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

const Button = ({ label, name, primary, ghost, large, disabled, loading, onPress }: Props<'Button'>): ReactNode => (
  <KitButton label={label} name={name} variant={primary ? 'primary' : ghost ? 'ghost' : 'secondary'} answer={large ? 'whole' : undefined} disabled={disabled} busy={loading} onPress={onPress} />
)

function Mark({ of, like, over }: Props<'Icon'>): ReactNode {
  return <View style={marks.column}><Icon of={of} like={like} over={over} /></View>
}

/// In large text what is over the tabs has a third of the page, and scrolls in it.
function Over({ children }: Props<'Over'>): ReactNode {
  const { height } = useWindowDimensions()
  return useLarge() ? <ScrollView style={[marks.over, { maxHeight: Math.round(height * 0.3) }]} testID="ticket-over">{children}</ScrollView> : children
}

/// The state line and the tabs, which are out of sight while the message is typed on a phone on its side (ov-2338). Under the
/// header they are up to 124 tall, and the keyboard leaves about 110 to 150 there: the message box is moved up with the keyboard and cut
/// off where its page starts, so nothing of it showed. Upright there is room for both, and they stay.
///
/// Cut off and not taken away: the menu in the header is theirs, and the tabs are drawn by how wide they are.
function Head({ yields, children }: Props<'Head'>): ReactNode {
  const { width, height } = useWindowDimensions(), keyboard = useKeyboard()
  const gone = yields && keyboard > 0 && width > height && height - keyboard < BOTH
  return <View testID="ticket-head" collapsable={false} style={gone && marks.gone} accessibilityElementsHidden={gone} importantForAccessibility={gone ? 'no-hide-descendants' : 'auto'} aria-hidden={gone}>{children}</View>
}
/// What a window has over its keyboard for the header (54), these (124), a message of two lines (84) and a line of the Activity (44).
const BOTH = 306

export const ticketKit: TicketKit = {
  List, Body, Words, Quiet, Question: Asked, Composer, Outgoing, Delivered: () => <State said={DELIVERED} />, Follows: Together, Clear, Spare, Tabs, Menu, Dialog, Picker, Button, Glyph: LineGlyph, Icon: Mark, Loading, EmptyMark, Over, Head,
  // The navigator draws Back.
  Back: () => null,
  Scroll: Brief,
}

function Brief({ label, children }: Props<'Scroll'>): ReactNode {
  const page = useRef<ComponentRef<typeof ScrollView>>(null), scrolled = useScrolled()
  const left = useLeftScroll('ticket-brief', page)
  return <ScrollView ref={page} {...left} accessibilityLabel={label} contentContainerStyle={marks.page} testID="ticket-brief" onScroll={event => { left.onScroll(event); scrolled(event) }} scrollEventThrottle={16}>{children}</ScrollView>
}

const marks = StyleSheet.create({
  /// As wide as a glyph's box, so the words after either line up; a larger icon stands out of it evenly.
  column: { width: 16, alignItems: 'center' },
  over: { flexGrow: 0, flexShrink: 0 },
  gone: { height: 0, overflow: 'hidden' },
  page: { paddingBottom: space['6'] },
  clear: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1, pointerEvents: 'none' },
})

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  label: { ...t.type.detail, color: t.textMuted },
  // As wide as its card: what comes after is on a row below, 12 px down with the card's gap.
  picker: { width: '100%', gap: space['2'], marginBottom: space['1'] },
  choice: { alignSelf: 'flex-start', minHeight: t.touch, maxWidth: '100%', paddingHorizontal: space['4'], borderRadius: t.radius.control, flexDirection: 'row', alignItems: 'center', gap: space['2'], backgroundColor: t.button },
  choiceText: { ...t.type.button, flexShrink: 1, color: t.text },
})
