/// The local test setup's half of the app (ov-1945, ov-2044): the device
/// checks, what a call to the core costs, and the log at 127.0.0.1:8787 the
/// walks wait on. On a phone that address is any other app's, so none of it is
/// in a normal build: this file is what App.tsx gets, and it holds nothing.
/// Only a test build (FC_TEST_BUILD=1) gets on.tsx in its place, swapped by
/// metro.config.js; test/test-build.test.mjs exports both and looks.

import type { ComponentType, ReactNode } from 'react'

import type { FramesCounted } from '../../modules/fc-device'
import type { nativeGlacier } from '../glacier'
import type { Shell } from '../wiring/shell'
import type { TabId, tabTitle } from '../wiring/tab-names'

type Glacier = ReturnType<typeof nativeGlacier>

/// What the tab bar check is told of the app's own tabs (TabsCheck.tsx, ov-2088, ov-2091).
export interface TabsCheckProps {
  tab: TabId
  /// The chat is what shows.
  chat: boolean
  words: Parameters<typeof tabTitle>[0]
}

export interface TestSetup {
  /// The test build's own link scheme (test-build.js).
  scheme: string
  /// How little the stand-in runner is to have, as a launch names it (runner.ts). Null when it names nothing.
  quiet: string | null
  /// Workspaces the key commands list over the stand-in runner, when a launch asks (ov-2306), and each one a key asks for.
  spaces: readonly { id: string; label: string }[] | null
  shown(workspace: string): void
  /// The link a launch names in its arguments, null when it names none (on.tsx).
  opened: string | null
  /// The walks' own runner link, which connects with no question (ov-2045): `runner?at=<address>&ask=0`.
  unasked(url: string): boolean
  /// A walk's link that starts on the chat, as the tab bar's check and the slide's do (TabsCheck.tsx, SlideCheck.tsx).
  onOrchestrator(url: string): boolean
  /// Posts a line to the local test setup's log.
  note(what: string, detail: object): void
  /// Logs what a real runner's Needs you, and its orchestrator's thread, hold (watch.ts).
  watchNeeds(glacier: Glacier): () => void
  watchThread(glacier: Glacier, workspace: string): () => void
  /// Round the orchestrator: counts how often it is made.
  Made: ComponentType<{ children: ReactNode }>
  /// Says that count and where the tabs are, once `<scheme>://tabs` has asked.
  TabsCheck: ComponentType<TabsCheckProps>
  /// Told of each move of the chat over the work, and of each row its conversation draws (slides.ts, ov-2271).
  slides: { drew(): void; began(by: 'tap' | 'drag'): void; ended(up: boolean, counted: Partial<FramesCounted>): void }
  /// Says what each was like, once `<scheme>://slide` has asked, and how a box goes with the keyboard, where the launch asks (RiseCheck.tsx).
  SlideCheck: ComponentType
  /// The app's window on the system's own split view, where the launch asks for it (Split.tsx, ov-2274). Null where it doesn't.
  Window: typeof Shell | null
  /// `<scheme>://<path>?run=1` runs a screen's checks as it opens.
  screens: { name: 'Device' | 'Core' | 'Lock' | 'RowsList' | 'RowsNative'; path: string; title: string; about: string; Screen: ComponentType<{ run: boolean }> }[]
}

export const testSetup = null as TestSetup | null
