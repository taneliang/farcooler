/// The view around a DOM component's web view on Android (ov-2046): any web
/// view put in it loads nothing from the network, whatever its page or
/// JavaScript says (PageFrame.kt). There is none on iOS, where a navigation
/// waits for its answer however long that takes.

import { requireNativeViewManager } from 'expo-modules-core'
import type { ComponentType } from 'react'
import { Platform, View, type ViewProps } from 'react-native'

export const PageFrame: ComponentType<ViewProps> = Platform.OS === 'android' ? requireNativeViewManager<ViewProps>('FcDevice') : View
