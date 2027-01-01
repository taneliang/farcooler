/// What a column of the system's split view needs of UIKit (ios/SplitColumn.swift, ov-2285). Null elsewhere, and in an
/// iPhone build whose react-native-screens has no split view.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType } from 'react'
import { Platform, type ViewProps } from 'react-native'

const has = Platform.OS === 'ios' && requireOptionalNativeModule<{ splits?: boolean }>('FcDevice')?.splits
export const SplitColumn: ComponentType<ViewProps & { two: boolean; foot: number; fold: number }> | null = has ? requireNativeViewManager('FcDevice', 'SplitColumn') : null
/// Goes beside a Split.Host in a box of their own. In a tab the split view is empty without it.
export const SplitSeat: ComponentType<ViewProps> | null = has ? requireNativeViewManager('FcDevice', 'SplitSeat') : null
