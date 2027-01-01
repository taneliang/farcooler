/// Measures each move of a box with the keyboard, for a test build (ios/RiseCheck.swift, ov-2314).

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType } from 'react'
import { Platform, type ViewProps } from 'react-native'

/// ios/RiseLook.swift's `riseOf`, in points, and the animations the keyboard was in. `parted` is a line for each frame that parts.
export interface Rose { up: boolean; off: number; far: number; back: number; apart: number; rest: number; by: number; frames: number; keyboard: string; parted: string[] }

/// Keys that came one after another: how many, in how many seconds, and how long after the last one the box was still drawn to
/// another height (ios/TypedLook.swift). With no characters left that is until it is as tall as it was empty, or 5 s. Then how many characters are left, and how tall it is (ov-2333).
export interface Typed { keys: number; typing: number; after: number; left: number; tall: number }

/// `of` is the testID of the message box itself, such as `pane-field`. `pane-box` is the text in it, which ends higher.
export const RiseMeter: ComponentType<ViewProps & { of: string; onRose(said: { nativeEvent: Rose }): void; onTyped(said: { nativeEvent: Typed }): void }> | null =
  Platform.OS === 'ios' && requireOptionalNativeModule<{ measuresRise?: boolean }>('FcDevice')?.measuresRise ? requireNativeViewManager('FcDevice', 'RiseCheck') : null
