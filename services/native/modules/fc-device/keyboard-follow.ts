/// Moves what is in it with a keyboard that a finger drags away (ios/KeyboardFollow.swift, ov-2236). Null on Android, and in
/// an iPhone build made before this one: its JavaScript can be an update, newer than its native code.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType } from 'react'
import { Platform, type ViewProps } from 'react-native'

export const KeyboardFollow: ComponentType<ViewProps> | null =
  Platform.OS === 'ios' && requireOptionalNativeModule<{ follows?: boolean }>('FcDevice')?.follows ? requireNativeViewManager('FcDevice', 'KeyboardFollow') : null
