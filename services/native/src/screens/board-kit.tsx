/// The Board's kit in the app (ov-2071): what Android and iOS draw their own
/// way for the shared screen (shared/Board.tsx). The list is kept-list.tsx's with
/// the group heads sticky, each ticket its part of the group's card
/// (shared/group.ts); the tabs are the system's segmented control (segments). A touch drives
/// it, so the list has no keyboard row.
///
/// On iOS the list starts at the page's top, under the header, so that the large
/// title shrinks over it (ov-2091): the tabs are its first row, and the group
/// heads stick below the header (sticky.ios.tsx), but not on a Mac.

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Platform, StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import type { BoardKit, BoardListProps } from '../shared/Board'
import { lineUnder, partOf } from '../shared/group'
import { SCREEN_ICONS } from '../shared/icons'
import { space, useTheme } from '../shared/theme'
import { useCovered } from './header'
import { KeptList, type KeptListHandle } from './kept-list'
import { useListKeys } from './keys-here'
import { FIRST_ROWS, viewsFor } from './list-window'
import { EmptyMark, LineGlyph, Loading } from './needs-kit'
import { Segments } from './segments'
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

function List(props: BoardListProps): ReactNode {
  const { lines, heads, row, headHeight, onNearEnd, nextPage, head } = props
  const t = useTheme()
  // How tall what is over the rows is, which every row's place counts from.
  const [above, setAbove] = useState(0)
  // A search's results have no tabs over them, so the space they left is the list's own, as other lists have.
  const padded = props.tab?.startsWith('search ') ? ABOVE : 0
  // Every height is known, so nothing is measured: a jump down a long board draws where it lands.
  // Not on a Mac (ov-2305): a row is as tall as its words, as in the other lists, so it is measured as theirs are.
  const measured = t.list.pad !== undefined
  const before = head ? above : padded
  const tops = useMemo(() => {
    if (measured) return undefined
    const at = [before]
    for (const line of lines) at.push(at[at.length - 1] + (line.startsWith('head:') ? headHeight : props.rowHeight))
    return at
  }, [measured, lines, headHeight, props.rowHeight, before])
  // How tall the list's content is, where it isn't known from `tops`.
  const total = useRef(0)
  // React Native counts what is over the rows as the list's first cell.
  const stuck = useMemo(() => head ? heads.map(at => at + 1) : heads as number[], [heads, !head])
  const near = useNearEnd(useCallback(() => tops ? tops[lines.length] : total.current, [tops, lines]), lines, onNearEnd, nextPage)
  // A taller list keeps fewer views of rows, so the rows made at once stay few (list-window.ts).
  const [height, setHeight] = useState(0)
  const views = viewsFor(height, Math.min(props.rowHeight, headHeight))
  const onLayout = (e: LayoutChangeEvent): void => { setHeight(e.nativeEvent.layout.height); near.onLayout(e) }
  const list = useRef<KeptListHandle>(null)
  const cursor = useListKeys({ keys: lines, selectable: line => line.startsWith('ticket:'), open: props.onOpen, reveal: line => list.current?.reveal(line) })
  const drawn = useCallback((index: number) => {
    const height = tops ? tops[index + 1] - tops[index] : undefined
    if (lines[index].startsWith('head:')) return <View style={{ height: height ?? headHeight }}>{row(index, false)}</View>
    const last = lines[index + 1]?.startsWith('head:') ?? true
    const under = lineUnder(t, last)
    return <View style={[partOf(t, index === 0 || lines[index - 1].startsWith('head:'), last), height !== undefined && { height: height - (last ? 0 : t.list.gap) }]}>{row(index, lines[index] === cursor)}{under && <View style={under} />}</View>
  }, [tops, headHeight, row, lines, t, cursor])
  // Another tab's rows, with this list kept: from their top, unless the tabs are in view, as they are when one is pressed.
  // So are another search's results.
  const covered = useRef(0)
  covered.current = useCovered()
  const { scrolled } = near
  useEffect(() => { if ((head || props.tab?.startsWith('search ')) && scrolled() > 0) list.current?.goTo(-covered.current) }, [props.tab])
  return (
    <KeptList ref={list} testID="board-list" style={styles.list} contentContainerStyle={padded ? styles.results : undefined} lines={lines} row={drawn} tops={tops} before={before} stickyHeaderIndices={STICKS ? stuck : undefined}
      initialNumToRender={FIRST_ROWS} windowSize={views} scrollEventThrottle={100} accessibilityLabel={props.label} onLayout={onLayout} onScroll={near.onScroll}
      onContentSizeChange={(_, tall) => { total.current = tall; if (measured) near.look() }}
      // With the search field's keyboard up, one tap opens a row, and a drag puts the keyboard away.
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      ListHeaderComponent={head ? <View onLayout={e => setAbove(e.nativeEvent.layout.height)}>{head}</View> : undefined} ListFooterComponent={<View testID="board-foot" style={styles.foot} />} contentInsetAdjustmentBehavior="automatic" StickyHeaderComponent={StickyHead} />
  )
}

/// On a Mac no head sticks. There React Native's sticky head was drawn down by the header's height at rest, over its own
/// rows, as the window was first made narrow, and counting that height only once the list had scrolled didn't stop it
/// (ov-2280, ov-2288). A head that only scrolls with its rows can't be out of place.
const STICKS = !(Platform as { isMacCatalyst?: boolean }).isMacCatalyst

const Tabs = (props: ComponentProps<BoardKit['Tabs']>): ReactNode => <Segments {...props} id="tab" />

export const boardKit: BoardKit = {
  List, Tabs, Glyph: LineGlyph,
  EmptyMark: () => <EmptyMark of={SCREEN_ICONS.board} />,
  headScrolls: Platform.OS === 'ios',
  // Over the list, as the empty note is. The tabs under it can still be pressed.
  Loading: ({ label }) => <View pointerEvents="none" style={styles.over}><Loading label={label} /></View>,
}

const ABOVE = space['2']
const styles = StyleSheet.create({
  list: { flex: 1 },
  results: { paddingTop: ABOVE },
  over: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1 },
  foot: { height: space['6'] },
})
