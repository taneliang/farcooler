#!/usr/bin/env node
// Journey: answer a needs-you, from a phone and from the keyboard. docs/browser-walks.md has what each part checks.
//
//   node test/browser/walk-needs-you.mjs page
//   node test/browser/walk-needs-you.mjs daemon --fake-daemon BINARY
import { journey } from './journey.mjs'

await journey({
  page: ['./needs-part.mjs'],
  count: ['./count-part.mjs'],
  daemon: ['./runners-part.mjs'],
}, part => import(part))
