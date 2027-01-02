/// The app's one list (ov-2169): React Native's FlatList, which comes back at the row it was left at. Every list is this one,
/// and test/kept-list.test.mjs fails for one that isn't, so a new list can't miss it.
///
/// - Behind another tab, or under a page opened over it, a list may lose its place (ov-2168), and rows arrive meanwhile. As it
///   shows again it is put back by its row, until the last of what arrived is laid out, and then let go.
/// - A row that was being read and has grown or closed meanwhile did so under its title. One that itself moved, as a ticket
///   that changes group, isn't followed: the list comes back to the rows round it that are still in place.
/// - A list on show is not held: rows that come or grow over the one being read move it, as each system has it. The place is
///   then read again from the offset, once they are laid out. A list whose rows are drawn another
///   way while it shows says so (`steady`), and is put back as after a return.
/// - It is never read as the list hides (ov-2170). An offset means something only among rows that are laid out, and React
///   Native lays out none in a hidden list. The first visit to the Board brings the questions as the thread hides: among
///   those, the same offset was the middle of the questions.
/// - Where a row is, is the heights before it, put right by where the rows round it are drawn (`top`): React Native only guesses
///   at the room of rows it has taken away, once others have arrived before them.
/// - The same while the rows wrap to a new width, as the window turns (ov-1981), or are drawn another way (`steady`). React
///   Native then takes away rows that are far off, and leaves room for them as they were at the old width: with 28 questions,
///   thousands of points from where they end up, so the list went to its very start or was pushed away as they came back. So
///   it takes none of those before the one being read, until the person scrolls (ov-2176).
/// - A turn isn't over as the hold ends (ov-2180). A scroll of React Native's own that came just after it was read as the
///   person's: one to the start is a list at rest, with no place, so nothing took it back. So for a while longer a scroll that
///   no finger made is undone, and the list is put at its place once more at the end. A finger ends that at once.
/// - A list `fromStart` isn't held as its height alone changes, and stays as far from its start as it was, so an inverted
///   one's newest rows don't move. A ticket's Activity is: iOS's large title gives it its room as it is scrolled
///   (large-title.ts), and put back by its top row it undid the person's own scroll (ov-2224).
/// - At rest, at its start, there is nothing to hold: what arrives there is seen. It rests right under iOS's header, whose
///   height is heard a moment after it changes. A list at rest that moved with a turned or folded window's header, before
///   that was heard, was taken for one scrolled by the difference, and was put 52 points up, with the Board's tabs under
///   its large title (ov-2233). So what is known is read again after the height is heard, and one at rest is put at rest.
/// - In a turn that height may be heard before the list's new size, and more than once. Read again at once, the place was
///   the line at the new header's foot in the old shape, and Needs you came back a row off (ov-2300). So it is read once the
///   height has stood for as long as a turn may take, and a new size before that puts the list back by the place it had.
/// - Taken down and made again in one go, as what is opened is when a display folds, it is given the place it was left at
///   (left-at.ts, ov-2285), and is `due` there until the rows up to it are drawn and it has been put on them. It can go no further
///   than the rows that are laid out, and a Mac said how tall they were only 3 seconds after the first few: by a clock it was let go
///   before that, and stayed at its newest (ov-2351). Until then no scroll is the person's but a finger's, and it is out of sight.
/// - A scroll that no finger made, just before the list's width changes or it is taken down, is the system's: it has resized its views
///   before the app hears of it, and nothing then told that scroll from a person's. So the place is the one from before it (ov-2341).
/// - An inverted one makes no row past its place until it is there, unless its row moved meanwhile. Each of a Mac's rows is a text
///   view (shared/selectable.tsx), which are slow to make, and while the app hears no sizes React Native goes on making them, to the
///   end of the list.
/// - A list at rest has no row to be put back by, and was left alone in a turn. On a Mac, made wider or taller, the Board and
///   Landings stayed scrolled by what the system had moved them as their headers were laid out again, and at a hundred
///   milliseconds between scrolls not all of those are heard. So rest under a header is held as a row is (ov-2305).
///
/// - A table gives its right-hand columns to what is opened from it, and its rows keep their height (`beside`, ov-2357). That
///   is a new width the app itself asked for, and no row is to move: what the system scrolls until it is laid out is undone,
///   and then the list is let go. Held for as long as a turn is, a wheel's first scroll beside the ticket was taken back.
/// - Where every row is known, rows that are all drawn another height, as when a display folds from a table to a phone's rows,
///   are a turn too, and the place is as far through its row as it was.
///
/// It finds out for itself whether it shows. Its size can't say: a browser gives a hidden list none, but React Native lays
/// nothing out under `display: none`, so the list hears of no change, and once shown has the size it had.

