/// The chat with the workspace's orchestrator (ov-2243, docs/app-navigation.md): a layer over everything, the tabs and
/// their bars included. It is one conversation, made once and in one place in the tree, whichever way it is reached: a
/// fold, a turn, a tab and the work leave its words, the line being read and what is typed as they were.
///
/// It has a head of its own, since no page of the navigator's is over the system's tab bar: whose chat it is, and Work.
/// Over the work there is a grabber too, and a drag down puts it away (slide.ts). On a wide window it is as wide as is
/// comfortable to read, in the middle. Partly folded, it has the part of the display that what is opened has (shell.tsx).

import type { ReactNode } from 'react'
import { Animated, StyleSheet, View } from 'react-native'

import { READING } from '@farcooler/glacier-core/select/layout'
import { notTakenIn } from '@farcooler/glacier-core/select/needs'
import { age } from '../age'
import { Held } from '../faults/Held'
import { originOf } from '../runner/choice'
import { Clear, HEAD } from '../screens/header'
import { KeyOffer } from '../screens/KeyOffer'
import { KitButton } from '../screens/kit-button'
import { NativeOrchestrator } from '../screens/NativeOrchestrator'
import { SpaceSwitch } from '../screens/Spaces'
import { PaneShows } from '../shared/shows'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { testSetup } from '../test-setup'
import type { Slide } from './slide'
import type { Wired } from './stack'
import { note } from './test-log'

/// The way to the work, wherever it is said.
export const WORK = 'Work'

/// The conversation, held; with the offer to renew a key about to end, as the app opens on it.
export function conversationOf({ loaded: { words }, runner, address, connection: { at, source }, workspace, place }: Wired): ReactNode {
  const chat = (
    // Another workspace's is another conversation: made anew, at its newest line.
    <NativeOrchestrator key={workspace} words={words.thread} workspace={workspace} onOpenNeed={place.need}
      onOpenTicket={id => place.link({ kind: 'ticket', id })} onOpenLanding={landing => place.link(landing)} age={age} notTaken={notTakenIn(words.needs)} local={address && (originOf(address) ?? address)} log={source && note ? note : undefined} />
  )
  return (
    <Held screen="Orchestrator" back={{ title: `Go to ${WORK}`, press: place.work }}>
      <KeyOffer phone={runner.phone} older current={at} source={source} onRenew={runner.renewOther}>{testSetup ? <testSetup.Made>{chat}</testSetup.Made> : chat}</KeyOffer>
    </Held>
  )
}

/// Whose list or chat this is, and the menu of the others.
export const spaceOf = ({ loaded: { words }, connection: { source } }: Pick<Wired, 'loaded' | 'connection'>, id: string, edge = 0): ReactNode => (
  <SpaceSwitch source={source} label={words.switchWorkspace} id={id} style={{ marginHorizontal: edge - space['3'] }} />
)

export function Chat({ height, insets, slide, shows, over, title, name, whose, onWork, onAway, children }: {
  height: number
  /// What the system, and a fold, leave at each side.
  insets: Wired['frame']['insets']
  slide: Slide
  shows: boolean
  /// It is over the work, and can be put away.
  over: boolean
  title: string
  /// The layer's own name, to a screen reader.
  name: string
  whose: ReactNode
  onWork(): void
  onAway(): void
  children: ReactNode
}): ReactNode {
  const t = useTheme()
  const head = insets.top + HEAD
  return (
    <Animated.View testID="chat" collapsable={false} accessibilityLabel={name} accessibilityViewIsModal={shows} pointerEvents={shows ? 'auto' : 'none'}
      accessibilityElementsHidden={!shows} importantForAccessibility={shows ? 'auto' : 'no-hide-descendants'} aria-hidden={!shows} onAccessibilityEscape={over ? onAway : undefined}
      // Out of the window's tree and not only out of sight, once it is down: nothing in it is laid out or read aloud.
      style={[StyleSheet.absoluteFill, { backgroundColor: t.bgPanel, transform: [{ translateY: slide.down.interpolate({ inputRange: [0, 1], outputRange: [0, height] }) }] }, !slide.seen && styles.gone]}>
      <View style={[styles.words, { paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: insets.bottom }]}>
        {/* It starts at the window's top, over its own padding: the conversation measures in it how much of itself a keyboard covers (NativeOrchestrator.tsx). */}
        <View testID="chat-column" style={[styles.column, { paddingTop: head }]}><PaneShows.Provider value={shows}><Clear of>{children}</Clear></PaneShows.Provider></View>
      </View>
      <View testID="chat-head" {...slide.away} style={[styles.head, { height: head, paddingTop: insets.top, paddingLeft: insets.left + t.edge, paddingRight: insets.right + t.edge }]}>
        {over && <View testID="chat-grabber" pointerEvents="none" style={[styles.grabber, { top: insets.top + space['1'], left: insets.left, right: insets.right }]}><View style={[styles.bar, { backgroundColor: t.controlEdge }]} /></View>}
        {/* Over the words, however wide the window is. */}
        <View testID="chat-title" style={[styles.titled, { maxWidth: READING - 2 * t.edge }]}>
          <Text style={[t.type.bar, styles.title, { color: t.text }]} numberOfLines={1} accessibilityRole="header">{title}</Text>
          <View style={styles.whose}>{whose}</View>
          <KitButton id="to-work" variant="secondary" label={WORK} onPress={onWork} />
        </View>
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  gone: { display: 'none' },
  words: { flex: 1, alignItems: 'center' },
  column: { flex: 1, width: '100%', maxWidth: READING },
  head: { position: 'absolute', top: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  titled: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: space['3'] },
  title: { flexShrink: 0 },
  whose: { flex: 1, minWidth: 0 },
  grabber: { position: 'absolute', alignItems: 'center' },
  bar: { width: 36, height: 5, borderRadius: 3 },
})
