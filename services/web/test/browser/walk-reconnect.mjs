#!/usr/bin/env node
// Journey: sleep and reconnect. docs/browser-walks.md has what each part checks.
//
//   node test/browser/walk-reconnect.mjs daemon --fake-daemon BINARY [--engines chromium --split]
//   node test/browser/walk-reconnect.mjs engines --fake-daemon BINARY --turnsrv BINARY
//   WEB_WASM_DIR=<built wasm directory> node test/browser/walk-reconnect.mjs runner --workday-runner BINARY --workday-cli farcooler
import { journey } from './journey.mjs'

await journey({
  daemon: ['./sleep-part.mjs', './tabs-part.mjs'],
  engines: ['./paths-part.mjs', './slow-passkey-part.mjs'],
  runner: ['./idle-part.mjs', './restart-part.mjs'],
}, part => import(part), { workers: { runner: 2 } })
