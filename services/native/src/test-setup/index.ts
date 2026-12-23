/// The local test setup's half of the app (ov-1945, ov-2044): the device
/// checks, what a call to the core costs, and the log at 127.0.0.1:8787 the
/// walks wait on. On a phone that address is any other app's, so none of it is
/// in a normal build: this file is what App.tsx gets, and it holds nothing.
/// Only a test build (FC_TEST_BUILD=1) gets on.tsx in its place, swapped by
/// metro.config.js; test/test-build.test.mjs exports both and looks.

import type { ComponentType } from 'react'

import type { nativeGlacier } from '../glacier'

type Glacier = ReturnType<typeof nativeGlacier>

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
  /// `<scheme>://<path>?run=1` runs a screen's checks as it opens.
  screens: { name: 'Device' | 'Core' | 'Lock'; path: string; title: string; about: string; Screen: ComponentType<{ run: boolean }> }[]
}

export const testSetup = null as TestSetup | null
