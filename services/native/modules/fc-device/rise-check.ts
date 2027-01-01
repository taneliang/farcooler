/// Measures each move of a box with the keyboard, for a test build (ios/RiseCheck.swift, ov-2314).

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType } from 'react'
import { Platform, type ViewProps } from 'react-native'

/// ios/RiseLook.swift's `riseOf`, in points.
export interface Rose { up: boolean; off: number; back: number; apart: number; rest: number; by: number; frames: number }

/// `of` is the box's testID.
export const RiseMeter: ComponentType<ViewProps & { of: string; onRose(said: { nativeEvent: Rose }): void }> | null =
  Platform.OS === 'ios' && requireOptionalNativeModule<{ measuresRise?: boolean }>('FcDevice')?.measuresRise ? requireNativeViewManager('FcDevice', 'RiseCheck') : null
