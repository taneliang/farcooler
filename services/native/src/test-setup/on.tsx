/// The local test setup, in a test build only (index.ts says how). The scheme is
/// test-build.js's SCHEME.

import type { TestSetup } from './index'
import { CoreCost } from './CoreCost'
import { Device } from './Device'
import { note } from './note'
import { watchNeeds, watchThread } from './watch'

export const testSetup: TestSetup | null = {
  scheme: 'farcooler-spike-test',
  note: (what, detail) => void note(what, detail),
  watchNeeds,
  watchThread,
  screens: [
    { name: 'Device', path: 'device', title: 'This device', about: 'Session key, passkey, push, updates', Screen: Device },
    { name: 'Core', path: 'core', title: 'The core', about: 'What a call to fc-web costs over the DOM bridge', Screen: CoreCost },
  ],
}
