/// The one list for rows, threads and activity (ARCHITECTURE.md, "Lists"):
/// only the rows in view and `overscan` px around them are in the DOM.
///
/// - `rowHeight` set: every row is that tall (Board, Needs you, Plan,
///   Landings rows: 36 px on desktop by ov-1751). Nothing is measured.
/// - `rowHeight` unset: rows are drawn at `estimate` and measured in the same
///   commit, so the first frame that shows a row has it and its neighbours in
///   place; one ResizeObserver hears the drawn rows that change later, and the
///   rows below move. A row measured above the view
///   moves the scroll position by the same amount, so the rows you read
///   don't jump.
/// - `anchor="bottom"` (threads): opens at the newest row and stays there
///   while new rows arrive, unless you scrolled up; rows paged in at the
///   start (`onNearStart`) keep the view where it was.
/// - The keyboard: one tab stop. J / K (and the arrows, Home, End, Page Up,
///   Page Down) move the active row through all `count` rows, drawn or not;
///   the list scrolls to it and draws it, and `aria-activedescendant`
///   names it. Enter opens it. The active row is held by its key
///   (`activeKey`) and found again each render, so it stays on the same
///   entity when rows are added, dropped or paged in above it.

import { useCallback, useLayoutEffect, useMemo, useReducer, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react'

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
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  /// Bottom-anchored and at the bottom: new rows keep it there.
  const stuck = useRef(anchor === 'bottom')
  const first = useRef<{ key: string | null; count: number }>({ key: null, count: 0 })
  /// A measured list's keys when its count last changed: what its heights belong to.
  const keys = useRef<readonly string[]>([])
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
  if (extent.length !== count) {
    // A measured list carries its heights by key, so rows that moved keep theirs; a fixed one has nothing to carry.
    if (rowHeight === undefined) {
      const next = Array.from({ length: count }, (_, i) => keyOf(i))
      extent.remap(keys.current, next)
      keys.current = next
    } else extent.resize(count, shift)
  }

  // Draw for where the effect below is about to scroll to, not for where the view was: rows drawn for the old position
  // would be laid out and thrown away in the same task (ov-1824).
  const top = stuck.current ? Math.max(0, extent.total - view.current.height)
    : shift > 0 ? view.current.top + extent.offsetOf(shift) : view.current.top
  /// Rows mounted since the last commit's effect, not measured yet.
  const fresh = useRef<HTMLDivElement[]>([])
  const { start, end } = extent.window(top, view.current.height, overscan)

  /// Take the heights of drawn rows. Returns whether any row moved; rows above the view move the scroll position with them.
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
    if (above && !stuck.current) node.scrollTop += above
    return moved
  }, [extent])

  useLayoutEffect(() => {
    const node = scroller.current
    if (!node) return
    first.current = { key: count ? keyOf(0) : null, count }
    lastActive.current = active
    const height = node.clientHeight
    if (shift > 0 && !stuck.current) node.scrollTop += extent.offsetOf(shift)
    // Layout is clean here, read for `clientHeight` above. A row or a list of no height is hidden or empty: not measured.
    const rows = fresh.current
    fresh.current = []
    const moved = rows.length > 0 && height > 0 && place(node, rows.map(row => [row, row.getBoundingClientRect().height] as const).filter(([, px]) => px > 0))
    // Rows that moved are drawn again at once, and the list is only then as tall as `extent.total` says.
    if (stuck.current && !moved) node.scrollTop = extent.total - height
    const was = view.current
    const now = { top: node.scrollTop, height }
    view.current = now
    // The browser rounds a position to whole device pixels: within a pixel of `top`, the rows drawn are the right ones.
    if (moved || now.height !== was.height || (now.top !== was.top && Math.abs(now.top - top) > 1)) redraw()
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
      // A row scrolled out was unmounted: the observer reports it as 0 px.
      const rows = entries.filter(entry => entry.target.isConnected)
        .map(entry => [entry.target as HTMLElement, entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight] as const)
      if (place(node, rows)) redraw()
    })
  }, [rowHeight, place])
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
      redraw()
    }
    if (props.onNearStart && extent.indexAt(top) < 20) props.onNearStart()
    if (props.onNearEnd && extent.indexAt(top + 2 * node.clientHeight) >= count - 1) props.onNearEnd()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || !count) return
    if (event.key === 'Enter' && active >= 0) {
      props.onOpen?.(active)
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
    const top = extent.reveal(next, node.scrollTop, node.clientHeight)
    if (top !== node.scrollTop) node.scrollTop = top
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
        style={{ transform: `translateY(${extent.offsetOf(index)}px)`, height: rowHeight }}
      >
        {props.row(index, index === active)}
      </div>,
    )
  }
  // The active row is always drawn, so the name the list gives it exists.
  if (active >= 0 && active < start) draw(active)
  for (let i = start; i < end; i++) draw(i)
  if (active >= end && active < count) draw(active)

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
      <div className="v-space" style={{ height: extent.total }}>{rows}</div>
    </div>
  )
}
