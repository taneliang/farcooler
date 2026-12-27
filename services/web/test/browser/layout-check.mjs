#!/usr/bin/env node
// What no journey owns: Glacier's frame as the app mounts it, the design
// system's components, and which of a terminal and the page has the focus, each laid out in a real browser. The rules that
// need no layout are vitest's (test/glacier-shell.test.ts).
// docs/browser-walks.md has what each part checks.
//
//   node test/browser/layout-check.mjs page [--html FILE]
import { journey } from './journey.mjs'

await journey({
  page: ['./frame-part.mjs', './shell-part.mjs', './gallery-part.mjs', './terminal-focus-part.mjs'],
}, part => import(part), { workers: { page: 2 } })
