/// The same under iOS's header (ov-2091). React Native keeps a head at the list's own top, which is behind the header,
/// so what it counts from is moved down by the header's height, as tall as its title leaves it at each moment.

import { useAnimatedHeaderHeight } from '@react-navigation/native-stack'
import { useContext, useMemo, type ComponentProps, type ComponentType, type Ref } from 'react'
import { Animated, type ScrollView } from 'react-native'
// @ts-expect-error React Native ships no types for it, though a list takes one of ours in its place.
import RNStickyHeader from 'react-native/Libraries/Components/ScrollView/ScrollViewStickyHeader'

import { useClearOfHeader } from './header'
import { Scrolled } from './scrolled'

interface Props { ref?: Ref<unknown>; scrollAnimatedValue: Animated.Value }
const Sticky = RNStickyHeader as ComponentType<Omit<Props, 'scrollAnimatedValue'> & { scrollAnimatedValue: unknown }>

function Head({ scrollAnimatedValue, ...props }: Props) {
  const header = useAnimatedHeaderHeight()
  // With a line of ours over the list, that has left the header's height already.
  const clear = useClearOfHeader()
  // React Native's scroll value is 0 until the list says it scrolled, and at rest under the header it is minus the
  // header's height. A Mac's list says nothing at rest, so its first head was drawn that far down, over its own rows
  // (ov-2280). Until then the value alone is right: nothing is stuck.
  const scrolled = useContext(Scrolled)
  const from = useMemo(() => clear || !scrolled ? scrollAnimatedValue : Animated.add(scrollAnimatedValue, header), [clear, scrolled, scrollAnimatedValue, header])
  return <Sticky {...props} scrollAnimatedValue={from} />
}
export const StickyHead = Head as unknown as ComponentProps<typeof ScrollView>['StickyHeaderComponent']
