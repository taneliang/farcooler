/// The local test setup, in a test build only (index.ts says how). The scheme is
/// test-build.js's SCHEME.

import { Platform, Settings } from 'react-native'

import { WORKSPACE } from '../fixture'
import type { TestSetup } from './index'
import { CoreCost } from './CoreCost'
import { Device } from './Device'
import { note } from './note'
import { PageLock } from './PageLock'
import { RiseCheck } from './RiseCheck'
import { RowsList, RowsNative } from './Rows'
import { SlideCheck } from './SlideCheck'
import { slides } from './slides'
import { SplitShell } from './Split'
import { Made, TabsCheck } from './TabsCheck'
import { watchNeeds, watchThread } from './watch'

/// `simctl launch <device> <app> -fcRun device` opens the app on that screen
/// with its checks running (ov-1972). A link is no use in CI: iOS can ask "Open
/// in Far Cooler Test?" about one from `simctl openurl`, which exits 0 with no
/// one there to answer. Launch arguments are in the app's defaults, for that
/// launch only.
/// `-fcRun rows-list` and `rows-native` open the native parts' checks (ov-2088), and `tabs` has the app say where its tabs are.
/// `-fcRun slide` and `slide-writing` have it say what each move of the chat was like (SlideCheck.tsx, ov-2271).
/// `-fcRun needs`, `board` and `orchestrator` open the app there, on the stand-in runner (scripts/ios-shell-shots.sh).
const run: unknown = Platform.OS === 'ios' ? Settings.get('fcRun') : null

const quiet: unknown = Platform.OS === 'ios' ? Settings.get('fcQuiet') : null
/// `-fcSpaces 1` gives the key commands three workspaces over the stand-in runner, whose own is the middle one
/// (scripts/mac-hands.mjs, ov-2306).
const spaces = Platform.OS === 'ios' && Settings.get('fcSpaces') ? [{ id: 'w2', label: 'Second' }, { id: WORKSPACE, label: 'Main' }, { id: 'w3', label: 'Third' }] : null

/// `-fcSplit one` or `both` puts the window on the system's split view (Split.tsx). Only a build made with
/// RNS_GAMMA_ENABLED=1 has it: any other would crash.
const split: unknown = Platform.OS === 'ios' ? Settings.get('fcSplit') : Platform.OS === 'web' ? localStorage.getItem('fc.split') : null
/// `-fcRise pane-field` has it say how that message box goes with each keyboard, and `-fcWriting 1` has the orchestrator write meanwhile
/// (RiseCheck.tsx, ov-2314).
const rise: unknown = Platform.OS === 'ios' ? Settings.get('fcRise') : null
const opened = typeof run === 'string' && run ? `farcooler-spike-test://${run}?run=1` : null

export const testSetup: TestSetup | null = {
  scheme: 'farcooler-spike-test',
  quiet: typeof quiet === 'string' && quiet ? quiet : null,
  opened,
  spaces,
  shown: id => void note('workspace: shown', { id }),
  unasked: url => /[?&]ask=0(?:[&#]|$)/.test(url),
  onOrchestrator: url => /:\/\/(tabs|slide(-writing)?)(?:[?#]|$)/.test(url),
  note: (what, detail) => void note(what, detail),
  watchNeeds,
  watchThread,
  Made,
  Window: split === 'one' || split === 'both' ? props => <SplitShell bars={split} {...props} /> : null,
  TabsCheck: props => <TabsCheck opened={opened} {...props} />,
  slides,
  SlideCheck: () => <><SlideCheck opened={opened} />{typeof rise === 'string' && rise ? <RiseCheck of={rise} writing={!!Settings.get('fcWriting')} /> : null}</>,
  screens: [
    { name: 'Device', path: 'device', title: 'This device', about: 'Session key, passkey, push, updates', Screen: Device },
    { name: 'Core', path: 'core', title: 'The core', about: 'What a call to fc-web costs over the DOM bridge', Screen: CoreCost },
    { name: 'Lock', path: 'lock', title: 'The page lock', about: 'A DOM page that tries to get out', Screen: PageLock },
    { name: 'RowsList', path: 'rows-list', title: '600 rows, our list', about: 'The Board in a FlatList, with a ticket changing', Screen: RowsList },
    { name: 'RowsNative', path: 'rows-native', title: '600 rows, the system’s list', about: 'The same in SwiftUI’s List or Compose’s LazyColumn', Screen: RowsNative },
  ],
}
