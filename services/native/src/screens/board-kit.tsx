/// The Board's kit in the app (ov-2071): what Android and iOS draw their own
/// way for the shared screen (shared/Board.tsx). The list is a FlatList with
/// the group heads sticky; the tabs are a segmented control. A touch drives
/// it, so the list has no keyboard row.
///
/// On iOS the list starts at the page's top, under the header, so that the large
/// title shrinks over it (ov-2091): the tabs are its first row, and the group
/// heads stick below the header (sticky.ios.tsx).

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { FlatList, Platform, Pressable, StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import type { BoardLine } from '@farcooler/glacier-core/select/board'
import type { BoardKit, BoardListProps } from '../shared/Board'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { useCovered } from './header'
import { FIRST_ROWS, viewsFor } from './list-window'
import { Glyph, Loading } from './needs-kit'
import { StickyHead } from './sticky'

/// Asks for the next page within a screen of the last row, or while the rows don't fill the view: asked again as each
/// page arrives, since one may add no row and then the list never scrolls. `total` is the rows' height, `rows` them.
export function useNearEnd(total: () => number, rows: unknown, onNearEnd: (() => void) | undefined, nextPage: string | null) {
  const view = useRef({ top: 0, height: 0 })
  const look = useCallback((): void => {
    const { top, height } = view.current
    if (nextPage && onNearEnd && height && total() <= top + 2 * height) onNearEnd()
  }, [nextPage, onNearEnd, total])
  useEffect(look, [look, rows])
  return {
    look,
    scrolled: () => view.current.top,
    onLayout: ({ nativeEvent }: LayoutChangeEvent): void => { view.current.height = nativeEvent.layout.height; look() },
    onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>): void => {
      view.current = { top: nativeEvent.contentOffset.y, height: nativeEvent.layoutMeasurement.height }
      look()
    },
  }
}

/// How much of the list is under the header: some on iOS alone.
const useOver = Platform.OS === 'ios' ? useCovered : () => 0

function List(props: BoardListProps): ReactNode {
  const { lines, heads, row, headHeight, onNearEnd, nextPage, head } = props
  // How tall what is over the rows is, which every row's place counts from.
  const [above, setAbove] = useState(0)
  // Every height is known, so nothing is measured: a jump down a long board draws where it lands.
  const tops = useMemo(() => {
    const at = [head ? above : 0]
    for (const line of lines) at.push(at[at.length - 1] + (line.startsWith('head:') ? headHeight : props.rowHeight))
    return at
  }, [lines, headHeight, props.rowHeight, head ? above : 0])
  const layout = useCallback((_: unknown, index: number) => ({ index, offset: tops[index], length: (tops[index + 1] ?? tops[index]) - tops[index] }), [tops])
  // React Native counts what is over the rows as the list's first cell.
  const stuck = useMemo(() => head ? heads.map(at => at + 1) : heads as number[], [heads, !head])
  const near = useNearEnd(useCallback(() => tops[lines.length], [tops, lines]), lines, onNearEnd, nextPage)
  // A taller list keeps fewer views of rows, so the rows made at once stay few (list-window.ts).
  const [height, setHeight] = useState(0)
  const views = viewsFor(height, Math.min(props.rowHeight, headHeight))
  const onLayout = (e: LayoutChangeEvent): void => { setHeight(e.nativeEvent.layout.height); near.onLayout(e) }
  const renderItem = useCallback(({ index }: { index: number }) => <View style={{ height: layout(null, index).length }}>{row(index, false)}</View>, [layout, row])
  // Another tab's rows, with this list kept: from their top, unless the tabs are in view, as they are when one is pressed.
  const list = useRef<FlatList<BoardLine>>(null)
  const covered = useRef(0)
  covered.current = useOver()
  const { scrolled } = near
  useEffect(() => { if (head && scrolled() > 0) list.current?.scrollToOffset({ offset: -covered.current, animated: false }) }, [props.tab])
  return (
    <FlatList ref={list} testID="board-list" style={styles.list} data={lines as BoardLine[]} keyExtractor={line => line} renderItem={renderItem} getItemLayout={layout} stickyHeaderIndices={stuck}
      initialNumToRender={FIRST_ROWS} windowSize={views} scrollEventThrottle={100} accessibilityLabel={props.label} onLayout={onLayout} onScroll={near.onScroll}
      ListHeaderComponent={head ? <View onLayout={e => setAbove(e.nativeEvent.layout.height)}>{head}</View> : undefined} contentInsetAdjustmentBehavior="automatic" scrollToOverflowEnabled StickyHeaderComponent={StickyHead} />
  )
}

function Tabs({ label, items, value, onChange }: ComponentProps<BoardKit['Tabs']>): ReactNode {
  const t = useTheme()
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={[styles.tabs, { borderRadius: t.radius.control, backgroundColor: t.fill }]}>
      {items.map(item => {
        const on = item.id === value
        return (
          <Pressable key={item.id} testID={`tab-${item.id}`} onPress={() => onChange(item.id)} accessibilityRole="tab" aria-selected={on}
            hitSlop={{ top: 6, bottom: 6 }} style={({ pressed }) => [styles.tab, { borderRadius: t.radius.control }, (on || pressed) && { backgroundColor: on ? t.segment : t.bgPressed }]}>
            <Text numberOfLines={1} maxFontSizeMultiplier={1.6} style={[t.type.detail, { color: on ? t.text : t.textMuted }]}>{item.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

export const boardKit: BoardKit = {
  List, Tabs, Glyph,
  headScrolls: Platform.OS === 'ios',
  // Over the list, as the empty note is. The tabs under it can still be pressed.
  Loading: ({ label }) => <View pointerEvents="none" style={styles.over}><Loading label={label} /></View>,
}

const styles = StyleSheet.create({
  list: { flex: 1 },
  over: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1 },
  tabs: { flexDirection: 'row', gap: space['0'], padding: space['0'] },
  tab: { flex: 1, minHeight: 36, paddingHorizontal: space['2'], alignItems: 'center', justifyContent: 'center' },
})
