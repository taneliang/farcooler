/// The chat over the work, which the system's own views move, and what a finger takes it by (ov-2271: ios/ChatSlide.swift,
/// android's ChatSlide.kt). There is none on the web, nor in a build made before them.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType, ReactNode } from 'react'
import { Platform, type ViewProps } from 'react-native'

import type { FramesCounted } from './index'

/// `touched`, a finger is on a grip; `moves`, it drags the chat; `let`, it let go and the chat goes `up` or down; `rests`, it
/// is there, with its frames where they are counted.
export type SlideSaid = { what: 'touched' | 'moves' } | { what: 'let'; up: boolean } | ({ what: 'rests'; up: boolean } & Partial<FramesCounted>)

type SlideProps = ViewProps & { children?: ReactNode; up: boolean; still: boolean; counts: boolean; onSlide(said: { nativeEvent: SlideSaid }): void }
/// `up` is the way it takes the chat.
type GripProps = ViewProps & { children?: ReactNode; up: boolean; on: boolean }

/// A build says it has them by `slides`: its JavaScript can be an update, newer than its native code.
const has = Platform.OS !== 'web' && !!requireOptionalNativeModule<{ slides?: boolean }>('FcDevice')?.slides
export const ChatSlide: ComponentType<SlideProps> | null = has ? requireNativeViewManager('FcDevice', 'ChatSlide') : null
export const ChatGrip: ComponentType<GripProps> | null = has ? requireNativeViewManager('FcDevice', 'ChatGrip') : null
