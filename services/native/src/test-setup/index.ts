/// The local test setup's half of the app (ov-1945, ov-2044): the device
/// checks, what a call to the core costs, and the log at 127.0.0.1:8787 the
/// walks wait on. On a phone that address is any other app's, so none of it is
/// in a normal build: this file is what App.tsx gets, and it holds nothing.
/// Only a test build (FC_TEST_BUILD=1) gets on.tsx in its place, swapped by
/// metro.config.js; test/test-build.test.mjs exports both and looks.

import type { ComponentType, ReactNode } from 'react'
import type { Theme } from '@react-navigation/native'

import type { NeedsWords } from '@farcooler/glacier-core/select/needs'
import type { nativeGlacier } from '../glacier'
import type { BoardWords } from '../shared/Board'

type Glacier = ReturnType<typeof nativeGlacier>

/// What the app hands the tab bar check (TabFrame.tsx, ov-2088): its own orchestrator, and the words of the screens beside it.
export interface TabFrameProps {
  /// The pane's width beside the tabs, null where it has a tab of its own.
  dock: number | null
  pane: ReactNode
  words: { screens: Record<'home' | 'needs' | 'board' | 'landings', string>; more: string; tabBar: string; needs: NeedsWords; pane: string }
  boardWords: BoardWords
  workspace: string
  theme: Theme
}

export interface TestSetup {
  /// The test build's own link scheme (test-build.js).
  scheme: string
  /// The link a launch names in its arguments, null when it names none (on.tsx).
  opened: string | null
  /// The walks' own runner link, which connects with no question (ov-2045): `runner?at=<address>&ask=0`.
  unasked(url: string): boolean
  /// Posts a line to the local test setup's log.
  note(what: string, detail: object): void
  /// Logs what a real runner's Needs you, and its orchestrator's thread, hold (watch.ts).
  watchNeeds(glacier: Glacier): () => void
  watchThread(glacier: Glacier, workspace: string): () => void
  /// The frame with the system's own tab bar, once `<scheme>://tabs` has asked for it.
  useTabFrame(): ComponentType<TabFrameProps> | null
  /// `<scheme>://<path>?run=1` runs a screen's checks as it opens.
  screens: { name: 'Device' | 'Core' | 'Lock' | 'RowsList' | 'RowsNative'; path: string; title: string; about: string; Screen: ComponentType<{ run: boolean }> }[]
}

export const testSetup = null as TestSetup | null
