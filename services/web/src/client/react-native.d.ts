// 'react-native' as this app's type check sees it (ov-2005): the part of
// react-native-web the shared screens (services/native/src/shared) use, which
// ships no types. The screens are type-checked against React Native's own
// types by services/native's `npm run typecheck`; here they only need to compile.

import type { Component, ComponentType } from 'react'

/** A color: CSS's words here; in the app also a color the system looks up. */
export type ColorValue = string

/** What `onLayout` is told: the part the screens read. */
export interface LayoutChangeEvent { nativeEvent: { layout: { width: number; height: number } } }

export class View extends Component<any> {}
export class Text extends Component<any> {}
export class TextInput extends Component<any> {
  focus(): void
}
export const Pressable: ComponentType<any>
export const Platform: { OS: 'web' | 'ios' | 'android' }
export const Linking: { openURL(url: string): Promise<void> }
export const StyleSheet: { create<T>(styles: T): T; hairlineWidth: number; flatten(style: unknown): Record<string, unknown> | undefined }
export function useColorScheme(): 'light' | 'dark' | null | undefined
export function useWindowDimensions(): { width: number; height: number; fontScale: number }
