/// The one list for rows, threads and activity (ARCHITECTURE.md, "Lists"):
/// only the rows in view and `overscan` px around them are in the DOM.
///
/// - `rowHeight` set: every row is that tall (Board, Needs you, Plan,
///   Landings rows: 36 px on desktop by ov-1751). Nothing is measured.
/// - `rowHeight` unset: rows are drawn, measured and only then put in place,
///   all in the same commit, so the first frame that shows a row has it and
///   its neighbours where they belong. The list writes their positions and its
///   own height to the DOM itself: they follow from the measurements, and a
///   second render to place them would double the task that draws a scroll
///   step (ov-1824). One ResizeObserver hears the drawn rows that change
///   later, and the rows below move. A row measured above the view moves the
///   scroll position by the same amount, so the rows you read don't jump.
/// - `anchor="bottom"` (threads): opens at the newest row and stays there
///   while new rows arrive, unless you scrolled up; rows paged in at the
///   start (`onNearStart`) keep the view where it was.
/// - The keyboard: one tab stop. J / K (and the arrows, Home, End, Page Up,
///   Page Down) move the active row through all `count` rows, drawn or not;
///   the list scrolls to it and draws it, and `aria-activedescendant`
///   names it. Enter opens it. The active row is held by its key
///   (`activeKey`) and found again each render, so it stays on the same
///   entity when rows are added, dropped or paged in above it.
/// - `pin` (the Board): the head of the group being read stays at the top.

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react'

import { indexOfKey } from './active'
import { Extent } from './extent'

export interface VirtualListProps {
  /// The list's accessible name.
  label: string
  count: number
  keyOf(index: number): string
  row(index: number, active: boolean): ReactNode
  /// Rows' one height in px, when they have one.
  rowHeight?: number
  /// A row's height until it is measured, when they don't.
  estimate?: number
  anchor?: 'top' | 'bottom'
  /// The keyboard's row, by its `keyOf` key, or null.
  activeKey: string | null
  onActive(key: string, index: number): void
  onOpen?(index: number): void
  /// The view is within a screen of the first row: page older rows in.
  onNearStart?(): void
  /// The view is within a screen of the last row: page the next rows in
  /// (a Board tab read a page at a time).
  onNearEnd?(): void
  /// Where the next page starts, or null when there is none. With it, the
  /// end is checked after layout too: a list that doesn't fill its view
  /// never scrolls, so it asks here, again each time the rows, the height or
  /// this changes, until the view is full or there is no more.
  nextPage?: string | null
  /// For a list of `rowHeight` rows: the group the row `top` is in, whose head
  /// stays at the list's top once it has scrolled, until the next group
  /// pushes it out. A copy, hidden from a screen reader, which has the head
  /// in its place in the list.
  pin?(top: number): { head: ReactNode; from: number; to: number } | null
  /// Rows drawn beyond each edge of the view, in px.
  overscan?: number
  className?: string
  /// For the rows' element ids, which `aria-activedescendant` names.
  idPrefix: string
  /// -1 when something around the list is the tab stop and the list is
  /// reached with the arrows (the sidebar's roving stop). Default 0.
  tabIndex?: 0 | -1
  /// The keyboard went past the first row (-1) or the last (1): the list
  /// has nowhere further to go, so the caller may move focus on.
  onEdge?(direction: -1 | 1): void
  /// The list's scroll container, so a caller can focus it.
  listRef?: Ref<HTMLDivElement>
  /// Called with the list's own focus, so a caller can note it.
  onFocus?(): void
  /// This is where F6 puts focus when it enters the list's region (the
  /// frame's `data-entry`): a screen's one main list, or a thread.
  entry?: boolean
}

