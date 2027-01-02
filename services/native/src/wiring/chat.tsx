/// The chat with the workspace's orchestrator (ov-2243, docs/app-navigation.md): a layer over everything, the tabs and
/// their bars included. It is one conversation, made once and in one place in the tree, whichever way it is reached: a
/// fold, a turn, a tab and the work leave its words, the line being read and what is typed as they were.
///
/// It has a head of its own, since no page of the navigator's is over the system's tab bar: whose chat it is, by the
/// workspace's name, and the button to its lists (ov-2269). Before those is the way to the others (ov-2246): back to
/// Workspaces, or beside it the button that gives the chat the whole display (the system's own, on a Mac and iPhone Duo: split-front.tsx). Over the lists there is a grabber too,
/// and a drag down puts the chat away (slide.tsx). Which ways out there are is the model's to say, and the head can't be drawn
/// without them (ways.ts, ov-2366). In large text a narrow head has a line under its buttons for the name,
/// which was cut between them to a few letters. On a wide window it is as wide as is comfortable to read, in the middle.
///
/// In a large window it has a column of its own at the right (`aside`, ov-2273, front.tsx): the same conversation, with no
/// grabber and no button to the lists, as both are on show. Its head has what the strip has elsewhere, as there is none: the
/// menu of the workspaces, and Ask while a ticket is open. It has the button that hides the column too; over the lists in such a window the same button brings it back.

import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'

import { elsewhere } from '@farcooler/glacier-core/select/chats'
import { READING } from '@farcooler/glacier-core/select/layout'
import { notTakenIn } from '@farcooler/glacier-core/select/needs'
import { age } from '../age'
import { Held } from '../faults/Held'
import { FilesOver } from '../mac/hands'
import { originOf } from '../runner/choice'
import { Bar, Behind, Plate } from '../screens/behind'
import { MarkAt, SaidBeside } from '../screens/Connection'
import { HeadButton } from '../screens/head-button'
import { GROWS, HeadMark } from '../screens/head-button-drawn'
import { useKeyboard } from '../screens/keyboard'
import { Clear, HEAD } from '../screens/header'
import { KeyOffer } from '../screens/KeyOffer'
import { KitButton } from '../screens/kit-button'
import { NativeOrchestrator } from '../screens/NativeOrchestrator'
import { ReadingMark } from '../screens/reading-mark'
import { SpotHere } from '../screens/spots'
import { PaneShows } from '../shared/shows'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { testSetup } from '../test-setup'
import type { Part } from './front'
import { Gripped, type Slide } from './slide'
import type { Wired } from './stack'
import { useCount } from './strip'
import { note } from './test-log'
import { hasChat, isAside, outOf, type ChatScreen, type Out } from './ways'

/// With less than this of the window over the keyboard, the head is one row, as tall as what is pressed in it (ov-2255):
/// the conversation needs the rest.
const SHORT = 600
/// A head this wide has room for the name between its buttons, in the largest text too.
const ROOMY = 480

/// The conversation, held; with the offer to renew a key about to end, as the app opens on it.
export function conversationOf({ loaded: { words }, runner, address, connection: { at, source }, workspace, place }: Wired): ReactNode {
  const chat = (
    // Another workspace's is another conversation: made anew, where it was left, from what the store has of it.
    <NativeOrchestrator key={workspace} words={words.thread} workspace={workspace} onOpenNeed={place.need}
      onOpenTicket={id => place.link({ kind: 'ticket', id })} onOpenLanding={landing => place.link(landing)} age={age} notTaken={notTakenIn(words.needs)} local={address && (originOf(address) ?? address)} log={source && note ? note : undefined} />
  )
  return (
    <Held screen="Orchestrator" back={{ title: `Go to ${words.screens[place.place]}`, press: () => place.work() }}>
      <KeyOffer phone={runner.phone} older current={at} source={source} onRenew={runner.renewOther}>{<Kept key={workspace} spot={place.spot} workspace={workspace}>{testSetup ? <testSetup.Made>{chat}</testSetup.Made> : chat}</Kept>}</KeyOffer>
    </Held>
  )
}

