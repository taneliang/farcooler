/// The strip in Work (ov-2243): one line of what the orchestrator does or last said. A tap or a drag up opens the chat over
/// the work, and Ask does with the ticket on show. A swipe sideways shows the next workspace's lists, or the one before's, and
/// a long press lists them all (ov-2246): TalkBack and VoiceOver have the three as the strip's actions.
///
/// From iOS 26 it is the system's own bar accessory, over the tab bar and in it as that shrinks (tabs.tsx). That is as wide as
/// the window, so where the system has two columns it is a piece of the same glass over the list's foot, and the list's alone
/// (ov-2285), or over the foot of what is opened while the list is hidden (columns.tsx). Elsewhere, and in an iPad's two
/// columns, it is ours, at the foot of the list, over the system's bar. On both systems that bar is
/// drawn over the page, so the strip must leave it its room: without, an Android phone had it behind the bar and its Home
/// button (ov-2327).

import { useMemo, useContext, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { Animated, PanResponder, Platform, Pressable, StyleSheet, View, type GestureResponderEvent, type GestureResponderHandlers } from 'react-native'
import { SafeAreaView } from 'react-native-screens/experimental'

import { seatOf } from '@farcooler/glacier-core/select/agents'
import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { needCountIn } from '@farcooler/glacier-core/select/needs'
import { orchestratorTerminal } from '@farcooler/glacier-core/select/thread'
import { Icon } from '../icons/Icon'
import { stripLine } from '../pane'
import { ColumnSides } from '../screens/column'
import { Edge } from '../screens/faded'
import { Glass } from '../screens/glass'
import { useStill } from '../screens/motion'
import { KitButton } from '../screens/kit-button'
import { SPLIT } from '../screens/split'
import { Hand } from '../shared/hand'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { Gripped, Lift } from './slide'
import type { Wired } from './stack'
import { STRIP, STRIP_ROOM } from './strip-room'
import { stripHeld } from './strip-held'

/// The system draws it.
export const ACCESSORY = Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) >= 26

/// Who draws it: the system's tab bar (tabs.tsx), or ours over the foot of a column of the system's split view, or under the list
/// (shell.tsx). Wherever it is, it is a way to the chat, and through that to Workspaces (ov-2366), so one of them always does.
export const stripBy = (columns: boolean): 'system' | 'glass' | 'card' => columns && SPLIT ? 'glass' : ACCESSORY && !columns ? 'system' : 'card'

/// How many things wait on the person in a workspace: the badge on Needs you.
export const useCount = (workspace: string): number => useSelector(useMemo(() => needCountIn(workspace), [workspace]))

export type StripProps = Pick<Wired, 'loaded' | 'workspace' | 'place' | 'spaces'>

/// `small` is its place in a bar that has shrunk: the line alone.
export function Strip({ loaded: { words }, workspace, place: { toChat, ask, hold, next }, spaces: { rows }, small = false, card }: StripProps & { small?: boolean; /** Ours, where it is in one. */ card?: RefObject<ComponentRef<typeof View> | null> }): ReactNode {
  const t = useTheme()
  const lift = useContext(Lift)
  const many = rows.length > 1, { x, touches } = useSideways(many, next)
  const line = useRef<ComponentRef<typeof View>>(null)
  const held = (at?: GestureResponderEvent): void => {
    stripHeld.view = card?.current ?? line.current
    stripHeld.card = !!card
    stripHeld.finger = at ? { x: at.nativeEvent.pageX, y: at.nativeEvent.pageY } : null
    hold()
  }
  const said = useSelector(useMemo(() => {
    const seat = seatOf(workspace), line = stripLine()
    return state => seat(state)?.line ?? line(state, orchestratorTerminal(state, workspace))
  }, [workspace])) ?? words.thread.composer
  return (
    <Gripped grip={lift} testID="strip" style={styles.strip}>
      <Animated.View {...touches} style={[styles.sways, { transform: [{ translateX: x }] }]}>
      <Pressable ref={line} testID="strip-chat" onPress={toChat} onLongPress={many ? held : undefined} accessibilityActions={many ? SIDEWAYS : undefined}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => actionName === 'all' ? held() : next(actionName === 'next' ? 1 : -1)} accessibilityRole="button" accessibilityLabel={`${words.orchestrator}: ${said}`} android_ripple={t.ripple ? { color: t.ripple } : undefined}
        style={({ pressed }) => [styles.line, { minHeight: t.touch }, pressed && !t.ripple && { opacity: 0.6 }]}>
        <Icon of="message-square" like={{ fontSize: 18, color: t.accentText }} maxFontSizeMultiplier={1.3} />
        <Text testID="strip-line" style={[t.type.detail, styles.said, { color: t.text }]} numberOfLines={1} maxFontSizeMultiplier={1.3}>{said}</Text>
        <Hand what={{}} open={toChat} />
      </Pressable>
      </Animated.View>
      {!small && <KitButton id="strip-ask" variant="ghost" label="Ask" name={`Ask ${words.orchestrator}`} onPress={ask} />}
    </Gripped>
  )
}

const SIDEWAYS = [{ name: 'next', label: 'Next workspace' }, { name: 'previous', label: 'Previous workspace' }, { name: 'all', label: 'All workspaces' }]
/// How far a finger goes before it is a swipe, how far or how fast (px a millisecond) one goes to the next, and how much of
/// the way the line goes with it.
const SLOP = 8, FAR = 56, FAST = 0.4, WITH = 0.5
/// Still for this long before it is lifted, it isn't a flick (slide.tsx).
const HELD_MS = 60

