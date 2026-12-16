#!/usr/bin/env node
// Journey: join a runner. docs/browser-walks.md has what each part checks.
//
//   WEB_WASM_DIR=<built wasm directory> node test/browser/walk-join.mjs page
//   node test/browser/walk-join.mjs daemon --fake-daemon BINARY
//   node test/browser/walk-join.mjs runner --workday-runner BINARY --workday-cli farcooler
import { journey } from './journey.mjs'

await journey({
  page: ['./connect-part.mjs'],
  daemon: ['./runner-choice-part.mjs', './readable-link-part.mjs'],
  runner: ['./join-part.mjs'],
}, part => import(part), { workers: { daemon: 2 } })