/// The conversation's own place, kept as it is scrolled.
function Kept({ spot, workspace, children }: { spot: Wired['place']['spot']; workspace: string; children: ReactNode }): ReactNode {
  return <SpotHere.Provider value={useMemo(() => spot(workspace, 'chat'), [spot, workspace])}>{children}</SpotHere.Provider>
}

/// `insets` and `width` are its part of the window's (front.tsx).
export function Chat({ app, slide, part: { insets, width, hides }, onBeside, onAsk, children }: {
  app: Wired
  slide: Slide
  part: Part
  /// Hides its own column, or shows it. Undefined where there is no room for it.
  onBeside?(): void
  /// Ask about the ticket open beside it. Undefined with none.
  onAsk?(): void
  children: ReactNode
}): ReactNode {
  const t = useTheme()
  const { place, workspace, spaces: { rows }, loaded: { words } } = app, aside = isAside(place.screen)
  // Put away, its head stays as it was until it is out of sight.
  const last = useRef<ChatScreen>('over')
  if (hasChat(place.screen)) last.current = place.screen
  const on = last.current
  const { height: windowHeight, fontScale } = useWindowDimensions()
  const keyboard = useKeyboard()
  const compact = keyboard > 0 && windowHeight - keyboard < SHORT
  const across = Math.min(width, READING) - 2 * t.edge
  // The name has a line of its own, or two, as tall as it says it is.
  const own = fontScale >= GROWS && across < ROOMY && !compact
  const [tall, setTall] = useState(0)
  const head = insets.top + (compact ? Math.min(HEAD, t.touch) : HEAD) + (own ? space['2'] + Math.max(t.touch, tall) : 0)
  const [thread, setThread] = useState(0)
  const shown = useCallback(() => setThread(n => n + 1), [])
  const behind = useMemo((): Behind => ({ over: head, under: insets.bottom, status: insets.top, slim: compact, thread, shown }), [head, insets.top, insets.bottom, compact, thread, shown])
  // What is on show is being read again (Connection.tsx): said by the name, as a page's header does.
  const [reading, setReading] = useState(false)
  const needing = useCount(workspace)
  const row = rows.find(each => each.id === workspace), name = row?.name ?? words.orchestrator
  // Two lines that fit in one row of the head, where a second says which of two it is.
  const two = !!row?.detail && !compact && fontScale <= 1.15
  // On a fill of its own, as the conversation's words pass behind.
  const whom = (
    <View style={own ? undefined : styles.whom} onLayout={own ? e => setTall(e.nativeEvent.layout.height) : undefined}><Plate testID="chat-whom" style={[styles.plate, { minHeight: t.touch }, reading && styles.marked]}>
      <Text style={[t.type.bar, styles.title, fontScale >= GROWS && !own && styles.near, { color: t.text }]} numberOfLines={own ? 2 : 1} maxFontSizeMultiplier={GROWS} accessibilityRole="header" accessibilityLabel={row?.detail ? `${name}, ${row.detail}` : undefined}>{name}{row?.detail && !two ? ` · ${row.detail}` : ''}</Text>
      {two && <Text style={[t.type.meta, styles.title, { color: t.textMuted }]} numberOfLines={1} maxFontSizeMultiplier={GROWS}>{row.detail}</Text>}
      {reading && <View style={styles.mark}><ReadingMark /></View>}
    </Plate></View>
  )
  return (
    <>
      {/* As wide as the window, past the conversation's own column: a file dropped beside it is meant for it too (ov-2323). */}
      <FilesOver style={styles.takes}><View style={[styles.words, { paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: insets.bottom }]}>
        {/* A lost connection is the list's to say where that is beside it (columns.tsx).
            It starts at the window's top, over its own padding: the conversation measures in it how much of itself a keyboard covers (NativeOrchestrator.tsx). */}
        <View testID="chat-column" style={[styles.column, { paddingTop: head }]}><PaneShows.Provider value={place.talks}><Behind.Provider value={behind}><Clear of><SaidBeside.Provider value={place.screen === 'beside'}><MarkAt.Provider value={setReading}>{children}</MarkAt.Provider></SaidBeside.Provider></Clear></Behind.Provider></PaneShows.Provider></View>
      </View></FilesOver>
      <Gripped grip={slide.away} testID="chat-head" style={[styles.head, { height: head }]}>
        <Behind.Provider value={behind}><Bar end="top" style={[styles.bared, { paddingTop: insets.top, paddingLeft: insets.left + t.edge, paddingRight: insets.right + t.edge }]}>
        {on === 'over' && <View testID="chat-grabber" pointerEvents="none" style={[styles.grabber, { top: insets.top + space['1'], left: insets.left, right: insets.right }]}><View style={[styles.bar, { backgroundColor: t.controlEdge }]} /></View>}
        {/* Over the words, however wide the window is. */}
        <View testID="chat-title" style={[styles.titled, { maxWidth: across }]}><Buttons
          workspaces={outOf(on, 'workspaces', {
            arrow: () => <HeadMark id="to-workspaces" icon="arrow-left" count={elsewhere(rows, workspace)} label={said(words.chats.back, rows, workspace, words.chats)} onPress={place.toWorkspaces} />,
            switch: () => <HeadMark id="chat-spaces" icon="chevrons-up-down" count={elsewhere(rows, workspace)} label={said(words.switchWorkspace, rows, workspace, words.chats)} onPress={place.hold} />,
          })}
          lists={outOf(on, 'lists', { button: () => <HeadButton needing={needing} place={place.place} words={words} onPress={() => place.work(needing > 0)} /> })}>
          {on === 'both' && !hides && <HeadMark id="chat-full" icon="maximize" label={words.chats.full} onPress={place.full} />}
          {own ? <View style={styles.whom} /> : whom}
          {onAsk && <Plate testID="chat-ask"><KitButton id="beside-ask" variant="ghost" grows={GROWS} label="Ask" name={`Ask ${words.orchestrator} about this ticket`} onPress={onAsk} /></Plate>}
          {onBeside && <HeadMark id={aside ? 'hide-beside' : 'show-beside'} icon="panel-right" label={aside ? 'Hide the chat\'s column' : 'Keep the chat beside the lists'} onPress={onBeside} />}
        </Buttons>{own && whom}</View>
        </Bar></Behind.Provider>
      </Gripped>
    </>
  )
}