/// The line goes with the finger, and where that goes on the next workspace's comes in its place. The chat's own drag, up, is
/// the strip's (slide.tsx), and each leaves the other's alone.
function useSideways(on: boolean, next: (step: 1 | -1) => void): { x: Animated.Value; touches: GestureResponderHandlers } {
  const [x] = useState(() => new Animated.Value(0))
  const still = useStill()
  const now = useRef({ on, next, still }), last = useRef(0)
  now.current = { on, next, still }
  const touches = useMemo(() => {
    const rest = (): void => {
      if (now.current.still) return x.setValue(0)
      Animated.spring(x, { toValue: 0, stiffness: 420, damping: 42, mass: 1, overshootClamping: true, useNativeDriver: Platform.OS !== 'web' }).start()
    }
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => now.current.on && Math.abs(dx) > SLOP && Math.abs(dx) > 2 * Math.abs(dy),
      onPanResponderGrant: () => x.stopAnimation(),
      onPanResponderMove: (_, { dx }) => { last.current = Date.now(); x.setValue(dx * WITH) },
      onPanResponderRelease: (_, { dx, vx }) => {
        const way = Math.sign(dx)
        if (Math.abs(dx) > FAR || (Date.now() - last.current < HELD_MS && vx * way > FAST)) { x.setValue(0); now.current.next(way < 0 ? 1 : -1) }
        else rest()
      },
      onPanResponderTerminate: rest,
      onPanResponderTerminationRequest: () => false,
    }).panHandlers
  }, [x])
  return { x, touches }
}

/// Ours: a card under the list, clear of the system's tab bar, which is over the page. Before iOS 26 it is clear of the window's
/// sides that its column reaches too. Android's page has left those already (shell.tsx), and its foot where the bar is hidden
/// and ours is at the side: there only the bar itself counts (`interface`), which is as tall as what the system has under it.
export function DrawnStrip(props: StripProps): ReactNode {
  const t = useTheme(), sides = useContext(ColumnSides), card = useRef<ComponentRef<typeof View>>(null)
  const strip = <View ref={card} testID="strip-card" collapsable={false} style={[styles.card, { marginHorizontal: t.edge, backgroundColor: t.bgCard, borderColor: t.border }, sides && styles.most]}><Strip {...props} card={card} /></View>
  if (Platform.OS === 'web') return strip
  return Platform.OS === 'ios' ? <SafeAreaView edges={{ bottom: true, left: !sides || sides.left, right: !sides || sides.right }} style={styles.own}>{strip}</SafeAreaView>
    : <SafeAreaView edges={FOOT} insetType="interface" style={styles.own}>{strip}</SafeAreaView>
}

const FOOT = { bottom: true }

/// Over the foot of a column of the system's split view, whose rows end clear of it (columns.tsx, STRIP_ROOM). `bottom` is
/// what the system's bars and edge take under it, from the tab: what is under the list says its own room by now.
///
/// No row shows through it, round its ends or under it: behind it is the page's own color, to the column's foot, and the rows fade out over that.
export function ListStrip({ bottom, ...props }: StripProps & { bottom: number }): ReactNode {
  const { edge, bgPanel } = useTheme()
  return (
    <View style={[styles.foot, { height: bottom + STRIP_ROOM }]} pointerEvents="box-none">
      <View style={styles.fade} pointerEvents="none"><Edge at="bottom" tall={STRIP.gap} /></View>
      {/* It takes the touches too: a row that is out of sight isn't opened by one. */}
      <View testID="strip-ground" style={[styles.ground, { backgroundColor: bgPanel }]} collapsable={false} />
      <SafeAreaView edges={SIDES} style={[styles.over, { bottom: bottom + STRIP.gap }]} pointerEvents="box-none">
        <Glass testID="list-strip" style={[styles.glass, styles.most, { marginHorizontal: edge }]}><Strip {...props} /></Glass>
      </SafeAreaView>
    </View>
  )
}
const SIDES = { left: true, right: true }

const styles = StyleSheet.create({
  // Under a table it is no wider than a line of words is read at.
  most: { maxWidth: 520 },
  foot: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  fade: { position: 'absolute', left: 0, right: 0, top: 0, height: STRIP.gap },
  ground: { position: 'absolute', left: 0, right: 0, top: STRIP.gap, bottom: 0 },
  over: { position: 'absolute', left: 0, right: 0, height: STRIP.height },
  // Its height is said: as tall as what is in it, it came to 3 points in the split view's column (ov-2274).
  glass: { height: STRIP.height, borderRadius: STRIP.height / 2 },
  // As tall as the strip. A 0 is that natively, and nothing on the web.
  own: { flex: -1 },
  // Grows into the system's accessory, and keeps its own height in our card. `flex: 1` gave it none there (ov-2265).
  strip: { flexGrow: 1, flexDirection: 'row', alignItems: 'center' },
  sways: { flex: 1, minWidth: 0 },
  line: { flexGrow: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingLeft: space['4'], paddingRight: space['2'] },
  said: { flex: 1, minWidth: 0 },
  card: { marginVertical: space['2'], borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
})
