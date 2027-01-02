/// Workspaces, drawn by this app (ov-2246): Android's, as Google Messages has its list, since Compose's swipe isn't among
/// what @expo/ui gives; and the web export's picture of iOS's (Workspaces.ios.tsx), which is what stands in for that one.
///
/// A row is pinned by a swipe to the right and read by one to the left, as far as a third of it or flung, and springs back.
/// TalkBack has both as the row's actions.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Animated, PanResponder, Platform, Pressable, StyleSheet, useWindowDimensions, View, type ColorValue } from 'react-native'

import { timeOf, type ChatRow } from '@farcooler/glacier-core/select/chats'
import { Icon } from '../icons/Icon'
import { SCREEN_ICONS, type IconName } from '../shared/icons'
import { Nothing } from '../shared/Nothing'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { Avatar } from './avatar'
import { HEAD } from './header'
import { KeptList } from './kept-list'
import { EmptyMark } from './needs-kit'
import { useStill } from './motion'
import { ReadingMark } from './reading-mark'
import { Spinner } from './spinner'

/// The core's words for it (glacier_chats.rs).
export interface ChatsWords {
  title: string; label: string; opening: string; emptyTitle: string; empty: string; none: string; pin: string; unpin: string; pinned: string; read: string; markRead: string; unread: string
  back: string; full: string; nothing: string; yesterday: string; elsewhere: { one: string; many: string }
}

export interface WorkspacesProps {
  rows: readonly ChatRow[]
  /// The one whose chat is beside the list.
  chosen: string | null
  /// The chat is beside the list, so a row leads nowhere else.
  beside: boolean
  /// The runner hasn't said yet which there are.
  opening: boolean
  /// The connection's line, under the title; drawn while there is something to say.
  line?: ReactNode
  /// What is on show is being read again: a mark by the title says so.
  reading?: boolean
  words: ChatsWords
  clock: { read(): number; subscribe(listener: () => void): () => void }
  /// What the system has at the window's sides that the list reaches.
  insets: { top: number; right: number; bottom: number; left: number }
  onOpen(id: string): void
  onPin(id: string): void
  onRead(id: string): void
}

/// From this much larger text, which iOS has among its accessibility sizes, a name has lines of its own with the time under
/// it, as Messages has them: beside the time it was cut to where two couldn't be told apart.
export const LARGE = 1.5

/// What a row's last words are, where there are none.
export const lineOf = (row: ChatRow, words: ChatsWords): string => row.line || words.none
/// All of a row in one breath, for a screen reader.
export const rowSays = (row: ChatRow, time: string, words: ChatsWords): string =>
  [row.name, row.detail, row.pinned && words.pinned, row.unread && words.unread, lineOf(row, words), row.waiting, time].filter(Boolean).join(', ')
/// The time each row says, which moves with the day.
export function useTimes(rows: readonly ChatRow[], { yesterday }: ChatsWords, clock: WorkspacesProps['clock']): readonly string[] {
  const minute = useSyncExternalStore(clock.subscribe, () => Math.floor(clock.read() / 60_000))
  return useMemo(() => rows.map(({ at }) => timeOf(at, minute * 60_000, yesterday)), [rows, minute, yesterday])
}

