/// The app's one list (ov-2169): React Native's FlatList, which comes back at the row it was left at. Every list is this one,
/// and test/kept-list.test.mjs fails for one that isn't, so a new list can't miss it.
///
/// - Behind another tab, or under a page opened over it, a list may lose its place (ov-2168), and rows arrive meanwhile. As it
///   shows again it is put back by its row, so what arrived doesn't move what was being read.
/// - The same on show, once a row before the one being read comes, goes or changes its height: neither system holds the list
///   still then. Docked, every question in the orchestrator's thread is a line beside Needs you and a card beside the Board.
/// - A row being read that itself moves, as a ticket that changes group, isn't followed there: the list stays with the rows
///   round it that are still in place, on show and on a return.
/// - The place is where the person left the list, and is never read again from its offset as it hides (ov-2170). An offset
///   means something only among rows that are laid out, and React Native lays out none in a hidden list. The first visit to
///   the Board brings the questions as the thread hides: among those, the same offset was the middle of the questions.
/// - The same while the rows wrap to a new width, as the window turns (ov-1981).
/// - At rest, at its start, there is nothing to hold: what arrives there is seen.
///
/// It finds out for itself whether it shows. Its size can't say: a browser gives a hidden list none, but React Native lays
/// nothing out under `display: none`, so the list hears of no change, and once shown has the size it had.

import { useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { FlatList, View, type FlatListProps, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewProps } from 'react-native'

import { PaneShows } from '../shared/Frame'
import { useCovered } from './header'
import { drawnTo, edgeOf, placeAt, type Place, type Rows } from './kept-place'
import { useOnShow } from './on-show'

/// How long after a turn or a return the rows go on being laid out.
const SETTLE_MS = 600

type Event = NativeSyntheticEvent<NativeScrollEvent>

export interface KeptListHandle {
  /// Goes to `offset`, which is the list's place from then on: nothing it held takes it back.
  goTo(offset: number): void
}

export interface KeptListProps extends Omit<FlatListProps<string>, 'data' | 'keyExtractor' | 'getItemLayout' | 'CellRendererComponent' | 'renderItem' | 'horizontal' | 'numColumns'> {
  ref?: Ref<KeptListHandle>
  /// The rows, by keys of their own.
  lines: readonly string[]
  row(index: number): ReactNode
  /// What the content has over its first row: its padding, and what the list draws there.
  before?: number
  /// Where every row is known before it is drawn: each one's top, from `before` on, and the end of the last.
  tops?: readonly number[]
  /// Where a row is, as it is laid out. Not with `tops`.
  onRow?(line: string, place: { y: number; height: number }): void
}

export function KeptList({ ref, lines, row, before = 0, tops, onRow, onScroll, onScrollBeginDrag, onScrollEndDrag, onMomentumScrollBegin, onMomentumScrollEnd, onLayout, onContentSizeChange, ...rest }: KeptListProps): ReactNode {
  const list = useRef<FlatList<string>>(null)
  const heights = useRef(new Map<string, number>()).current
  const onPage = useOnShow(), inPane = useContext(PaneShows)
  const shown = onPage && inPane
  const now = useRef({ rows: null as unknown as Rows, covered: 0, inverted: false, offset: null as number | null, total: 0, height: 0, width: 0, hidden: false, away: !shown, place: null as Place | null, edge: null as number | null, moving: false, past: 0, holding: null as ReturnType<typeof setTimeout> | null, onRow })
  const covered = useCovered()
  const at = now.current
  at.covered = covered
  at.inverted = !!rest.inverted
  at.onRow = onRow
  const known = useMemo(() => tops && new Map(lines.map((line, i) => [line, tops[i + 1] - tops[i]])), [lines, tops])
  at.rows = { lines, before, height: line => (known ?? heights).get(line) }

  /// The place at an offset: the row at the top of the view, below what covers it. An inverted list's top is its far edge.
  const take = useCallback((offset: number) => {
    at.offset = offset
    at.past = Math.max(0, offset - (at.total - at.height))
    const resting = at.inverted ? offset <= 2 : offset <= 2 - at.covered
    at.place = resting ? null : placeAt(at.rows, at.inverted ? offset + at.height - at.rows.before : offset + at.covered)
    at.edge = at.place && edgeOf(at.rows, at.place)
  }, [at])
  const settle = useCallback(() => {
    if (!at.holding || !at.place) return
    const edge = edgeOf(at.rows, at.place)
    if (edge === null) return
    at.edge = edge
    const first = at.inverted ? 0 : -at.covered
    // No further past the end than it was, once rows have gone from it.
    const last = at.total ? Math.max(first, at.total - at.height + at.past) : Infinity
    const offset = Math.min(last, Math.max(first, at.inverted ? edge + at.rows.before - at.height : edge - at.covered))
    at.offset = offset
    list.current?.scrollToOffset({ offset, animated: false })
  }, [at])
  const release = useCallback(() => {
    if (at.holding) clearTimeout(at.holding)
    at.holding = null
  }, [at])
  useEffect(() => release, [release])
  const hold = useCallback(() => {
    release()
    at.holding = setTimeout(() => {
      settle()
      at.holding = null
    }, SETTLE_MS)
    settle()
  }, [at, release, settle])
  /// Holds the place where rows before it moved it, once they are laid out. Not under a finger, whose place is the next one.
  const follow = useCallback(() => {
    if (!at.place || at.holding || at.moving || at.away || at.hidden || !drawnTo(at.rows, at.place)) return
    const edge = edgeOf(at.rows, at.place)
    // None of the rows it was among is left: these are others.
    if (edge === null) { if (at.offset !== null) take(at.offset) }
    else if (at.edge === null || Math.abs(edge - at.edge) > 0.5) hold()
  }, [at, hold, take])
  // Before it is drawn. Where it scrolls as it goes, meanwhile and as it comes is the system's doing and not the person's.
  useLayoutEffect(() => {
    if (shown && at.away && at.place) hold()
    if (!shown && !at.away) {
      release()
      at.moving = false
    }
    at.away = !shown
  }, [at, shown, hold, release])
  useLayoutEffect(follow, [follow, lines, known, before])
  useImperativeHandle(ref, () => ({
    goTo: offset => {
      release()
      at.moving = false
      take(offset)
      list.current?.scrollToOffset({ offset, animated: false })
    },
  }), [release, take])

  const scrolled = ({ nativeEvent: e }: Event): void => {
    // A size not heard of yet is a turn under way: this scroll is the list's own, not the person's.
    if (at.holding || at.hidden || at.away || !e.layoutMeasurement.width || Math.abs(e.layoutMeasurement.width - at.width) > 1) return
    take(e.contentOffset.y)
  }
  const laidOut = (event: LayoutChangeEvent): void => {
    const { width, height } = event.nativeEvent.layout
    // A browser's list with no size loses its scroll, so the place is put back when it has one again.
    if (!width || !height) at.hidden = true
    else {
      const turned = at.hidden || (at.width !== 0 && (width !== at.width || height !== at.height))
      Object.assign(at, { width, height, hidden: false })
      if (turned && at.place && !at.away) hold()
    }
    onLayout?.(event)
  }
  // The list's own box round each row, whose place is within all the rows.
  const [Cell] = useState(() => function Cell({ item, cellKey: _key, index: _index, onLayout: heard, ...box }: ViewProps & { item: string; cellKey: string; index: number }): ReactNode {
    return <View {...box} onLayout={event => {
      const { y, width, height } = event.nativeEvent.layout
      // A row that draws nothing has a width. One with none is in a browser's hidden list.
      if (width && heights.get(item) !== height) {
        const first = !heights.has(item)
        heights.set(item, height)
        // Rows go on being made for a while after a return, a few at a time: the place is held until the last of them.
        if (at.holding && first) hold()
        else settle()
        follow()
      }
      at.onRow?.(item, { y, height })
      heard?.(event)
    }} />
  })
  const renderItem = useCallback(({ index }: { index: number }) => <>{row(index)}</>, [row])
  const itemLayout = useCallback((_: unknown, index: number) => ({ index, offset: tops![index], length: (tops![index + 1] ?? tops![index]) - tops![index] }), [tops])
  return (
    <FlatList scrollEventThrottle={16} {...rest} ref={list} data={lines} keyExtractor={keyOf} renderItem={renderItem} {...(tops ? { getItemLayout: itemLayout } : { CellRendererComponent: Cell })}
      // iOS takes a place above the first row, where a list rests under the header, only with this.
      scrollToOverflowEnabled={!rest.inverted}
      onLayout={laidOut} onContentSizeChange={(wide, tall) => { at.total = tall; settle(); onContentSizeChange?.(wide, tall) }}
      onScrollBeginDrag={event => { release(); at.moving = true; onScrollBeginDrag?.(event) }}
      onScroll={event => { scrolled(event); onScroll?.(event) }}
      // Where it stopped, which a list that asks for fewer scrolls isn't sure to hear.
      onScrollEndDrag={event => { at.moving = false; scrolled(event); onScrollEndDrag?.(event) }}
      onMomentumScrollBegin={event => { at.moving = true; onMomentumScrollBegin?.(event) }}
      onMomentumScrollEnd={event => { at.moving = false; scrolled(event); onMomentumScrollEnd?.(event) }} />
  )
}

const keyOf = (line: string): string => line
