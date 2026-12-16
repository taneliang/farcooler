#!/usr/bin/env node
// Journey: enrol and revoke a device. docs/browser-walks.md has what each part checks.
//
//   node test/browser/walk-device.mjs dist
//   node test/browser/walk-device.mjs daemon --fake-daemon BINARY
//   node test/browser/walk-device.mjs runner --workday-runner BINARY --workday-cli farcooler
import { journey } from './journey.mjs'

await journey({
  dist: ['./passkey-keep-part.mjs', './pins-part.mjs'],
  daemon: ['./enroll-part.mjs'],
  runner: ['./revoke-part.mjs'],
}, part => import(part), { workers: { dist: 2 } })
