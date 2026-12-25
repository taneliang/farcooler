/// The system's spinner: iOS's, by React Native. Android's own is spinner.android.tsx.

import type { ReactNode } from 'react'
import { ActivityIndicator, type ColorValue } from 'react-native'

export function Spinner({ small, color, label }: { small?: boolean; color?: ColorValue; label?: string }): ReactNode {
  return <ActivityIndicator size={small === false ? 'large' : 'small'} color={color} accessibilityLabel={label} />
}
