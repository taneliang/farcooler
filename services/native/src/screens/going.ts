/// Account's page, scrolled to what its devices point at (ov-2206, Devices.tsx): a new key's row, and what is said where a
/// row was. `covered` is what the header hides of the page's top, and `section` where the devices start in it.

import { useCallback, useRef, type ComponentRef } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollView } from 'react-native'

import { space } from '../shared/theme'

export function useGoing(covered: number) {
  const page = useRef<ComponentRef<typeof ScrollView>>(null)
  const top = useRef(0)
  const section = useRef(0)
  // Below iOS's header, which is over the page and which the scroll view's own sums leave out.
  const to = useCallback((y: number): number => section.current + y - covered - space['4'], [covered])
  const onFound = useCallback((y: number) => page.current?.scrollTo({ y: to(y) }), [to])
  // The row's button was in view when it was pressed, so what is said by it or in its place can only be above.
  const onSaid = useCallback((y: number) => { if (to(y) < top.current) onFound(y) }, [to, onFound])
  const onScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => { top.current = nativeEvent.contentOffset.y }, [])
  return { scroll: { ref: page, onScroll, scrollEventThrottle: 16 }, section, onFound, onSaid }
}
