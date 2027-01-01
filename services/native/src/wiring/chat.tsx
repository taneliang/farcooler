/// The chat with the workspace's orchestrator (ov-2243, docs/app-navigation.md): a layer over everything, the tabs and
/// their bars included. It is one conversation, made once and in one place in the tree, whichever way it is reached: a
/// fold, a turn, a tab and the work leave its words, the line being read and what is typed as they were.
///
/// In a large window it has a column of its own at the right (`beside`, ov-2273, shell.tsx): the same layer, with no
/// grabber and no button to the lists, as both are on show. Its head has Ask there while a ticket is open, as there is no
/// strip, and the button that hides the column; over the lists in such a window the same button brings it back.
///
/// It has a head of its own, since no page of the navigator's is over the system's tab bar: whose chat it is, and the
/// button to its lists (ov-2269). Over them there is a grabber too, and a drag down puts it away (slide.tsx). On a wide
/// window it is as wide as is comfortable to read, in the middle. Partly folded, it has the part of the display that what
/// is opened has (shell.tsx). On a small iPhone, and where large text leaves as little room, the name goes under the title,
/// so that both fit beside the button.

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'

import { READING } from '@farcooler/glacier-core/select/layout'
import { notTakenIn } from '@farcooler/glacier-core/select/needs'
import { age } from '../age'
import { Held } from '../faults/Held'
import { Icon } from '../icons/Icon'
import { FilesOver } from '../mac/hands'
import { originOf } from '../runner/choice'
import { Bar, Behind, Plate } from '../screens/behind'
import { HeadButton } from '../screens/head-button'
import { GROWS } from '../screens/head-button-drawn'
import { useKeyboard } from '../screens/keyboard'
import { Clear, HEAD } from '../screens/header'
import { KeyOffer } from '../screens/KeyOffer'
import { KitButton } from '../screens/kit-button'
import { NativeOrchestrator } from '../screens/NativeOrchestrator'
import { SpaceSwitch } from '../screens/Spaces'
import { PaneShows } from '../shared/shows'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { testSetup } from '../test-setup'
import { Gripped, Slid, type Slide } from './slide'
import type { Wired } from './stack'
import { useCount } from './strip'
import { note } from './test-log'

/// Under this width, shared out by the text size, the title and the name don't fit beside the button. The head is then
/// tall enough for the title and, under it, a name of two lines.
const ONE_LINE = 380
/// Ask and the button that hides the column take more than the button to the lists.
const ONE_LINE_BESIDE = 460
const STACKED = 92
/// How far under the title's baseline a smaller name's is, both centered in the row, by the letters' size: the system
/// font's baseline is this much of its size under its line's middle.
const BASELINE = 0.36
/// With less than this of the window over the keyboard, the head is one row, as tall as what is pressed in it (ov-2255):
/// the conversation needs the rest.
/// Under this width, shared out as above, a name beside the title wraps there, so the title goes and the workspace's name,
/// which switches, stays.
const SHORT = 600
const BOTH = 440

/// The conversation, held; with the offer to renew a key about to end, as the app opens on it.
export function conversationOf({ loaded: { words }, runner, address, connection: { at, source }, workspace, place }: Wired): ReactNode {
  const chat = (
    // Another workspace's is another conversation: made anew, at its newest line.
    <NativeOrchestrator key={workspace} words={words.thread} workspace={workspace} onOpenNeed={place.need}
      onOpenTicket={id => place.link({ kind: 'ticket', id })} onOpenLanding={landing => place.link(landing)} age={age} notTaken={notTakenIn(words.needs)} local={address && (originOf(address) ?? address)} log={source && note ? note : undefined} />
  )
  return (
    <Held screen="Orchestrator" back={{ title: `Go to ${words.screens[place.place]}`, press: () => place.work() }}>
      <KeyOffer phone={runner.phone} older current={at} source={source} onRenew={runner.renewOther}>{testSetup ? <testSetup.Made>{chat}</testSetup.Made> : chat}</KeyOffer>
    </Held>
  )
}

