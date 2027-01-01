/// What keeps a message box on the keyboard, moved by UIKit (ios/KeyboardFollow.swift, ov-2314): a conversation with its box,
/// and a field in a page that scrolls. Null on Android, and in an iPhone build made before them: its JavaScript can be an
/// update, newer than its native code.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType, ReactNode } from 'react'
import { Platform, type ViewProps } from 'react-native'

/// How much of it the keyboard takes, as a move begins and once it `rests`.
export interface Cover { covers: number; rests: boolean }
/// `lifted` is how much higher the page has laid it out, for that.
type FollowProps = ViewProps & { children?: ReactNode; lifted: number; onCover(said: { nativeEvent: Cover }): void }

export const KeyboardFollow: ComponentType<FollowProps> | null =
  Platform.OS === 'ios' && requireOptionalNativeModule<{ rises?: boolean }>('FcDevice')?.rises ? requireNativeViewManager('FcDevice', 'KeyboardFollow') : null
