/// Where a page is read on from as it is made again (ov-2285). Folding a display moves what is opened from one of the
/// system's stacks to the other (wiring/columns.tsx), which takes its page down and makes it anew in one go: without this
/// a ticket read half-way was then at its newest line. The page that goes leaves its place, and the one that comes in the
/// same moment takes it.
///
/// A place is a page's own, by its route: closed and opened again a ticket is another page, and starts as it always has.
/// And it is the item's that the page shows: another chosen beside the list has the same route (wiring/routes.ts), and
/// starts as it always has too. What is drawn of an item is made anew with the item, by its key, for a page that stays made
/// stays where it is scrolled.

import { NavigationRouteContext } from '@react-navigation/native'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { useSafeAreaFrame } from 'react-native-safe-area-context'

import { useCovered } from './header'
import { offsetOf, pagePlaceAt, type PagePlace, type Seen } from './page-place'

type Timer = ReturnType<typeof setTimeout>

/// How long a place waits for the page that takes it. The two are one commit of React's, and a list may be made a layout later.
const WAITS_MS = 1000
const left = new Map<string, { item: string; place: unknown }>()

/// `now` is the place as the page goes, null at rest. `take` is given it as the page is made again, before it is drawn.
/// `part` is which part of the route's item this shows, where it may show another.
export function useLeft<T extends object>(name: string | undefined, now: () => T | null, take: (place: T) => void, part = ''): void {
  const route = useContext(NavigationRouteContext)
  const id = route && name ? `${route.key} ${name}` : null
  const item = `${(route?.params as { id?: string } | undefined)?.id ?? ''} ${part}`
  const latest = useRef({ now, take })
  latest.current = { now, take }
  useLayoutEffect(() => {
    if (!id) return
    const was = left.get(id)
    left.delete(id)
    if (was?.item === item) latest.current.take(was.place as T)
    return () => {
      const place = latest.current.now()
      if (!place) return
      const mine = { item, place }
      left.set(id, mine)
      setTimeout(() => { if (left.get(id) === mine) left.delete(id) }, WAITS_MS)
    }
  }, [id, item])
}

/// How long a scroll that no finger made has to have stood, as the page or list changes shape, to be the person's: a wheel's, or a key's.
/// Between the system's and the page taken down for it the app draws the whole window anew: half a second was too short on a busy computer.
export const STOOD_MS = 1000
/// How long after its words were last laid out a page is still put at its place.
const SETTLE_MS = 600
/// Where it is read from is looked up once it has come to rest, and not at each step of a scroll.
const REST_MS = 100

interface Page { getInnerViewRef(): unknown; scrollTo(to: { y: number; animated: boolean }): void }
type Event = NativeSyntheticEvent<NativeScrollEvent>
interface Scrolls { onScroll(event: Event): void; onScrollBeginDrag(): void; onScrollEndDrag(event: Event): void; onMomentumScrollBegin(): void; onMomentumScrollEnd(event: Event): void; onContentSizeChange(width: number, height: number): void }

/// The same for a page of words in a plain ScrollView: it is read on from the same paragraph (page-place.ts), as it is made
/// again and as a window turned or resized wraps its words anew. Spread on the ScrollView whose ref is `page`. A list has
/// its rows to go by (kept-list.tsx).
///
/// - A place that was given waits for the page's first size, however late that is: a busy computer laid the page out more than a
///   second after making it, and it was at its start (ov-2348).
/// - The system may scroll a page as it resizes its views, before the app hears of the new size. So a scroll that no finger
///   made doesn't move the place in the last second before the page changes width or is taken down, as in a list (ov-2341).
/// - Both at once: that second ends as the app first hears of the window's new width, and not as the page's own comes, which
///   may be much later. And it is a timer's, which can't run out while the app is busy drawing the window anew.
export function useLeftScroll(name: string, page: RefObject<Page | null>, part?: string): Scrolls {
  const covered = useCovered()
  const at = useRef({ covered, y: 0, width: 0, place: null as PagePlace | null, content: null as Seen | null, finger: false, lately: [] as { place: PagePlace | null }[], resting: null as Timer | null, holding: null as Timer | null }).current
  at.covered = covered
  const { stood, hold, ...scrolls } = useMemo(() => {
    const stop = (which: 'resting' | 'holding'): void => { if (at[which]) clearTimeout(at[which]); at[which] = null }
    const look = (): void => {
      if (!at.resting) return
      stop('resting')
      // At rest it has no place, and stays at its start.
      at.place = at.content && at.y + at.covered > 2 ? pagePlaceAt(at.content, at.y + at.covered) : null
    }
    /// Back to the place that stood before the scrolls of the last moment. The start is none: a page that was there stays where it is.
    const stood = (): void => {
      look()
      const was = at.lately.find(({ place }) => place)
      at.lately = []
      if (was) at.place = was.place
    }
    const hold = (ms: number): void => { stop('resting'); stop('holding'); at.holding = setTimeout(() => { at.holding = null }, ms) }
    const scrolled = ({ nativeEvent: { contentOffset: { y }, layoutMeasurement: view } }: Event): void => {
      // While it is put back, where it is meanwhile is the system's doing. The same goes for a width whose words aren't laid
      // out yet: a page about to be taken down is squeezed first, and a browser scrolls it to follow its words.
      if (at.holding || Math.abs(view.width - at.width) > 2) return
      if (at.finger) at.lately = []
      else if (y !== at.y) {
        const before = { place: at.place }
        at.lately.push(before)
        setTimeout(() => { at.lately = at.lately.filter(each => each !== before) }, STOOD_MS)
      }
      at.y = y
      at.content = (page.current?.getInnerViewRef() ?? null) as Seen | null
      stop('resting')
      at.resting = setTimeout(look, REST_MS)
    }
    /// Where a finger, or its momentum, left it is the person's place at once: the system may scroll it right after.
    const ended = (event: Event): void => { scrolled(event); look(); at.finger = false }
    return {
      stood, hold,
      onScroll: scrolled,
      onScrollBeginDrag: () => { at.finger = true; stop('holding') },
      onScrollEndDrag: ended,
      onMomentumScrollBegin: () => { at.finger = true },
      onMomentumScrollEnd: ended,
      onContentSizeChange: (width: number, height: number) => {
        // Out of sight it may have no size, and is as wide as it was once it is back.
        if (!width || !height) return
        // The first size is another too: a page that has a place by then was given it.
        const other = Math.abs(width - at.width) > 1
        if (other && at.width) stood()
        at.width = width
        if (!at.place || !(other || at.holding)) return
        hold(SETTLE_MS)
        const content = page.current?.getInnerViewRef() as Seen | null | undefined
        if (!content) return
        at.y = offsetOf(content, at.place) - at.covered
        page.current?.scrollTo({ y: at.y, animated: false })
      },
    }
  }, [at, page])
  // On iOS the two may come apart, either first (room.ts). A scroll between them is the system's too.
  const window = useWindowDimensions().width, frame = useSafeAreaFrame().width
  useLayoutEffect(stood, [stood, window, frame])
  useLeft<PagePlace>(name, () => { stood(); return at.place }, place => { at.place = place }, part)
  useEffect(() => () => { for (const timer of [at.resting, at.holding]) if (timer) clearTimeout(timer) }, [at])
  return scrolls
}
