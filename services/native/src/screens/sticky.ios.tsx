/// The same under iOS's header (ov-2091). React Native keeps a head at the list's own top, which is behind the header,
/// so what it counts from is moved down by the header's height, as tall as its title leaves it at each moment.

import { useAnimatedHeaderHeight } from '@react-navigation/native-stack'
import { useMemo, type ComponentProps, type ComponentType, type Ref } from 'react'
import { Animated, type ScrollView } from 'react-native'
// @ts-expect-error React Native ships no types for it, though a list takes one of ours in its place.
import RNStickyHeader from 'react-native/Libraries/Components/ScrollView/ScrollViewStickyHeader'

import { useClearOfHeader } from './header'

interface Props { ref?: Ref<unknown>; scrollAnimatedValue: Animated.Value }
const Sticky = RNStickyHeader as ComponentType<Omit<Props, 'scrollAnimatedValue'> & { scrollAnimatedValue: unknown }>

function Head({ scrollAnimatedValue, ...props }: Props) {
  const header = useAnimatedHeaderHeight()
  // With a line of ours over the list, that has left the header's height already.
  const clear = useClearOfHeader()
  const from = useMemo(() => clear ? scrollAnimatedValue : Animated.add(scrollAnimatedValue, header), [clear, scrollAnimatedValue, header])
  return <Sticky {...props} scrollAnimatedValue={from} />
}
export const StickyHead = Head as unknown as ComponentProps<typeof ScrollView>['StickyHeaderComponent']
