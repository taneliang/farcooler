/// A touch on the message box, answered by the box (ov-2254): Android's alone (field-touch.android.tsx). iOS's glass
/// answers its own touches, and a browser's field its own.

import type { ReactNode } from 'react'
import type { PressableProps } from 'react-native'

type Touch = Pick<PressableProps, 'onPressIn' | 'onPressOut'>

export function useFieldTouch(_radius: number): { layer: ReactNode; touch: Touch } {
  return { layer: null, touch: {} }
}
