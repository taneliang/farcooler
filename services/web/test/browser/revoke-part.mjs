// Approving a second browser from the first, removing it, and getting back in
// with none left, against a real runner (ov-1490): join-walk.mjs has the steps.
//
//   node test/browser/walk-device.mjs runner --part revoke --workday-runner BINARY --workday-cli farcooler
import { appWalk } from './app-host.mjs'
import { revokeWalk } from './join-walk.mjs'

await appWalk(revokeWalk, { joining: true })
