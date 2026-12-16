#!/usr/bin/env node
// Journey: chat in a terminal pane. docs/browser-walks.md has what each part checks.
//
//   WEB_WASM_DIR=<built wasm directory> node test/browser/walk-chat.mjs page
//   node test/browser/walk-chat.mjs daemon --fake-daemon BINARY [--tunnel-delay MS] [--echo-only]
import { journey } from './journey.mjs'

await journey({
  page: ['./chat-part.mjs', './split-part.mjs', './pane-part.mjs', './chat-files-part.mjs'],
  daemon: ['./terminals-part.mjs'],
}, part => import(part), { workers: { page: 3 } })
