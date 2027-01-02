/// What a column of the system's split view needs of UIKit (ios/SplitColumn.swift, ov-2285). Null elsewhere, and in an
/// iPhone build whose react-native-screens has no split view.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType } from 'react'
import { Platform, type ViewProps } from 'react-native'

const has = Platform.OS === 'ios' && requireOptionalNativeModule<{ splits?: boolean }>('FcDevice')?.splits
/// `bar`, `back`, `keys`, `turns` and `onSwipe` are for Workspaces beside the chat (ov-2370), in a build that has `splitsFront`.
/// `keys` is for one of the two columns to say, and left out of the other.
export const SplitColumn: ComponentType<ViewProps & { two: boolean; foot: number; fold: number; bar?: boolean; back?: boolean; keys?: boolean; turns?: number; onSwipe?(): void }> | null = has ? requireNativeViewManager('FcDevice', 'SplitColumn') : null
/// Goes beside a Split.Host in a box of their own. In a tab the split view is empty without it.
export const SplitSeat: ComponentType<ViewProps> | null = has ? requireNativeViewManager('FcDevice', 'SplitSeat') : null
/// A build from before ov-2370 has the columns of a tab alone: its JavaScript can be an update, newer than its native code.
export const splitsFront = !!has && !!requireOptionalNativeModule<{ splitsFront?: boolean }>('FcDevice')?.splitsFront
