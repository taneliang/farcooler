/// The Board's first tab in React Native primitives (ov-1963): the tickets
/// the core made (`glacierBoard`, over the bridge), in the groups and order
/// it gave them, read through Glacier's own Board selectors. Only enough to
/// show the core's board natively; the whole screen (tabs, paging, sticky
/// heads) is ov-1945's plan ticket 10.

import { memo, useCallback, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native'

import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { boardTabs, boardView, countsView, groupOf, sameCounts, sameTabs, ticketOf, type BoardLine } from '@farcooler/glacier-core/select/board'
import type { BoardWords } from '@farcooler/web-client/glacier/screens/Board'
import { useTheme, type Theme } from '../shared/theme'

export interface NativeBoardProps {
  workspace: string
  words: BoardWords
  /// A row's age, as the core says it.
  age(ms: number): string
  onOpen(key: string): void
}

export function NativeBoard(props: NativeBoardProps): ReactNode {
  const { workspace, words } = props
  const theme = useTheme()
  useTopic({ kind: 'board', workspace })
  const tabs = useSelector(boardTabs, sameTabs)
  const tab = tabs[0]?.id ?? ''
  const lines = useSelector(useMemo(() => boardView(tab, workspace), [tab, workspace]), sameItems)
  const counts = useSelector(useMemo(() => countsView(tab, workspace), [tab, workspace]), sameCounts)
  const styles = stylesFor(theme)
  const renderItem = useCallback(({ item }: { item: BoardLine }) => item.startsWith('head:')
    ? <Head id={item.slice(5)} count={counts[item.slice(5)] ?? 0} styles={styles} />
    : <Row id={item.slice(7)} age={props.age} onOpen={props.onOpen} styles={styles} theme={theme} />,
  [counts, styles, theme, props.age, props.onOpen])
  if (!lines.length) return <View style={styles.center}><Text style={styles.muted}>{words.loading}</Text></View>
  return <FlatList style={styles.screen} data={lines} keyExtractor={line => line} renderItem={renderItem}
    accessibilityLabel={words.label} contentInsetAdjustmentBehavior="automatic" />
}

function Head(props: { id: string; count: number; styles: Styles }): ReactNode {
  const group = useSelector(useCallback(groupOf(props.id), [props.id]))
  return <View style={props.styles.head}><Text style={props.styles.headText}>{group?.title}</Text><Text style={props.styles.headCount}>{props.count}</Text></View>
}

const Row = memo(function Row(props: { id: string; age(ms: number): string; onOpen(key: string): void; styles: Styles; theme: Theme }): ReactNode {
  const ticket = useSelector(useCallback(ticketOf(props.id), [props.id]))
  const { clock } = useGlacier()
  const age = useSyncExternalStore(clock.onMinute, () => (ticket ? props.age(ticket.since) : ''))
  if (!ticket) return null
  const { styles, theme } = props
  const color = ticket.glyph === 'ask' ? theme.warn : ticket.glyph === 'done' ? theme.accent : theme.textFaint
  return (
    <Pressable onPress={() => props.onOpen(ticket.key)} accessibilityRole="button" accessibilityHint={ticket.detail}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}>
      <View style={[styles.glyph, { borderColor: color, backgroundColor: ticket.glyph === 'run' ? 'transparent' : color }]} />
      <Text style={styles.title} numberOfLines={1}>{ticket.title}</Text>
      <Text style={styles.age}>{age}</Text>
    </Pressable>
  )
})

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: t.bgPanel },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: t.bgPanel },
  muted: { color: t.textMuted, fontSize: 15 },
  head: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6 },
  headText: { color: t.textMuted, fontSize: 13, fontWeight: '600' },
  headCount: { color: t.textFaint, fontSize: 13 },
  line: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  pressed: { backgroundColor: t.bgSelected },
  glyph: { width: 10, height: 10, borderRadius: 5, borderWidth: 1.5 },
  title: { flex: 1, color: t.text, fontSize: 16 },
  age: { color: t.textFaint, fontSize: 13, fontVariant: ['tabular-nums'] },
})
