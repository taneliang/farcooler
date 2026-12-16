// Joining a runner with `farcooler join`, against a real runner (ov-1490): join-walk.mjs has the steps.
//
//   node test/browser/walk-join.mjs runner --workday-runner BINARY --workday-cli farcooler
import { appWalk } from './app-host.mjs'
import { joinWalk } from './join-walk.mjs'

await appWalk(joinWalk, { joining: true })
