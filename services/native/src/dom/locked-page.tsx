/// The one wrapper a DOM component is drawn through (ov-2046; lock.ts says
/// what the lock is). `lockedPage(Component)` takes the component's own props
/// and a `style`; no caller can set a web view option.
///
/// A component drawn without it shows nothing: Expo's own web view isn't in
/// the bundle (metro.config.js), and page.tsx draws only what came packed.
/// test/dom-lock.test.mjs fails before that.
///
/// The app's web export has no web view to lock: the component is drawn in the
/// document itself, with no page.tsx to unpack its props, so it gets them as
/// they are (ov-2025, scripts/shell-shots.mjs).

import type { DOMProps } from 'expo/dom'
import { createElement, type ComponentType, type ReactNode } from 'react'
import { Platform, type StyleProp, type ViewStyle } from 'react-native'

import { pack } from './lock'

export function lockedPage<P extends { dom?: DOMProps }>(Page: ComponentType<P>): (props: Omit<P, 'dom'> & { style?: StyleProp<ViewStyle> }) => ReactNode {
  return function LockedPage({ style, ref, ...props }: Omit<P, 'dom'> & { style?: StyleProp<ViewStyle>; ref?: unknown }) {
    const data: Record<string, unknown> = {}
    const actions: Record<string, unknown> = {}
    for (const [name, value] of Object.entries(props)) (typeof value === 'function' ? actions : data)[name] = value
    const dom: DOMProps = { style, matchContents: false, useExpoDOMWebView: false }
    if (Platform.OS === 'web') return createElement(Page as ComponentType<Record<string, unknown>>, { ...props, ref, dom })
    return createElement(Page as ComponentType<Record<string, unknown>>, { ...actions, ref, packed: pack(data), dom })
  }
}
