#!/usr/bin/env node
// Journey: start a ticket and land it. docs/browser-walks.md has what each part checks.
//
//   WEB_WASM_DIR=<built wasm directory> WORK_VIEW_BIN=<work_view_bin> node test/browser/walk-ticket.mjs page
//   node test/browser/walk-ticket.mjs engine --fixture engine.json
//   node test/browser/walk-ticket.mjs runner --workday-runner BINARY --workday-cli farcooler
import { journey } from './journey.mjs'

await journey({
  page: ['./work-part.mjs', './ticket-key-part.mjs', './board-glacier-part.mjs', './ticket-glacier-part.mjs', './landings-part.mjs', './plan-render-part.mjs'],
  engine: ['./engine-part.mjs'],
  runner: ['./workday-part.mjs', './local-core-part.mjs'],
}, part => import(part), { workers: { page: 3, runner: 2 } })