const KEYS: Readonly<Record<string, (active: number, count: number, page: number) => number>> = Object.freeze({
  j: (a, n) => Math.min(n - 1, a + 1),
  ArrowDown: (a, n) => Math.min(n - 1, a + 1),
  k: a => Math.max(0, a - 1),
  ArrowUp: a => Math.max(0, a - 1),
  Home: () => 0,
  End: (_a, n) => n - 1,
  PageDown: (a, n, page) => Math.min(n - 1, a + page),
  PageUp: (a, _n, page) => Math.max(0, a - page),
})

export function VirtualList(props: VirtualListProps): ReactNode {
  const { count, keyOf, rowHeight, anchor = 'top', activeKey, overscan = 400 } = props
  const scroller = useRef<HTMLDivElement | null>(null)
  const hold = useCallback((node: HTMLDivElement | null) => {
    scroller.current = node
    const out = props.listRef
    if (typeof out === 'function') out(node)
    else if (out) (out as { current: HTMLDivElement | null }).current = node
  }, [props.listRef])
  const extent = useMemo(() => new Extent(rowHeight ?? null, props.estimate ?? rowHeight ?? 40), [rowHeight, props.estimate])
  /// The scroll position and height last read from the DOM. A ref, so that reading the position a render already drew
  /// for (a page of history, a new row at the bottom) costs no second render.
  const view = useRef({ top: 0, height: 0 })
  /// A scroll asked for the next draw.
  const scrolled = useRef(false)
  /// The list has been laid out with rows to show, so `view` holds its height (0 when it is hidden).
  const laidOut = useRef(false)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  /// Bottom-anchored and at the bottom: new rows keep it there.
  const stuck = useRef(anchor === 'bottom')
  const first = useRef<{ key: string | null; count: number }>({ key: null, count: 0 })
  /// A measured list's keys when its rows last changed, and the `keyOf` that gave them: what its heights belong to.
  const keys = useRef<readonly string[]>([])
  const keysOf = useRef<VirtualListProps['keyOf'] | null>(null)
  /// Where the active row was last render: the first place to look for it,
  /// and the fallback when its key has gone.
  const lastActive = useRef(-1)
  const active = indexOfKey(activeKey, count, keyOf, lastActive.current)

  // Rows added at the start since the last render (history paged in).
  let shift = 0
  const was = first.current
  if (was.key !== null && count > was.count && count > 0 && keyOf(0) !== was.key) {
    const at = count - was.count
    if (at > 0 && at < count && keyOf(at) === was.key) shift = at
  }
  if (rowHeight === undefined) {
    // A measured list carries its heights by key, so rows that moved keep theirs. Its rows may have changed with the
    // count the same (one left as another came): the screen's `keyOf` is new whenever its rows are.
    if (extent.length !== count || keysOf.current !== keyOf) {
      const next = Array.from({ length: count }, (_, i) => keyOf(i))
      extent.remap(keys.current, next)
      keys.current = next
      keysOf.current = keyOf
    }
  } else if (extent.length !== count) extent.resize(count, shift)

  // React draws a scroll in a later task, and the list may have scrolled on by then: drawn for the position the event
  // told, every row would be drawn again for the new one in the same task (ov-1824). Nothing has changed the DOM since
  // the last frame, so this read costs no layout.
  if (scrolled.current && scroller.current) view.current = { ...view.current, top: scroller.current.scrollTop }
  // Draw for where the effect below is about to scroll to, not for where the view was: rows drawn for the old position
  // would be laid out and thrown away in the same task (ov-1824).
  // A list not yet laid out doesn't know its height. One of fixed rows draws for the window's, which it can't be taller
  // than, so the first rows fill whatever height it turns out to have: the effect below finds them whole and doesn't
  // draw them again in the same task (ov-1834). A measured list's rows are measured first, so it waits for its height.
  const guess = !laidOut.current && !view.current.height && rowHeight !== undefined && typeof window !== 'undefined' ? window.innerHeight : 0
  const height = guess || view.current.height
  const top = stuck.current ? Math.max(0, extent.total - height)
    : shift > 0 ? view.current.top + extent.offsetOf(shift) : view.current.top
  /// Rows mounted since the last commit's effect, not measured yet.
  const fresh = useRef<HTMLDivElement[]>([])
  const { start, end } = extent.window(top, height, overscan)
  /// The rows the last commit drew: `[start, end)`, and the height guessed for them (0 when it was the view's).
  const drawn = useRef({ start, end, guess })
  /// Where each drawn row of a measured list was last put.
  const spots = useRef(new WeakMap<Element, number>())
  const tall = useRef(-1)

  /// Make a measured list as tall as its rows, and put each drawn row in its place. React doesn't own these two styles.
  const arrange = useCallback((node: HTMLDivElement): void => {
    const space = node.firstElementChild as HTMLElement
    if (tall.current !== extent.total) {
      tall.current = extent.total
      space.style.height = `${extent.total}px`
    }
    for (const row of space.children as HTMLCollectionOf<HTMLElement>) {
      const at = extent.offsetOf(Number(row.dataset.index))
      if (spots.current.get(row) === at) continue
      spots.current.set(row, at)
      row.style.transform = `translateY(${at}px)`
    }
  }, [extent])

  /// Take the heights of drawn rows and put every row in its place. Rows above the view move the scroll position with
  /// them. Returns whether any row moved.
  const place = useCallback((node: HTMLDivElement, rows: readonly (readonly [HTMLElement, number])[]): boolean => {
    const topRow = extent.indexAt(node.scrollTop)
    let moved = false
    let above = 0
    for (const [row, height] of rows) {
      const index = Number(row.dataset.index)
      const was = extent.heightOf(index)
      if (!extent.measure(index, height)) continue
      moved = true
      if (index < topRow) above += height - was
    }
    if (!moved) return false
    arrange(node)
    if (above && !stuck.current) node.scrollTop += above
    return true
  }, [extent, arrange])

  /// Read where the view is now, and how much of it and the overscan around it the rows drawn fill. They fall short when
  /// rows measured shorter than their estimate, or the browser didn't take a position. It rounds one to device pixels, so
  /// a few px short of the overscan is whole: drawing again wouldn't fill them. A list of no height shows nothing to fill:
  /// it keeps the position it had, which a hidden list reads as 0 and the render didn't draw for, and drawing again for
  /// it would only find it short again (React error 185). The ResizeObserver below draws it when it has a height.
  const look = useCallback((node: HTMLDivElement, height: number): 'whole' | 'most' | 'short' => {
    if (stuck.current) node.scrollTop = extent.total - height
    if (!height) {
      view.current = { top: view.current.top, height }
      return 'whole'
    }
    // Rows drawn for a guess fill any height up to it; the ones past the view go with the next draw.
    const resized = drawn.current.guess ? height > drawn.current.guess : height !== view.current.height
    view.current = { top: node.scrollTop, height }
    const filled = (margin: number): boolean => {
      const need = extent.window(view.current.top, height, margin)
      return need.start >= drawn.current.start && need.end <= drawn.current.end
    }
    return resized || !filled(overscan / 4) ? 'short' : filled(overscan - 8) ? 'whole' : 'most'
  }, [extent, overscan])
  /// The last commit left the far part of the overscan to draw.
  const most = useRef(false)

  useLayoutEffect(() => {
    const node = scroller.current
    if (!node) return
    first.current = { key: count ? keyOf(0) : null, count }
    lastActive.current = active
    scrolled.current = false
    drawn.current = { start, end, guess }
    if (count) laidOut.current = true
    const rows = fresh.current
    fresh.current = []
    // Before anything moves the scroll position, which the list has to be tall enough to take; and before the rows are
    // measured, so that a commit whose rows all have their heights already is laid out once.
    if (rowHeight === undefined) arrange(node)
    // No rows: nothing to fill, so nothing is read. A list that shows before its rows (a screen's first paint, behind its
    // loading rows) forces no layout of its own; the commit that brings the rows lays it out once (ov-1834).
    if (!count) {
      most.current = false
      return
    }
    const height = node.clientHeight
    if (shift > 0 && !stuck.current) node.scrollTop += extent.offsetOf(shift)
    // Layout is clean here, read for `clientHeight` above. A row of no height is hidden (so is every row of a display:none
    // list) or empty: not measured, and the observer reports it when it has one. A list squeezed to 0 px still lays its
    // rows out, and they are measured: their size never changes again, so nothing would report them later.
    const heights = rows.map(row => [row, row.getBoundingClientRect().height] as const).filter(([, px]) => px > 0)
    place(node, heights)
    const fill = look(node, height)
    most.current = fill === 'most'
    // From a layout effect, this draws before the frame is painted.
    if (fill === 'short') redraw()
  })
  // The far part of the overscan, which nobody sees yet: after the commit, and so drawn in a task of its own.
  useEffect(() => {
    if (!most.current) return
    most.current = false
    redraw()
  })

  const { nextPage, onNearEnd } = props
  useLayoutEffect(() => {
    const node = scroller.current
    if (!node || !nextPage || !onNearEnd) return
    // With no rows a page is needed whatever the height (the list may have none yet).
    if (count && (!node.clientHeight || extent.indexAt(node.scrollTop + 2 * node.clientHeight) < count - 1)) return
    onNearEnd()
  }, [count, view.current.height, nextPage, onNearEnd, extent])

  // A taller window shows more rows, with no scroll and no new render to say so. A hidden list draws nothing: it keeps
  // its rows and its position, and the height held here makes it look at both again when it shows.
  useLayoutEffect(() => {
    const node = scroller.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => {
      const height = node.clientHeight
      if (view.current.height === height) return
      view.current = { top: height ? node.scrollTop : view.current.top, height }
      if (height) redraw()
    })
    watch.observe(node)
    return () => watch.disconnect()
  }, [])

  // One observer for every drawn row of a measured list.
  const observer = useMemo(() => {
    if (rowHeight !== undefined || typeof ResizeObserver === 'undefined') return null
    return new ResizeObserver(entries => {
      const node = scroller.current
      if (!node) return
      const height = node.clientHeight
      // A row scrolled out was unmounted: the observer reports it as 0 px. Every row of a display:none list reports 0 px
      // too, which isn't its height: they report again, with it, when the list shows.
      const rows = entries.filter(entry => entry.target.isConnected)
        .map(entry => [entry.target as HTMLElement, entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight] as const)
        .filter(([, px]) => px > 0)
      // A row opened in a list that keeps to its bottom: what it shows comes up into view, but its own line never goes
      // past the top, or what was pressed would be gone and the end of what it opened would be all there is.
      const top = node.scrollTop
      const opened = stuck.current ? rows.find(([row, px]) => {
        const index = Number(row.dataset.index)
        return px > extent.heightOf(index) && extent.offsetOf(index) >= top && row.querySelector('[aria-expanded="true"]')
      }) : undefined
      const moved = place(node, rows)
      const at = opened ? extent.offsetOf(Number(opened[0].dataset.index)) : Infinity
      if (at < extent.total - height) {
        stuck.current = false
        node.scrollTop = at
      }
      if ((moved || height !== view.current.height) && look(node, height) !== 'whole') redraw()
    })
  }, [rowHeight, place, look])
  useLayoutEffect(() => () => observer?.disconnect(), [observer])
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (!node || !observer) return
    fresh.current.push(node)
    observer.observe(node)
    return () => observer.unobserve(node)
  }, [observer])

  const onScroll = (): void => {
    const node = scroller.current!
    const top = node.scrollTop
    stuck.current = anchor === 'bottom' && top + node.clientHeight >= extent.total - 2
    const height = node.clientHeight
    if (view.current.top !== top || view.current.height !== height) {
      view.current = { top, height }
      scrolled.current = true
      redraw()
    }
    if (props.onNearStart && extent.indexAt(top) < 20) props.onNearStart()
    if (props.onNearEnd && extent.indexAt(top + 2 * node.clientHeight) >= count - 1) props.onNearEnd()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || !count) return
    // A field in a row takes its own keys: a J typed there is a letter.
    if ((event.target as HTMLElement).closest('textarea, input')) return
    // Enter on a link or a button of the active row presses it: it is the row's own tab stop.
    const pressed = (event.target as HTMLElement).closest('a, button')?.closest<HTMLElement>('[data-index]')
    if (event.key === 'Enter' && pressed && Number(pressed.dataset.index) === active) {
      if (event.repeat) event.preventDefault()
      return
    }
    if (event.key === 'Enter' && active >= 0) {
      // Once for a held key: the Enter that pressed a button or sent a reply may still be down.
      if (!event.repeat) props.onOpen?.(active)
      event.preventDefault()
      return
    }
    const move = KEYS[event.key]
    if (!move) return
    event.preventDefault()
    const node = scroller.current!
    const page = Math.max(1, Math.floor(node.clientHeight / (rowHeight ?? props.estimate ?? 40)))
    const next = move(Math.max(0, active), count, page)
    if (next === Math.max(0, active) && props.onEdge && (event.key === 'j' || event.key === 'k' || event.key.startsWith('Arrow'))) {
      props.onEdge(event.key === 'j' || event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    // A row above comes up to the pinned head's foot, not behind it.
    const under = props.pin && rowHeight ? rowHeight : 0
    const top = Math.max(0, extent.reveal(next, node.scrollTop + under, node.clientHeight - under) - under)
    if (top !== node.scrollTop) {
      node.scrollTop = top
      // Drawn for where it is now, the pinned head too: the scroll's own event finds nothing left to draw.
      view.current = { ...view.current, top: node.scrollTop }
      redraw()
    }
    stuck.current = anchor === 'bottom' && next === count - 1
    props.onActive(keyOf(next), next)
  }

  const rows: ReactNode[] = []
  const draw = (index: number): void => {
    rows.push(
      <div
        key={keyOf(index)}
        id={`${props.idPrefix}-${index}`}
        role="option"
        aria-selected={index === active}
        data-index={index}
        className="v-row"
        ref={rowHeight === undefined ? measure : undefined}
        style={rowHeight === undefined ? undefined : { transform: `translateY(${extent.offsetOf(index)}px)`, height: rowHeight }}
      >
        {props.row(index, index === active)}
      </div>,
    )
  }
  // The active row is always drawn, so the name the list gives it exists.
  if (active >= 0 && active < start) draw(active)
  for (let i = start; i < end; i++) draw(i)
  if (active >= end && active < count) draw(active)

  const pinned = props.pin && count && top > 0 ? props.pin(extent.indexAt(top)) : null
  return (
    <div
      ref={hold}
      className={['v-list', props.className].filter(Boolean).join(' ')}
      role="listbox"
      aria-label={props.label}
      aria-activedescendant={active >= 0 && active < count ? `${props.idPrefix}-${active}` : undefined}
      tabIndex={props.tabIndex ?? 0}
      data-entry={props.entry || undefined}
      onFocus={props.onFocus}
      onScroll={onScroll}
      onKeyDown={onKeyDown}
    >
      <div className="v-space" style={rowHeight === undefined ? undefined : { height: extent.total }}>
        {rows}
        {pinned && (
          <div className="v-pin" aria-hidden style={{ top: extent.offsetOf(pinned.from), height: extent.offsetOf(pinned.to) - extent.offsetOf(pinned.from) }}>
            <div style={{ height: rowHeight }}>{pinned.head}</div>
          </div>
        )}
      </div>
    </div>
  )
}
