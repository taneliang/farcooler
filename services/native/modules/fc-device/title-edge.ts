/// Puts a page's title on its content's edge (ios/TitleEdge.swift, ov-2233). Android's bar has that edge by itself. Null in
/// an iPhone build made before this one: its JavaScript can be an update, newer than its native code.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType } from 'react'
import { Platform, type ViewProps } from 'react-native'

export const TitleEdge: ComponentType<ViewProps & { edge: number; column: boolean }> | null =
  Platform.OS === 'ios' && requireOptionalNativeModule<{ edges?: boolean }>('FcDevice')?.edges ? requireNativeViewManager('FcDevice', 'TitleEdge') : null
