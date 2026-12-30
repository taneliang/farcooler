/// The system's glass for a control (ov-2236): iOS's alone, from iOS 26 (glass.ios.tsx). Elsewhere each is a plain view, and
/// the control has a fill of its own.

import type { ReactNode } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'

export const GLASS = false
export const Glass = ({ style, testID, children }: { style: StyleProp<ViewStyle>; testID?: string; children: ReactNode }): ReactNode =>
  <View style={style} testID={testID}>{children}</View>
export const GlassGroup = ({ style, children }: { spacing: number; style: StyleProp<ViewStyle>; children: ReactNode }): ReactNode =>
  <View style={style}>{children}</View>