export function DrawnWorkspaces(props: WorkspacesProps): ReactNode {
  const { rows, chosen, opening, words, insets, clock, line, reading } = props
  const t = useTheme(), android = t.ripple !== null
  const times = useTimes(rows, words, clock)
  const lines = useMemo(() => rows.map(({ id }) => id), [rows])
  return (
    <View style={[styles.fill, { backgroundColor: t.bgPanel, paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <WorkspacesTitle title={words.title} reading={reading} />
      {line}
      <KeptList testID="workspaces-list" accessibilityLabel={words.label} style={styles.fill} contentContainerStyle={{ paddingBottom: insets.bottom + space['4'], paddingHorizontal: android ? space['2'] : 0 }}
        lines={lines} row={i => <Row row={rows[i]} time={times[i]} last={i === rows.length - 1} on={rows[i].id === chosen} {...props} t={t} android={android} />}
        ListEmptyComponent={<Empty opening={opening} words={words} />} />
    </View>
  )
}

/// Its title, by each system: iOS's large one, and Material's top bar.
export function WorkspacesTitle({ title, reading }: { title: string; reading?: boolean }): ReactNode {
  const t = useTheme()
  return (
    <View style={[styles.head, t.ripple ? { height: HEAD } : styles.large]}>
      <Text testID="workspaces-title" accessibilityRole="header" numberOfLines={1} maxFontSizeMultiplier={1.3} style={[t.ripple ? t.type.title : styles.title, styles.named, { color: t.text }]}>{title}</Text>
      {reading && <ReadingMark />}
    </View>
  )
}

export function Empty({ opening, words }: Pick<WorkspacesProps, 'opening' | 'words'>): ReactNode {
  return opening ? <View style={styles.opening}><Spinner /></View>
    : <Nothing testID="workspaces-empty" mark={<EmptyMark of={SCREEN_ICONS.home} />} title={words.emptyTitle} line={words.empty} />
}

function Row({ row, time, last, on, beside, words, t, android, onOpen, onPin, onRead }: WorkspacesProps & { row: ChatRow; time: string; last: boolean; on: boolean; t: Theme; android: boolean }): ReactNode {
  const pin = row.pinned ? words.unpin : words.pin
  const actions = [{ name: 'pin', label: pin }, ...(row.unread ? [{ name: 'read', label: words.markRead }] : [])]
  const bold = android && row.unread ? styles.bold : undefined
  const large = useWindowDimensions().fontScale >= LARGE
  const title = <Text testID={`name-${row.id}`} numberOfLines={large ? undefined : 1} style={[t.type.body, !large && styles.name, { color: t.text }, !android && styles.semi, bold]}>{row.name}</Text>
  return (
    <Swiped name={row.id} t={t} shape={android ? styles.round : undefined}
      right={{ label: pin, icon: row.pinned ? 'pin-off' : 'pin', fill: android ? t.accentSoft : t.warn, ink: android ? t.accentText : t.onWarn, act: () => onPin(row.id) }}
      left={row.unread ? { label: words.markRead, icon: 'mail-open', fill: t.accent, ink: t.onAccent, act: () => onRead(row.id) } : null}>
      <Pressable testID={`workspace-${row.id}`} onPress={() => onOpen(row.id)} accessibilityRole="button" accessibilityLabel={rowSays(row, time, words)} aria-current={on || undefined} accessibilityState={{ selected: on }}
        accessibilityActions={actions} onAccessibilityAction={({ nativeEvent }) => nativeEvent.actionName === 'pin' ? onPin(row.id) : onRead(row.id)} android_ripple={t.ripple ? { color: t.ripple } : undefined}
        style={({ pressed }) => [styles.row, android ? styles.material : { paddingRight: t.edge }, { backgroundColor: on ? t.bgSelected : pressed && !t.ripple ? t.bgPressed : t.bgPanel }, android && styles.round]}>
        {!android && <View style={styles.dotRoom}>{row.unread && <View testID={`unread-${row.id}`} style={[styles.dot, { backgroundColor: t.accent }]} />}</View>}
        <Avatar of={row} size={android ? 44 : 50} />
        <View style={styles.words}>
          {large && title}
          <View style={styles.top}>
            {!large && title}
            {row.pinned && <Icon of="pin" like={{ ...t.type.meta, color: t.textMuted }} maxFontSizeMultiplier={1.3} />}
            <Text testID={`time-${row.id}`} style={[android ? t.type.meta : t.type.detail, styles.time, { color: bold ? t.text : t.textMuted }, bold]} maxFontSizeMultiplier={1.5}>{time}</Text>
            {!android && !beside && <Icon of="chevron-right" like={{ ...t.type.meta, color: t.textFaint }} maxFontSizeMultiplier={1.3} />}
          </View>
          {row.detail && <Text numberOfLines={large ? undefined : 1} style={[t.type.detail, { color: t.textMuted }]}>{row.detail}</Text>}
          <View style={styles.top}>
            <Text testID={`line-${row.id}`} numberOfLines={android ? 1 : 2} style={[t.type.detail, styles.line, { color: row.says === 'problem' ? t.dangerText : bold ? t.text : t.textMuted }, bold]}>{lineOf(row, words)}</Text>
            {android && row.unread && <View testID={`unread-${row.id}`} style={[styles.dot, { backgroundColor: t.accent }]} />}
          </View>
          {row.waiting && <View style={styles.needs}><View style={[styles.mark, { backgroundColor: t.warn }]} /><Text testID={`needs-${row.id}`} style={[t.type.detail, styles.semi, styles.wraps, { color: t.warn }]}>{row.waiting}</Text></View>}
        </View>
        {!android && !last && !on && <View style={[styles.rule, { backgroundColor: t.border }]} />}
      </Pressable>
    </Swiped>
  )
}

interface Swipe { label: string; icon: IconName; fill: ColorValue; ink: ColorValue; act(): void }
/// How far a finger goes before it is a swipe, and how much of the row, or how fast (px a millisecond), does what it says.
const SLOP = 8, FAR = 0.33, FAST = 0.6

/// A row that a finger takes to either side, with what letting go does behind it. `right` is under the row's start.
function Swiped({ name, left, right, t, shape, children }: { name: string; left: Swipe | null; right: Swipe; t: Theme; shape?: object; children: ReactNode }): ReactNode {
  const [x] = useState(() => new Animated.Value(0))
  const [side, setSide] = useState<Swipe | null>(null)
  const still = useStill()
  const now = useRef({ left, right, width: 1, still })
  Object.assign(now.current, { left, right, still })
  useEffect(() => () => x.stopAnimation(), [x])
  const pan = useMemo(() => {
    const held = (dx: number): number => dx < 0 && !now.current.left ? 0 : dx
    const rest = (): void => {
      if (now.current.still) { x.setValue(0); return setSide(null) }
      Animated.spring(x, { toValue: 0, stiffness: 420, damping: 42, mass: 1, overshootClamping: true, useNativeDriver: Platform.OS !== 'web' }).start(({ finished }) => { if (finished) setSide(null) })
    }
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, { dx, dy }) => Math.abs(dx) > SLOP && Math.abs(dx) > 2 * Math.abs(dy) && held(dx) !== 0,
      onPanResponderGrant: () => x.stopAnimation(),
      onPanResponderMove: (_, { dx }) => { setSide(dx > 0 ? now.current.right : now.current.left); x.setValue(held(dx)) },
      onPanResponderRelease: (_, { dx, vx }) => {
        const { left, right, width } = now.current, to = held(dx), way = Math.sign(to)
        if (way && (Math.abs(to) > width * FAR || vx * way > FAST)) (way > 0 ? right : left)?.act()
        rest()
      },
      onPanResponderTerminate: rest,
      onPanResponderTerminationRequest: () => false,
    }).panHandlers
  }, [x])
  return (
    <View testID={`swipe-${name}`} {...pan} onLayout={({ nativeEvent }) => { now.current.width = nativeEvent.layout.width }} style={[styles.swiped, shape]}>
      {side && <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={[StyleSheet.absoluteFill, styles.under, side === left && styles.end, { backgroundColor: side.fill }]}>
        <Icon of={side.icon} like={{ ...t.type.body, color: side.ink }} />
        <Text style={[t.type.detail, styles.semi, { color: side.ink }]}>{side.label}</Text>
      </View>}
      <Animated.View style={{ transform: [{ translateX: x }] }}>{children}</Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  // On the rows' edge, at every width.
  head: { flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingHorizontal: space['4'] },
  named: { flexShrink: 1 },
  large: { paddingTop: space['3'], paddingBottom: space['2'] },
  title: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  opening: { alignItems: 'center', padding: space['8'] },
  swiped: { overflow: 'hidden' },
  under: { flexDirection: 'row', alignItems: 'center', gap: space['2'], paddingHorizontal: space['5'] },
  end: { flexDirection: 'row-reverse' },
  round: { borderRadius: 16, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space['3'], minHeight: 76, paddingVertical: space['2'] },
  material: { minHeight: 72, paddingHorizontal: space['2'], gap: space['4'] },
  dotRoom: { width: 22, marginRight: -space['3'], alignItems: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  words: { flex: 1, minWidth: 0 },
  top: { flexDirection: 'row', alignItems: 'center', gap: space['1'] },
  name: { flex: 1, minWidth: 0 },
  semi: { fontWeight: '600' },
  bold: { fontWeight: '700' },
  time: { flexShrink: 0, fontVariant: ['tabular-nums'] },
  line: { flex: 1, minWidth: 0 },
  needs: { flexDirection: 'row', alignItems: 'center', gap: space['1'] },
  // The largest text has no room for it on one line beside a chat.
  wraps: { flexShrink: 1 },
  mark: { flexShrink: 0, width: 8, height: 8, borderRadius: 4 },
  rule: { position: 'absolute', bottom: 0, right: 0, left: 84, height: StyleSheet.hairlineWidth },
})
