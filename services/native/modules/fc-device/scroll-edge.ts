/// A bar over the conversation, under which iOS draws its scroll edge effect (ios/ScrollEdge.swift, ov-2255). Null on
/// Android, and in an iPhone build made before this one: its JavaScript can be an update, newer than its native code.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType, ReactNode } from 'react'
import { Platform, type ViewProps } from 'react-native'

type EdgeProps = ViewProps & { children?: ReactNode; end: 'top' | 'bottom'; thread: number }

export const ScrollEdge: ComponentType<EdgeProps> | null =
  Platform.OS === 'ios' && requireOptionalNativeModule<{ scrollEdges?: boolean }>('FcDevice')?.scrollEdges ? requireNativeViewManager('FcDevice', 'ScrollEdge') : null