/// Whose list or chat this is, and the menu of the others.
export const spaceOf = ({ loaded: { words }, connection: { source } }: Pick<Wired, 'loaded' | 'connection'>, id: string, edge = 0): ReactNode => (
  <SpaceSwitch source={source} label={words.switchWorkspace} id={id} style={{ marginHorizontal: edge - space['3'] }} />
)

export function Chat({ width, height, insets, slide, shows, over, beside, onTouch, onBeside, onAsk, title, name, whose, named, words, workspace, place, onWork, onAway, children }: {
  /// Its own: the window's, or its column's.
  width: number
  height: number
  /// What the system, and a fold, leave at each side.
  insets: Wired['frame']['insets']
  slide: Slide
  shows: boolean
  /// It is over the work, and can be put away.
  over: boolean
  /// It has a column of its own, at the window's right.
  beside: boolean
  /// Told of each touch that starts on it, where the work is beside it.
  onTouch?(): boolean
  /// Hides that column, or shows it. Undefined where there is no room for it.
  onBeside?(): void
  /// Ask about the ticket open beside it. Undefined with none.
  onAsk?(): void
  title: string
  /// The layer's own name, to a screen reader.
  name: string
  whose: ReactNode
  /// `whose` has a name to show.
  named: boolean
  words: Wired['loaded']['words']
  workspace: string
  /// The list last open.
  place: Wired['place']['place']
  onWork(needing: boolean): void
  onAway(): void
  children: ReactNode
}): ReactNode {
  const t = useTheme()
  const { height: windowHeight, fontScale } = useWindowDimensions()
  const keyboard = useKeyboard()
  const compact = keyboard > 0 && windowHeight - keyboard < SHORT
  const room = (width - insets.left - insets.right) / Math.min(fontScale, GROWS)
  const stacked = (beside ? named && room < ONE_LINE_BESIDE : room < ONE_LINE) && !compact
  const titled = !(compact && named && room < BOTH)
  const head = insets.top + (stacked ? Math.max(HEAD, STACKED) : compact ? Math.min(HEAD, t.touch) : HEAD)
  const [thread, setThread] = useState(0)
  const shown = useCallback(() => setThread(n => n + 1), [])
  const behind = useMemo((): Behind => ({ over: head, under: insets.bottom, status: insets.top, slim: compact, thread, shown }), [head, insets.top, insets.bottom, compact, thread, shown])
  const needing = useCount(workspace)
  const by = Math.min(fontScale, GROWS)
  // Side by side, the name sits on the title's baseline. One over the other, the title is level with the button.
  const lowered = { top: (t.type.bar.fontSize - t.type.detail.fontSize) * BASELINE * by }
  const raised = { paddingTop: Math.max(0, (t.touch - t.type.bar.lineHeight * by) / 2) }
  return (
    <Slid slide={slide} height={height} beside={beside ? width : null} testID="chat" accessibilityLabel={name} accessibilityViewIsModal={shows && !beside} onStartShouldSetResponderCapture={onTouch} pointerEvents={shows ? 'auto' : 'none'}
      accessibilityElementsHidden={!shows} importantForAccessibility={shows ? 'auto' : 'no-hide-descendants'} aria-hidden={!shows} onAccessibilityEscape={over ? onAway : undefined}
      style={[{ backgroundColor: t.bgPanel }, beside && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: t.border }]}>
      {/* As wide as the window, past the conversation's own column: a file dropped beside it is meant for it too (ov-2323). */}
      <FilesOver style={styles.takes}><View style={[styles.words, { paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: insets.bottom }]}>
        {/* It starts at the window's top, over its own padding: the conversation measures in it how much of itself a keyboard covers (NativeOrchestrator.tsx). */}
        <View testID="chat-column" style={[styles.column, { paddingTop: head }]}><PaneShows.Provider value={shows}><Behind.Provider value={behind}><Clear of>{children}</Clear></Behind.Provider></PaneShows.Provider></View>
      </View></FilesOver>
      <Gripped grip={slide.away} testID="chat-head" style={[styles.head, { height: head }]}>
        <Behind.Provider value={behind}><Bar end="top" style={[styles.bared, stacked && styles.low, { paddingTop: insets.top, paddingLeft: insets.left + t.edge, paddingRight: insets.right + t.edge }]}>
        {over && <View testID="chat-grabber" pointerEvents="none" style={[styles.grabber, { top: insets.top + space['1'], left: insets.left, right: insets.right }]}><View style={[styles.bar, { backgroundColor: t.controlEdge }]} /></View>}
        {/* Over the words, however wide the window is. */}
        <View testID="chat-title" style={[styles.titled, stacked && styles.tops, { maxWidth: READING - 2 * t.edge }]}>
          {/* Each on a fill of its own, as the conversation's words pass behind. */}
          <View style={styles.whom}><Plate testID="chat-whom" style={[styles.plate, { minHeight: t.touch }, stacked ? raised : styles.inLine]}>
            {titled && <Text style={[t.type.bar, styles.title, !stacked && named && styles.beside, { color: t.text }]} numberOfLines={1} maxFontSizeMultiplier={GROWS} accessibilityRole="header">{title}</Text>}
            <View style={!stacked && [styles.whose, titled && lowered]}>{whose}</View>
          </Plate></View>
          {onAsk && <Plate testID="chat-ask"><KitButton id="beside-ask" variant="ghost" grows={GROWS} label="Ask" name={`Ask ${title} about this ticket`} onPress={onAsk} /></Plate>}
          {onBeside && <Plate testID="chat-beside" style={styles.round}>
            <Pressable testID={beside ? 'hide-beside' : 'show-beside'} onPress={onBeside} accessibilityRole="button" accessibilityLabel={beside ? 'Hide the chat\'s column' : 'Keep the chat beside the lists'} android_ripple={t.ripple ? { color: t.ripple, borderless: true } : undefined}
              style={({ pressed }) => [styles.side, { height: t.touch, width: t.touch }, pressed && !t.ripple && { opacity: 0.6 }]}><Icon of="panel-right" like={{ ...t.type.button, color: t.text }} maxFontSizeMultiplier={GROWS} /></Pressable>
          </Plate>}
          {!beside && <HeadButton needing={needing} place={place} words={words} onPress={() => onWork(needing > 0)} />}
        </View>
        </Bar></Behind.Provider>
      </Gripped>
    </Slid>
  )
}

const styles = StyleSheet.create({
  takes: { flex: 1 },
  words: { flex: 1, alignItems: 'center' },
  column: { flex: 1, width: '100%', maxWidth: READING },
  head: { position: 'absolute', top: 0, left: 0, right: 0 },
  bared: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  // Stacked, the plate is nearly as tall as the head: it sits at the foot, clear of the grabber.
  low: { justifyContent: 'flex-end', paddingBottom: space['0'] },
  titled: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: space['3'] },
  tops: { alignItems: 'flex-start' },
  whom: { flex: 1, minWidth: 0 },
  // As wide as what it says. The workspace's name has room of its own at each side.
  plate: { alignSelf: 'flex-start', maxWidth: '100%', justifyContent: 'center' },
  inLine: { flexDirection: 'row', justifyContent: 'flex-start', alignItems: 'center' },
  title: { flexShrink: 0, maxWidth: '100%', paddingHorizontal: space['3'] },
  beside: { paddingRight: 0 },
  whose: { flexShrink: 1, minWidth: 0 },
  round: { borderRadius: 999 },
  side: { alignItems: 'center', justifyContent: 'center' },
  grabber: { position: 'absolute', alignItems: 'center' },
  bar: { width: 36, height: 5, borderRadius: 3 },
})
