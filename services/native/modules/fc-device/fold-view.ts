/// Where the window's fold is, as UIKit says it (ios/FoldView.swift, ov-2216). There is none on Android yet, where the
/// window's fold is Jetpack WindowManager's to say, nor in an iPhone build made before this one.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType } from 'react'
import { Platform, type ViewProps } from 'react-native'

export interface FoldSaid { nativeEvent: { fold?: { x: number; y: number; width: number; height: number; active: number } | null } }

/// A build says it has the view by `folds`: its JavaScript can be an update, newer than its native code.
export const FoldView: ComponentType<ViewProps & { onFold(said: FoldSaid): void }> | null =
  Platform.OS === 'ios' && requireOptionalNativeModule<{ folds?: boolean }>('FcDevice')?.folds ? requireNativeViewManager('FcDevice') : null
