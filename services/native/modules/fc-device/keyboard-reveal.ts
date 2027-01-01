/// A field in a page that scrolls, which the page brings over the keyboard as that comes (ios/KeyboardFollow.swift's
/// KeyboardReveal, ov-2314). `gap` is kept clear under it, and `fade` is what of the page's foot isn't seen through.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType, ReactNode } from 'react'
import { Platform, type ViewProps } from 'react-native'

export const KeyboardReveal: ComponentType<ViewProps & { children?: ReactNode; gap: number; fade: number }> | null =
  Platform.OS === 'ios' && requireOptionalNativeModule<{ reveals?: boolean }>('FcDevice')?.reveals ? requireNativeViewManager('FcDevice', 'KeyboardReveal') : null
