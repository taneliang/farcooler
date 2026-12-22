/// The local test setup, in a test build only (index.ts says how). The scheme is
/// test-build.js's SCHEME.

import { Platform, Settings } from 'react-native'

import type { TestSetup } from './index'
import { CoreCost } from './CoreCost'
import { Device } from './Device'
import { note } from './note'
import { PageLock } from './PageLock'
import { watchNeeds, watchThread } from './watch'

/// `simctl launch <device> <app> -fcRun device` opens the app on that screen
/// with its checks running (ov-1972). A link is no use in CI: iOS can ask "Open
/// in Far Cooler Test?" about one from `simctl openurl`, which exits 0 with no
/// one there to answer. Launch arguments are in the app's defaults, for that
/// launch only.
/// `-fcRun needs`, `board` and `orchestrator` open the app there, on the stand-in runner (scripts/ios-shell-shots.sh).
const run: unknown = Platform.OS === 'ios' ? Settings.get('fcRun') : null

export const testSetup: TestSetup | null = {
  scheme: 'farcooler-spike-test',
  opened: typeof run === 'string' && run ? `farcooler-spike-test://${run}?run=1` : null,
  unasked: url => /[?&]ask=0(?:[&#]|$)/.test(url),
  note: (what, detail) => void note(what, detail),
  watchNeeds,
  watchThread,
  screens: [
    { name: 'Device', path: 'device', title: 'This device', about: 'Session key, passkey, push, updates', Screen: Device },
    { name: 'Core', path: 'core', title: 'The core', about: 'What a call to fc-web costs over the DOM bridge', Screen: CoreCost },
    { name: 'Lock', path: 'lock', title: 'The page lock', about: 'A DOM page that tries to get out', Screen: PageLock },
  ],
}
