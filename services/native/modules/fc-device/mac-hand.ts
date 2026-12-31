/// What a Mac's pointer, trackpad and clipboard do to a view (ov-2263: ios/MacHand.swift).
/// Null everywhere else, and in a build made before them.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType, ReactNode } from 'react'
import { Platform, type ViewProps } from 'react-native'

/// `copy` is put on the clipboard natively, and says nothing back.
export interface HandEntry { id?: string; label: string; copy?: string }
export interface HandFile { uri: string; name: string; type: string; size: number }

export type MacHandProps = ViewProps & {
  children?: ReactNode
  menu?: HandEntry[]
  hover?: boolean
  drop?: boolean
  /// It holds one message box, which takes pasted files too.
  box?: boolean
  back?: boolean
  onPick?(said: { nativeEvent: { id: string } }): void
  onFiles?(said: { nativeEvent: { files: HandFile[]; unreadable: number } }): void
  onBack?(): void
}

export const MacHand: ComponentType<MacHandProps> | null =
  Platform.OS === 'ios' && requireOptionalNativeModule<{ hands?: boolean }>('FcDevice')?.hands ? requireNativeViewManager('FcDevice', 'MacHand') : null