/// The head's buttons: the way to Workspaces first and the one to the lists last, which no head is without.
function Buttons({ workspaces, lists, children }: { workspaces: Out<'workspaces'>; lists: Out<'lists'>; children: ReactNode }): ReactNode {
  return <View style={styles.buttons}>{workspaces.drawn}{children}{lists.drawn}</View>
}
/// What a button to the others says: what it does, and how many things need the person there. A count, and no list, crosses them.
const said = (does: string, rows: Wired['spaces']['rows'], here: string, { elsewhere: { one, many } }: Wired['loaded']['words']['chats']): string => {
  const count = elsewhere(rows, here)
  return [does, count && (count === 1 ? one : many.replace('{n}', String(count)))].filter(Boolean).join(', ')
}

const styles = StyleSheet.create({
  takes: { flex: 1 },
  words: { flex: 1, alignItems: 'center' },
  column: { flex: 1, width: '100%', maxWidth: READING },
  head: { position: 'absolute', top: 0, left: 0, right: 0 },
  bared: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  titled: { width: '100%', gap: space['2'] },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: space['2'] },
  whom: { flex: 1, minWidth: 0 },
  // As wide as what it says.
  plate: { alignSelf: 'flex-start', maxWidth: '100%', justifyContent: 'center' },
  title: { maxWidth: '100%', paddingHorizontal: space['4'] },
  // The mark has room of its own at the plate's end, which is as tall as it was.
  marked: { paddingRight: space['6'] },
  mark: { position: 'absolute', top: 0, bottom: 0, right: space['3'], justifyContent: 'center' },
  // Between the buttons in large text, it has as much room as there is.
  near: { paddingHorizontal: space['3'] },
  grabber: { position: 'absolute', alignItems: 'center' },
  bar: { width: 36, height: 5, borderRadius: 3 },
})
