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
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native'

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

/// How long after its words were last laid out a page is still put at its place.
const SETTLE_MS = 600
/// Where it is read from is looked up once it has come to rest, and not at each step of a scroll.
const REST_MS = 100

interface Page { getInnerViewRef(): unknown; scrollTo(to: { y: number; animated: boolean }): void }
interface Scrolls { onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void; onScrollBeginDrag(): void; onContentSizeChange(width: number, height: number): void }

/// The same for a page of words in a plain ScrollView: it is read on from the same paragraph (page-place.ts), as it is made
/// again and as a window turned or resized wraps its words anew. Spread on the ScrollView whose ref is `page`. A list has
/// its rows to go by (kept-list.tsx).
export function useLeftScroll(name: string, page: RefObject<Page | null>, part?: string): Scrolls {
  const covered = useCovered()
  const at = useRef({ covered, y: 0, width: 0, place: null as PagePlace | null, content: null as Seen | null, resting: null as Timer | null, holding: null as Timer | null }).current
  at.covered = covered
  const { look, hold, ...scrolls } = useMemo(() => {
    const stop = (which: 'resting' | 'holding'): void => { if (at[which]) clearTimeout(at[which]); at[which] = null }
    const look = (): void => {
      if (!at.resting) return
      stop('resting')
      // At rest it has no place, and stays at its start.
      at.place = at.content && at.y + at.covered > 2 ? pagePlaceAt(at.content, at.y + at.covered) : null
    }
    const hold = (ms: number): void => { stop('resting'); stop('holding'); at.holding = setTimeout(() => { at.holding = null }, ms) }
    return {
      look, hold,
      onScroll: ({ nativeEvent: { contentOffset: { y }, layoutMeasurement: view } }: NativeSyntheticEvent<NativeScrollEvent>) => {
        // While it is put back, where it is meanwhile is the system's doing. The same goes for a width whose words aren't laid
        // out yet: a page about to be taken down is squeezed first, and a browser scrolls it to follow its words.
        if (at.holding || Math.abs(view.width - at.width) > 2) return
        at.y = y
        at.content = (page.current?.getInnerViewRef() ?? null) as Seen | null
        stop('resting')
        at.resting = setTimeout(look, REST_MS)
      },
      onScrollBeginDrag: () => stop('holding'),
      onContentSizeChange: (width: number, height: number) => {
        // Out of sight it may have no size, and is as wide as it was once it is back.
        if (!width || !height) return
        const other = at.width > 0 && Math.abs(width - at.width) > 1
        at.width = width
        if (!at.place || !(other || at.holding)) return
        hold(SETTLE_MS)
        const content = page.current?.getInnerViewRef() as Seen | null | undefined
        if (content) page.current?.scrollTo({ y: offsetOf(content, at.place) - at.covered, animated: false })
      },
    }
  }, [at, page])
  useLeft<PagePlace>(name, () => { look(); return at.place }, place => { at.place = place; hold(WAITS_MS) }, part)
  useEffect(() => () => { for (const timer of [at.resting, at.holding]) if (timer) clearTimeout(timer) }, [at])
  return scrolls
}