import { createContext, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { FlatList, Platform, View, type FlatListProps, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewProps } from 'react-native'

import { PaneShows } from '../shared/shows'
import { useCovered } from './header'
import { drawnTo, edgeOf, enoughFor, placeAt, resized, revealAt, sameBefore, type Drawn, type Place, type Rows } from './kept-place'
import { STOOD_MS, useLeft } from './left-at'
import { listLog } from './list-log'
import { Near, NearRow } from './near'
import { useOnShow } from './on-show'
import { SPLIT } from './split'
import { SpotHere } from './spots'

/// How long after a turn or a return the rows go on being laid out, from the last that was. Two frames drawn after it are
/// waited for too: a slow phone, busy making rows, is late with this timer, and says how tall they are only after it (ov-2170).
const SETTLE_MS = 600
/// How long after that, in a turn, a scroll is still not the person's unless they drag. One made without a finger, as by
/// VoiceOver, is undone too meanwhile, so it is short.
const CHECK_MS = 2000
/// How long after the width that the app itself gave has come (`beside`): no row is another height, so only the system's own scroll
/// is waited for.
const GAVE_MS = 100
/// How far from its start a list is still kept whole for a turn: every row before the one being read is made at once.
const MOST_WHOLE = 300
/// The rows that React Native makes first.
const FIRST_ROWS = 10

/// A row that has any part in view, for a moment: one flung past asks for nothing.
const IN_VIEW = { viewAreaCoveragePercentThreshold: 0, minimumViewTime: 100 }

type Event = NativeSyntheticEvent<NativeScrollEvent>

/// How often the list this is round was asked back to its top, by another press of its tab (wiring/place.ts). iOS's own bar
/// does that by itself, but not for a list in a split view (split.ts). It is the tab's own list that goes, and nothing opened beside it.
export const ListTop = createContext(0)

export interface KeptListHandle {
  /// Goes to `offset`, which is the list's place from then on: nothing it held takes it back.
  goTo(offset: number): void
  /// Goes to where `line` ends at the foot of an inverted list, as `goTo`.
  show(line: string): void
  /// Brings `line` into view in a list that isn't inverted, moving no further than it takes (ov-2262).
  reveal(line: string): void
}

export interface KeptListProps extends Omit<FlatListProps<string>, 'data' | 'keyExtractor' | 'getItemLayout' | 'CellRendererComponent' | 'renderItem' | 'horizontal' | 'numColumns' | 'onViewableItemsChanged' | 'viewabilityConfig' | 'viewabilityConfigCallbackPairs'> {
  ref?: Ref<KeptListHandle>
  /// The rows, by keys of their own.
  lines: readonly string[]
  row(index: number): ReactNode
  /// What the content has over its first row: its padding, and what the list draws there.
  before?: number
  /// What of an inverted list's far end, the top of the screen, isn't read: what lies over it (behind.tsx), or a fade.
  /// The same as `before` where the two ends are alike.
  over?: number
  /// Where every row is known before it is drawn: each one's top, from `before` on, and the end of the last.
  tops?: readonly number[]
  /// Holds a list on show at its place as rows come or go before the one being read, and as this changes, which says how
  /// those are drawn. Undefined where nothing does. Not while it scrolls, and not as a row is opened or grows.
  steady?: unknown
  /// What is opened from it is beside it. As this changes it has another width, and rows of the same height.
  beside?: boolean
  /// As its height alone changes, it keeps its offset and not the row at its top.
  fromStart?: boolean
  /// Where a row is, as it is laid out. Not with `tops`.
  onRow?(line: string, place: { y: number; height: number }): void
}

export function KeptList({ ref, lines, row, before = 0, over = before, tops, steady, beside, fromStart, onRow, onEndReached, onScroll, onScrollBeginDrag, onScrollEndDrag, onMomentumScrollBegin, onMomentumScrollEnd, onLayout, onContentSizeChange, ...rest }: KeptListProps): ReactNode {
  const list = useRef<FlatList<string>>(null)
  const drawn = useRef(new Map<string, Drawn>()).current
  const cells = useRef(new Map<string, { offsetTop: number }>()).current
  const onPage = useOnShow(), inPane = useContext(PaneShows)
  const shown = onPage && inPane
  const covered = useCovered()
  const spot = useContext(SpotHere), kept = useRef(spot)
  kept.current = spot
  /// Where it was when it was last made, as in another workspace's place (ov-2246): taken for a place that a turn must keep.
  const [had] = useState(() => spot?.had() ?? null)
  const now = useRef({ rows: null as unknown as Rows, covered, over, inverted: false, offset: null as number | null, total: 0, height: 0, width: 0, hidden: false, away: !shown, moving: false, was: { lines, steady, beside }, known: null as ReadonlyMap<string, number> | null, gave: -Infinity, stuck: [] as readonly number[], place: had && { line: had.line, through: had.into, into: 0, past: 0, lines: [had.line] } as Place | null, due: false, lately: [] as { until: number; place: Place | null }[], past: 0, wrap: null as number | null, holding: null as ReturnType<typeof setTimeout> | null, resting: !had, owed: false, turned: !!had, seeking: null as string | null, checking: null as ReturnType<typeof setTimeout> | null, frame: null as number | null, reading: null as ReturnType<typeof setTimeout> | null, onRow })
  /// Every row from the start to the ones in view stays made, from a turn until the person scrolls (ov-2176).
  const [whole, setWhole] = useState(!!had && !tops)
  /// As `due`, for what is drawn. Not for a place of `had`'s: a switch shows its first row at once.
  const [coming, setComing] = useState(false)
  const at = now.current
  const log = useMemo(() => listLog(rest.testID), [rest.testID])
  at.inverted = !!rest.inverted
  at.over = over
  at.onRow = onRow
  // React Native counts what is over the rows as the list's first cell.
  at.stuck = rest.stickyHeaderIndices?.map(cell => cell - (rest.ListHeaderComponent ? 1 : 0)) ?? []
  const known = useMemo(() => tops && new Map(lines.map((line, i) => [line, tops[i + 1] - tops[i]])), [lines, tops])
  at.rows = { lines, before, height: line => known ? known.get(line) : drawn.get(line)?.height,
    // As it is laid out this moment, which `onLayout` doesn't say in a browser. 0 is one that isn't shown, or the first, whose place is known.
    top: line => cells.get(line)?.offsetTop || undefined }

  /// Its place, for the next time its workspace comes on show.
  const keep = useCallback(() => kept.current?.keep(at.place && { line: at.place.line, into: at.place.through }), [at])
  /// The place at an offset: the row at the top of the view, below what covers it. An inverted list's top is its far edge.
  const take = useCallback((offset: number) => {
    at.offset = offset
    at.seeking = null
    at.past = Math.max(0, offset - (at.total - at.height))
    at.resting = at.inverted ? offset <= 2 : offset <= 2 - at.covered
    at.place = at.resting ? null : placeAt(at.rows, at.inverted ? offset + at.height - at.over : offset + at.covered)
    keep()
  }, [at, keep])
  /// Back to the place that stood before the scrolls of the last moment, which no finger made. A list that was at rest stays where it is.
  const stood = useCallback(() => {
    const since = performance.now() - STOOD_MS, was = at.lately.find(({ until }) => until > since)
    at.lately = []
    if (!was?.place) return
    log?.('undone', { from: at.place?.line ?? 'rest', to: was.place.line })
    Object.assign(at, { place: was.place, resting: false })
  }, [at, log])
  /// It is at the place it was given, or that is given up.
  const arrived = useCallback((how: string) => {
    if (!at.due) return
    log?.('no longer due', { how })
    at.due = false
    setComing(false)
  }, [at, log])
  const settle = useCallback(() => {
    if (!at.holding && !at.checking && (!at.due || at.away)) return
    if (!at.place) {
      // At rest, right under the header as it is now.
      if (!at.resting || at.inverted || !at.covered || at.hidden || at.moving) return
      at.offset = -at.covered
      list.current?.scrollToOffset({ offset: -at.covered, animated: false })
      return
    }
    const edge = edgeOf(at.rows, at.place)
    if (edge === null) return arrived('its row is gone')
    const first = at.inverted ? 0 : -at.covered
    // No further past the end than it was, once rows have gone from it.
    const last = at.total ? Math.max(first, at.total - at.height + at.past) : Infinity
    const wanted = Math.max(first, at.inverted ? edge + at.over - at.height : edge - at.covered), offset = Math.min(last, wanted)
    at.offset = offset
    log?.('put', { y: Math.round(offset), line: at.place.line, into: Math.round(at.place.into), of: Math.round(at.rows.height(at.place.line) ?? 0), last: Math.round(last) })
    list.current?.scrollToOffset({ offset, animated: false })
    // With every row drawn it can go no further, as where there is less to read after its place than there was.
    if (at.due && at.height && at.total && !at.hidden && drawnTo(at.rows, at.place) && (wanted <= last + 1 || allDrawn(at.rows, at.total))) arrived('it is there')
  }, [at, log, arrived])
  const keepWhole = useCallback(() => {
    if (!tops && at.place && at.rows.lines.indexOf(at.place.line) < MOST_WHOLE) setWhole(true)
  }, [at, tops])
  const release = useCallback(() => {
    if (at.holding) clearTimeout(at.holding)
    if (at.checking) clearTimeout(at.checking)
    if (at.frame !== null) cancelAnimationFrame(at.frame)
    if (at.reading) clearTimeout(at.reading)
    at.holding = at.checking = at.frame = at.reading = null
  }, [at])
  useEffect(() => release, [release])
  const hold = useCallback((wait = SETTLE_MS) => {
    release()
    at.holding = setTimeout(() => {
      at.frame = requestAnimationFrame(() => {
        at.frame = requestAnimationFrame(() => {
          // Its row isn't here since it was last made: it is at its start, until the row comes with the rest of them.
          if (at.place && at.offset === null && edgeOf(at.rows, at.place) === null) at.seeking = at.place.line
          settle()
          at.holding = at.frame = null
          // From a turn until the person scrolls.
          if (at.turned && wait === SETTLE_MS) at.checking = setTimeout(() => {
            settle()
            at.checking = null
          }, CHECK_MS)
        })
      })
    }, wait)
    settle()
  }, [at, release, settle])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it is made
  useLayoutEffect(() => { if (had) hold() }, [])
  useLayoutEffect(() => {
    if (!at.seeking || !lines.includes(at.seeking)) return
    at.seeking = null
    hold()
  }, [at, lines, hold])
  /// The place again, where rows that changed on show have moved another one there, once those before it are laid out.
  const again = useCallback(() => {
    if (at.place && at.offset !== null && !at.due && !at.holding && !at.checking && !at.reading && !at.away && !at.hidden && drawnTo(at.rows, at.place)) take(at.offset)
  }, [at, take])
  /// At its start, which is right under the header as it is now.
  const toRest = useCallback(() => {
    release()
    arrived('sent to its start')
    at.resting = true
    at.place = null
    at.lately = []
    keep()
    // One hidden, as under the page that this press of its tab closed, has its scroll back only as it has a size again.
    at.owed = at.hidden
    if (at.hidden || at.moving) return
    at.offset = -at.covered
    list.current?.scrollToOffset({ offset: -at.covered, animated: false })
  }, [at, release, arrived, keep])
  const top = useContext(ListTop), topped = useRef(top)
  useEffect(() => {
    if (topped.current === top) return
    topped.current = top
    if (Platform.OS !== 'ios' || SPLIT) toRest()
  }, [top, toRest])
  // Before anything below puts the list anywhere by it.
  useLayoutEffect(() => {
    const was = at.covered
    at.covered = covered
    if (was === covered || at.inverted) return
    // At rest by the height it had, or by the one the header has had since the list last moved.
    if (at.due) { if (!at.away) hold() }
    else if (at.resting && (at.holding || at.checking)) settle()
    else if (at.resting || (at.offset !== null && at.offset <= 2 - covered)) toRest()
    else if (at.holding || at.checking) settle()
    // On show it stays where it is, and what is at the top of the view is another line now, unless this is a turn.
    else if (at.offset !== null && !at.away && !at.hidden) {
      release()
      at.reading = setTimeout(() => {
        at.frame = requestAnimationFrame(() => {
          at.frame = requestAnimationFrame(() => {
            at.reading = at.frame = null
            if (at.offset !== null) take(at.offset)
          })
        })
      }, SETTLE_MS)
    }
  }, [at, covered, toRest, settle, hold, take, release])
  // First of all, as a turn: what is measured is this list's own, and the place is the one before it's.
  useLeft<Place>(rest.testID, () => {
    stood()
    log?.('taken down', { line: at.place?.line ?? 'rest' })
    return at.place
  }, useCallback((place: Place) => {
    log?.('given', { line: place.line })
    Object.assign(at, { place, resting: false, turned: true, due: true })
    keep()
    setComing(true)
    keepWhole()
    if (!at.away) hold()
  }, [at, keep, keepWhole, hold, log]), spot?.of)
  useLayoutEffect(() => { log?.('made') }, [log])
  // Before it is drawn. Where it scrolls as it goes, meanwhile and as it comes is the system's doing and not the person's.
  useLayoutEffect(() => {
    if (shown && at.away) {
      if (at.place) hold()
      else if (at.resting && at.covered) toRest()
    }
    if (!shown) release()
    at.away = !shown
  }, [at, shown, hold, release, toRest])
  // Before the place is read again, and before the system says it scrolled, as where the list got shorter.
  useLayoutEffect(() => {
    const { was, place } = at
    at.was = { lines, steady, beside }
    if (beside !== was.beside && tops && !at.away && !at.hidden && (place || at.resting)) {
      at.gave = performance.now()
      hold()
    }
    if (steady !== undefined && place && !at.away && !at.hidden && !at.moving && (steady !== was.steady || !sameBefore(place.line, was.lines, lines))) {
      if (steady !== was.steady) {
        at.turned = true
        keepWhole()
      }
      hold()
    }
  }, [at, lines, steady, beside, !tops, hold, keepWhole])
  // So are rows that are all another height than they were, by what is known of the one being read.
  useLayoutEffect(() => {
    const line = at.place?.line, was = line === undefined ? undefined : at.known?.get(line), is = line === undefined ? undefined : known?.get(line)
    at.known = known ?? null
    if (was === undefined || is === undefined || was === is || at.away || at.hidden) return
    at.turned = true
    hold()
  }, [at, known, hold])
  // Not as what covers the ends changes: in a turn that comes before the list's new size, and the offset is still the old one's.
  useLayoutEffect(again, [again, lines, known])
  useImperativeHandle(ref, () => {
    const goTo = (offset: number): void => {
      release()
      arrived('sent elsewhere')
      at.turned = false
      at.lately = []
      log?.('sent', { y: Math.round(offset) })
      take(offset)
      list.current?.scrollToOffset({ offset, animated: false })
    }
    const reveal = (line: string): void => {
      const to = revealAt(at.rows, line, { offset: at.offset ?? -at.covered, height: at.height, covered: at.covered, stuck: at.stuck })
      if (to !== null) goTo(to)
    }
    return { goTo, reveal, show: line => goTo(at.rows.lines.slice(0, Math.max(0, at.rows.lines.indexOf(line))).reduce((sum, each) => sum + (at.rows.height(each) ?? 0), 0)) }
  }, [at, release, take, arrived, log])

  /// `finger` is whether one made it, or its momentum.
  const scrolled = ({ nativeEvent: e }: Event, finger = at.moving): void => {
    log?.('scrolled', { y: Math.round(e.contentOffset.y), wide: Math.round(e.layoutMeasurement.width), by: finger ? 'a finger' : at.offset !== null && Math.abs(e.contentOffset.y - at.offset) <= 1 ? 'the app' : 'the system or a wheel', held: at.due ? 'due' : at.holding ? 'held' : at.checking ? 'checked' : 'no' })
    if (at.seeking && !at.moving && e.contentOffset.y <= 2) return
    // A size not heard of yet is a turn under way: this scroll is the list's own, not the person's.
    if (at.due || at.holding || at.hidden || at.away || !e.layoutMeasurement.width || Math.abs(e.layoutMeasurement.width - at.width) > 1) return
    // Where the list was put is no place that the person chose: turned, it may be short of the one it keeps.
    if (at.turned && at.place && at.offset !== null && Math.abs(e.contentOffset.y - at.offset) <= 1) return
    if (at.checking && (at.place || at.resting)) return settle()
    // The system's own, as its header changes. Where that leaves the list is read with the header's height.
    if (at.reading && !at.moving) { at.offset = e.contentOffset.y; return }
    at.turned = false
    const time = performance.now()
    at.lately = finger ? [] : [...at.lately.filter(({ until }) => until > time - STOOD_MS), { until: time, place: at.place }]
    take(e.contentOffset.y)
  }
  const laidOut = (event: LayoutChangeEvent): void => {
    const { width, height } = event.nativeEvent.layout
    log?.('laid out', { wide: Math.round(width), tall: Math.round(height) })
    // A browser's list with no size loses its scroll, so the place is put back when it has one again.
    if (!width || !height) at.hidden = true
    else {
      const taller = at.width !== 0 && height !== at.height
      const turned = at.hidden || (at.width !== 0 && width !== at.width) || (taller && !fromStart)
      if (width !== at.width) at.wrap = null
      // Its rows are as they were, and nothing is to be waited for but this.
      const gave = performance.now() - at.gave < SETTLE_MS
      if (at.width && width !== at.width && !gave) {
        stood()
        // What the system scrolled was kept as its place meanwhile.
        keep()
        at.turned = true
        keepWhole()
      }
      Object.assign(at, { width, height, hidden: false })
      if (at.owed) toRest()
      // At rest too, under a header: a Mac's window made wider or taller left it scrolled, its first rows under the header (ov-2305).
      if (turned && (at.place || (at.resting && at.covered && !at.inverted)) && !at.away) {
        at.turned ||= !at.place && !gave
        hold(gave ? GAVE_MS : SETTLE_MS)
      }
      // As it is put back, its foot has moved, and the row at its top stays.
      else if (taller && (at.holding || (at.due && !at.away))) hold(gave ? GAVE_MS : SETTLE_MS)
      // The place is another row's now. Where the list got shorter at its end, the system has moved it there.
      else if (taller && !turned && at.offset !== null && !at.checking && !at.away) take(Math.min(at.offset, Math.max(0, at.total - height)))
    }
    onLayout?.(event)
  }
  // The list's own box round each row, whose place is within all the rows.
  const [Cell] = useState(() => function Cell({ item, cellKey: _key, index: _index, onLayout: heard, ...box }: ViewProps & { item: string; cellKey: string; index: number }): ReactNode {
    const cell = useCallback((view: { offsetTop: number } | null) => {
      if (!view) return
      cells.set(item, view)
      // Made here, and not yet heard to be laid out: how far apart those are is the system's part (ov-2351).
      if (cells.size % 10 === 0) log?.('rows made', { so: cells.size })
      return () => { cells.delete(item) }
    }, [item])
    return <View {...box} ref={cell} onLayout={event => {
      const { y, width, height } = event.nativeEvent.layout
      // A row that draws nothing has a width. One with none is in a browser's hidden list.
      const was = drawn.get(item)
      if (width && (was?.height !== height || was.width !== width)) {
        const first = !was || Math.abs(was.width - width) > 1
        if (at.place?.line === item) at.place = resized(at.rows, at.place, was, { width, height }, at.inverted)
        for (const was of at.lately) if (was.place?.line === item) was.place = resized(at.rows, was.place, drawn.get(item), { width, height }, at.inverted)
        drawn.set(item, { width, height })
        // Rows go on being made for a while after a return, a few at a time: the place is held until the last of them.
        // One that wraps anew after that is the same turn, on a slow phone.
        if (first && (at.holding || at.checking || (at.due && !at.away) || (was && at.turned && at.place && !at.away && !at.hidden))) hold(performance.now() - at.gave < SETTLE_MS ? GAVE_MS : SETTLE_MS)
        else settle()
        // Rows of another width are a turn under way, which the list hears of after them: the place is still the one before it.
        at.wrap ??= width
        if (Math.abs(width - at.wrap) <= 1) again()
      }
      at.onRow?.(item, { y, height })
      heard?.(event)
    }} />
  })
  // What a row reads only near the screen (near.ts). React Native takes one function for the list's whole life.
  const [near] = useState(() => new Near())
  const [inView] = useState(() => ({ viewableItems }: { viewableItems: readonly { index?: number | null }[] }): void =>
    near.seen(at.rows.lines, viewableItems.flatMap(({ index }) => index ?? [])))
  const renderItem = useCallback(({ item, index }: { item: string; index: number }) => <NearRow.Provider value={{ near, line: item }}>{row(index)}</NearRow.Provider>, [row, near])
  const itemLayout = useCallback((_: unknown, index: number) => ({ index, offset: tops![index], length: (tops![index + 1] ?? tops![index]) - tops![index] }), [tops])
  /// The rows up to the place it is due at: what is read there is over those, in an inverted list. 0 where it needs them all.
  const upTo = coming && at.inverted && at.place ? enoughFor(lines, at.place) : 0
  const most = Math.max(FIRST_ROWS, upTo), part = upTo > 0 && most < lines.length
  const data = useMemo(() => part ? lines.slice(0, most) : lines, [lines, part, most])
  return (
    <FlatList scrollEventThrottle={16} {...rest} style={coming ? [rest.style, UNSEEN] : rest.style} ref={list} data={data} keyExtractor={keyOf} renderItem={renderItem} {...(tops ? { getItemLayout: itemLayout } : { CellRendererComponent: Cell })}
      // iOS takes a place above the first row, where a list rests under the header, only with this.
      scrollToOverflowEnabled={!rest.inverted}
      disableVirtualization={whole}
      // All of them at once, and nothing older is asked for meanwhile.
      {...part && { maxToRenderPerBatch: most }} onEndReached={part ? undefined : onEndReached}
      onViewableItemsChanged={inView} viewabilityConfig={IN_VIEW}
      onLayout={laidOut} onContentSizeChange={(wide, tall) => { at.total = tall; log?.('its rows', { tall: Math.round(tall) }); if (at.holding || (at.due && !at.away)) hold(); else settle(); onContentSizeChange?.(wide, tall) }}
      onScrollBeginDrag={event => { at.moving = true; at.turned = false; release(); arrived('a finger'); setWhole(false); onScrollBeginDrag?.(event) }}
      onScroll={event => { scrolled(event); onScroll?.(event) }}
      // Where it stopped, which a list that asks for fewer scrolls isn't sure to hear.
      onScrollEndDrag={event => { at.moving = false; scrolled(event, true); onScrollEndDrag?.(event) }}
      onMomentumScrollBegin={event => { at.moving = true; onMomentumScrollBegin?.(event) }}
      onMomentumScrollEnd={event => { const finger = at.moving; at.moving = false; scrolled(event, finger); onMomentumScrollEnd?.(event) }} />
  )
}

/// Whether every row is, and the list has heard that it is as long as they are.
const allDrawn = (rows: Rows, total: number): boolean => {
  let sum = rows.before
  for (const line of rows.lines) {
    const tall = rows.height(line)
    if (tall === undefined) return false
    sum += tall
  }
  // Each may be rounded.
  return total >= sum - rows.lines.length - 1
}

const UNSEEN = { opacity: 0 }
const keyOf = (line: string): string => line
