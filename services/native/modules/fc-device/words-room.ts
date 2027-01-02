/// The room round a message box's words, whose touches are the text view's, and the pictures pasted into it (ov-2385:
/// ios/WordsRoom.swift, android's WordsRoom.kt). Null on a Mac, which has mac-hand.ts, on the web, and in a build made
/// before it.

import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType } from 'react'
import { Platform, type ViewProps } from 'react-native'

import type { HandFile } from './mac-hand'

/// On an iPhone, Paste is offered for a picture only while the box `takes` them. Android offers it for anything, and a
/// keyboard may have pictures, so there the box hears of one all the same.
type RoomProps = ViewProps & { takes?: boolean; onFiles(said: { nativeEvent: { files: HandFile[]; unreadable: number } }): void }

const has = Platform.OS !== 'web' && !!requireOptionalNativeModule<{ rooms?: boolean }>('FcDevice')?.rooms
export const WordsRoom: ComponentType<RoomProps> | null = has ? requireNativeViewManager('FcDevice', 'WordsRoom') : null
