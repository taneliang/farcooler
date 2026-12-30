/// The View React Native's KeyboardAvoidingView draws (metro.config.js): react-native-web's, whose layout event has no
/// `persist`, which that one calls.

import { forwardRef, type ComponentProps } from 'react'
import { View, type LayoutChangeEvent } from 'react-native'

export { animated } from './layout-animation'

export default forwardRef<View, ComponentProps<typeof View>>(function Held({ onLayout, ...props }, ref) {
  return <View {...props} ref={ref} onLayout={onLayout && ((event: LayoutChangeEvent) => onLayout(Object.assign(event, { persist: () => {} })))} />
})
